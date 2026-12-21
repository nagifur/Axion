import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const simulationRoot = path.join(repositoryRoot, 'src/lib/sim');
const sourceExtensions = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];
const typeScriptAlternatives = new Map([
  ['.js', ['.ts', '.tsx']],
  ['.jsx', ['.tsx']],
  ['.mjs', ['.mts']],
  ['.cjs', ['.cts']],
]);

function simulationModules(directory = simulationRoot) {
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) return simulationModules(file);
    if (!sourceExtensions.includes(path.extname(file)) || /\.d\.[cm]?ts$/.test(file)) return [];
    return [path.resolve(file)];
  }).sort();
}

function hasRuntimeImport(declaration) {
  const clause = declaration.importClause;
  if (!clause) return true;
  if (clause.isTypeOnly) return false;
  if (clause.name) return true;
  if (!clause.namedBindings) return true;
  if (ts.isNamespaceImport(clause.namedBindings)) return true;
  // verbatimModuleSyntax emits `import { type A } from './a'` as `import {} from './a'`, which still loads it.
  return clause.namedBindings.elements.length === 0 ||
    clause.namedBindings.elements.some((element) => !element.isTypeOnly);
}

function hasRuntimeReExport(declaration) {
  if (declaration.isTypeOnly) return false;
  if (!declaration.exportClause) return true;
  if (!ts.isNamedExports(declaration.exportClause)) return true;
  return declaration.exportClause.elements.length === 0 ||
    declaration.exportClause.elements.some((element) => !element.isTypeOnly);
}

function runtimeSpecifiers(source, fileName) {
  const sourceFile = ts.createSourceFile(fileName, source, ts.ScriptTarget.Latest, true);
  const specifiers = [];
  for (const statement of sourceFile.statements) {
    if (ts.isImportDeclaration(statement) && hasRuntimeImport(statement)) {
      if (ts.isStringLiteral(statement.moduleSpecifier)) specifiers.push(statement.moduleSpecifier.text);
    } else if (ts.isExportDeclaration(statement) && statement.moduleSpecifier &&
      hasRuntimeReExport(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
      specifiers.push(statement.moduleSpecifier.text);
    } else if (ts.isImportEqualsDeclaration(statement) && !statement.isTypeOnly &&
      ts.isExternalModuleReference(statement.moduleReference) &&
      statement.moduleReference.expression && ts.isStringLiteral(statement.moduleReference.expression)) {
      specifiers.push(statement.moduleReference.expression.text);
    }
  }
  function visit(node) {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) &&
      node.expression.text === 'require' && node.arguments.length === 1 &&
      ts.isStringLiteral(node.arguments[0])) {
      specifiers.push(node.arguments[0].text);
    }
    ts.forEachChild(node, visit);
  }
  visit(sourceFile);
  return specifiers;
}

function resolveLocalModule(from, specifier, files) {
  if (!specifier.startsWith('.')) return undefined;
  const base = path.resolve(path.dirname(from), specifier);
  const extension = path.extname(base);
  const candidates = extension
    ? [base, ...(typeScriptAlternatives.get(extension) ?? []).map((candidate) =>
      base.slice(0, -extension.length) + candidate)]
    : [
      ...sourceExtensions.map((candidate) => base + candidate),
      ...sourceExtensions.map((candidate) => path.join(base, `index${candidate}`)),
    ];
  return candidates.map((candidate) => path.resolve(candidate)).find((candidate) => files.has(candidate));
}

function dependencyGraph(sources) {
  const normalizedSources = new Map([...sources].map(([file, source]) => [path.resolve(file), source]));
  const files = new Set(normalizedSources.keys());
  return new Map([...files].map((file) => {
    const source = normalizedSources.get(file);
    const dependencies = runtimeSpecifiers(source, file)
      .map((specifier) => resolveLocalModule(file, specifier, files))
      .filter((target) => target !== undefined);
    return [file, new Set(dependencies)];
  }));
}

function emittedSimulationGraph() {
  const modules = simulationModules();
  const configPath = path.join(repositoryRoot, 'tsconfig.json');
  const config = ts.readConfigFile(configPath, ts.sys.readFile);
  if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'));
  const parsed = ts.parseJsonConfigFileContent(config.config, ts.sys, repositoryRoot);
  const outDir = path.join(repositoryRoot, '.sim-dependencies-virtual');
  const options = {
    ...parsed.options,
    allowJs: true,
    checkJs: false,
    declaration: false,
    emitDeclarationOnly: false,
    noEmit: false,
    noEmitOnError: false,
    outDir,
    rootDir: repositoryRoot,
  };
  const program = ts.createProgram(modules, options);
  const outputSources = new Map();
  for (const module of modules) {
    const extension = path.extname(module);
    const outputExtension = extension === '.mts' ? '.mjs'
      : extension === '.cts' ? '.cjs'
        : ['.tsx', '.jsx'].includes(extension) && options.jsx === ts.JsxEmit.Preserve ? '.jsx'
          : ['.ts', '.tsx', '.jsx'].includes(extension) ? '.js'
              : extension;
    const output = path.join(outDir, path.relative(repositoryRoot, module)
      .slice(0, -extension.length) + outputExtension);
    outputSources.set(path.resolve(output), module);
  }

  const emitted = new Map();
  const result = program.emit(undefined, (fileName, text) => {
    const source = outputSources.get(path.resolve(fileName));
    if (source) emitted.set(source, text);
  });
  if (result.emitSkipped) {
    const diagnostics = [...ts.getPreEmitDiagnostics(program), ...result.diagnostics]
      .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
    throw new Error(`Could not emit simulation modules for dependency analysis:\n${diagnostics.join('\n')}`);
  }
  assert.equal(emitted.size, modules.length, 'TypeScript should emit every simulation module');
  return dependencyGraph(emitted);
}

