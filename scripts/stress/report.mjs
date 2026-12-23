import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

export function printRun(run) {
  const { performance: perf } = run;
  console.log(`\n${run.scenario} seed ${run.seed}: ${run.failures.length ? 'FAIL' : 'PASS'}; ` +
    `${run.worldTimeSeconds ?? run.snapshots.at(-1)?.simulatedSeconds ?? 0}s sampled; ` +
    `${perf.realSeconds.toFixed(2)}s real; ${perf.simulatedSecondsPerRealSecond.toFixed(1)} sim s/s.`);
  console.log(`  Updates: ${run.updateNumber}; avg ${perf.updateAverageMs.toFixed(3)}ms, ` +
    `recent p95 ${perf.updateP95Ms.toFixed(3)}ms, slowest ${perf.slowestRecentUpdateMs.toFixed(3)}ms; ` +
    `invariant checks ${perf.invariantCheckTotalMs.toFixed(2)}ms total ` +
    `(${run.fullChecks} full; final check: ${run.finalFullCheck}).`);
  console.log(`  Memory: heap ${(perf.heapUsedBytes / 1024 / 1024).toFixed(1)} MiB, RSS ${(perf.rssBytes / 1024 / 1024).toFixed(1)} MiB.`);
  console.log(`  Resources: ${JSON.stringify(run.finalResources)}.`);
  if (run.interventions.length) {
    const attempted = run.interventions.filter(({ attempted: wasAttempted }) => wasAttempted).length;
    const triggered = run.interventions.filter(({ status }) => status === 'triggered').length;
    const skipped = run.interventions.filter(({ status }) => status === 'skipped').length;
    console.log(`  Interventions: ${attempted} attempted, ${triggered} triggered, ${skipped} skipped.`);
    console.log(`  Intervention detail: ${JSON.stringify(run.interventions)}.`);
  }
  if (run.warnings.length) {
    console.log('  Warnings:');
    for (const { code, message } of run.warnings) console.log(`    ${code}: ${message}`);
  }
  if (run.diagnostic) {
    console.error(`  Failure: ${JSON.stringify(run.diagnostic, null, 2)}`);
  } else {
    console.log(`  Reproduce: ${run.reproduce}`);
  }
}

export async function writeReport(options, runs) {
  const report = {
    generatedAt: new Date().toISOString(),
    preset: options.preset,
    scenario: options.scenario,
    durationSeconds: options.durationSeconds,
    timestepSeconds: options.timestep,
    invariantIntervalSeconds: options.invariantInterval,
    initialTime: options.initialTime,
    strict: options.strict,
    runs: runs.map(({ world, director, ...run }) => run),
  };
  const reportPath = path.resolve(options.report);
  await mkdir(path.dirname(reportPath), { recursive: true });
  await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
  console.log(`JSON report written to ${reportPath}`);
}