function stronglyConnectedComponents(graph) {
  let nextIndex = 0;
  const indices = new Map();
  const lowLinks = new Map();
  const stack = [];
  const onStack = new Set();
  const components = [];

  function visit(node) {
    indices.set(node, nextIndex);
    lowLinks.set(node, nextIndex++);
    stack.push(node);
    onStack.add(node);

    for (const dependency of graph.get(node) ?? []) {
      if (!indices.has(dependency)) {
        visit(dependency);
        lowLinks.set(node, Math.min(lowLinks.get(node), lowLinks.get(dependency)));
      } else if (onStack.has(dependency)) {
        lowLinks.set(node, Math.min(lowLinks.get(node), indices.get(dependency)));
      }
    }

    if (lowLinks.get(node) === indices.get(node)) {
      const component = [];
      let member;
      do {
        member = stack.pop();
        onStack.delete(member);
        component.push(member);
      } while (member !== node);
      if (component.length > 1 || graph.get(node)?.has(node)) components.push(component);
    }
  }

  for (const node of graph.keys()) if (!indices.has(node)) visit(node);
  return components;
}

function cycleChain(component, graph) {
  const members = new Set(component);
  for (const start of [...component].sort()) {
    const pathSoFar = [start];
    const visiting = new Set([start]);
    function find(node) {
      for (const dependency of [...(graph.get(node) ?? [])].filter((entry) => members.has(entry)).sort()) {
        if (dependency === start) return [...pathSoFar, start];
        if (visiting.has(dependency)) continue;
        visiting.add(dependency);
        pathSoFar.push(dependency);
        const result = find(dependency);
        if (result) return result;
        pathSoFar.pop();
        visiting.delete(dependency);
      }
      return undefined;
    }
    const result = find(start);
    if (result) return result;
  }
  return component;
}

function describeCycles(components, graph) {
  return components.map((component) =>
    `  ${cycleChain(component, graph).map((file) => path.relative(repositoryRoot, file)).join(' -> ')}`,
  ).join('\n');
}

test('simulation modules have no circular static runtime dependencies', () => {
  const graph = emittedSimulationGraph();
  const cycles = stronglyConnectedComponents(graph);
  assert.equal(cycles.length, 0,
    `Circular static runtime dependencies found:\n${describeCycles(cycles, graph)}`);
});

test('dependency analysis detects a direct cycle', () => {
  const graph = dependencyGraph(new Map([
    ['a.ts', `import './b.ts';`],
    ['b.ts', `import './a.ts';`],
  ]));
  assert.equal(stronglyConnectedComponents(graph).length, 1);
});

test('dependency analysis detects an indirect cycle', () => {
  const graph = dependencyGraph(new Map([
    ['a.ts', `import './b.ts';`],
    ['b.ts', `import './c.ts';`],
    ['c.ts', `import './a.ts';`],
  ]));
  assert.equal(stronglyConnectedComponents(graph).length, 1);
});

test('dependency analysis includes runtime re-exports', () => {
  const graph = dependencyGraph(new Map([
    ['a.ts', `export { value } from './b.ts';`],
    ['b.ts', `import './a.ts';`],
  ]));
  assert.equal(stronglyConnectedComponents(graph).length, 1);
});

test('dependency analysis ignores type-only imports and re-exports', () => {
  const graph = dependencyGraph(new Map([
    ['a.ts', `import type { B } from './b.ts'; export type { C } from './b.ts';`],
    ['b.ts', `import { type A } from './a.ts'; export { type A } from './a.ts';`],
  ]));
  assert.equal(stronglyConnectedComponents(graph).length, 0);
});

test('dependency analysis treats an empty named import as a runtime dependency', () => {
  const graph = dependencyGraph(new Map([
    ['a.ts', `import {} from './b.ts';`],
    ['b.ts', `import './a.ts';`],
  ]));
  assert.equal(stronglyConnectedComponents(graph).length, 1);
});

test('dependency analysis keeps the empty import emitted for inline type-only syntax', () => {
  const emit = (source) => ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ESNext, verbatimModuleSyntax: true },
  }).outputText;
  const inline = emit(`import { type B } from './b.ts';\nexport let a: B;`);
  const genuine = emit(`import type { B } from './b.ts';\nexport let a: B;`);
  assert.match(inline, /import \{\s*\} from '\.\/b\.ts'/);
  assert.doesNotMatch(genuine, /from '\.\/b\.ts'/);
  const inlineGraph = dependencyGraph(new Map([['a.ts', inline], ['b.ts', `import './a.ts';`]]));
  assert.equal(stronglyConnectedComponents(inlineGraph).length, 1);
  const genuineGraph = dependencyGraph(new Map([['a.ts', genuine], ['b.ts', `import './a.ts';`]]));
  assert.equal(stronglyConnectedComponents(genuineGraph).length, 0);
});

test('dependency analysis accepts an acyclic graph', () => {
  const graph = dependencyGraph(new Map([
    ['a.ts', `import { value } from './b.js'; void import('./a.ts');`],
    ['b.ts', `export const value = 1;`],
  ]));
  assert.equal(stronglyConnectedComponents(graph).length, 0);
});
