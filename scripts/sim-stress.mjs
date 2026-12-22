import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { toSimCharacter, toSimCreature, toSimImpostor } from '../src/lib/sim/actors/roster.ts';
import { FacilityEventDirector } from '../src/lib/sim/events/facilityEvents.ts';
import { seededRandom, withRandomSource } from '../src/lib/sim/random.ts';
import { Room } from '../src/lib/sim/rooms/room.ts';
import { loadFacility } from '../src/lib/sim/rooms/roomLoader.ts';
import { World } from '../src/lib/sim/world.ts';
import { MAX_PARTICLES, inspectCriticalWorld, inspectWorld, summarizeResources } from './sim-stress-invariants.mjs';

const PRESETS = {
  quick: { durationSeconds: 15 * 60, seeds: [41001, 41002, 41003] },
  standard: { durationSeconds: 2 * 60 * 60, seeds: [42001, 42002, 42003, 42004, 42005] },
  extended: { durationSeconds: 24 * 60 * 60, seeds: [43001, 43002, 43003] },
};
const DEFAULT_INITIAL_TIME = '2026-01-05T05:55:00.000Z';
const SAMPLE_INTERVAL_SECONDS = 60;
const REPORT_INTERVAL_SECONDS = 5 * 60;
const WARMUP_SECONDS = 5 * 60;
const DEFAULT_INVARIANT_INTERVAL_SECONDS = 5 * 60;
const MAX_TIMING_SAMPLES = 512;
const MAX_DIAGNOSTICS = 60;
const MAX_REPORT_SNAPSHOTS = 100;

function usage() {
  return `Usage: npm run test:sim:stress -- [options]

Options:
  --preset=quick|standard|extended  Default: standard
  --seed=N                         Run one numeric seed instead of the preset seed list
  --seconds=N | --minutes=N | --hours=N
  --timestep=0.1|1/60              Default: 0.1 seconds
  --initial-time=ISO-8601          Default: ${DEFAULT_INITIAL_TIME}
  --scenario=normal|disruptions    Default: normal
  --disruption-interval=N          Seconds between scheduled interventions (default: 60)
  --invariant-interval=N           Seconds between full consistency checks (default: 300)
  --strict                         Promote sustained collection-growth warnings to failures
  --report=PATH                    Write a JSON report
  --help`;
}

function numberArg(value, label, { integer = false, positive = false } = {}) {
  const number = Number(value);
  if (!Number.isFinite(number) || (integer && !Number.isSafeInteger(number)) || (positive && number <= 0)) {
    throw new Error(`${label} must be ${integer ? 'a safe integer' : 'finite'}${positive ? ' and greater than zero' : ''}.`);
  }
  return number;
}

function parseTimestep(value) {
  const parsed = value === '1/60' ? 1 / 60 : numberArg(value, 'Timestep', { positive: true });
  if (Math.abs(parsed - 0.1) > 1e-12 && Math.abs(parsed - 1 / 60) > 1e-12) {
    throw new Error('Timestep must be 0.1 or 1/60 seconds.');
  }
  return parsed;
}

export function parseArgs(args) {
  const options = { preset: 'standard', scenario: 'normal', strict: false, help: false };
  const durationOverrides = [];
  for (const arg of args) {
    if (arg === '--help' || arg === '-h') {
      options.help = true;
      continue;
    }
    if (arg === '--strict') {
      options.strict = true;
      continue;
    }
    const match = /^--([a-z-]+)=(.*)$/.exec(arg);
    if (!match) throw new Error(`Unknown argument "${arg}". Use --help for usage.`);
    const [, key, value] = match;
    if (!value) throw new Error(`Option --${key} needs a value.`);
    switch (key) {
      case 'preset':
        if (!Object.hasOwn(PRESETS, value)) throw new Error('Preset must be quick, standard, or extended.');
        options.preset = value;
        break;
      case 'seed':
        options.seed = numberArg(value, 'Seed', { integer: true });
        break;
      case 'seconds':
      case 'minutes':
      case 'hours':
        durationOverrides.push([key, numberArg(value, `--${key}`, { positive: true })]);
        break;
      case 'timestep':
        options.timestep = parseTimestep(value);
        break;
      case 'initial-time':
        if (!/(?:Z|[+-]\d{2}:\d{2})$/i.test(value) || !Number.isFinite(Date.parse(value))) {
          throw new Error('--initial-time must be a valid ISO-8601 date with a timezone.');
        }
        options.initialTime = value;
        break;
      case 'scenario':
        if (!['normal', 'disruptions'].includes(value)) throw new Error('Scenario must be normal or disruptions.');
        options.scenario = value;
        break;
      case 'disruption-interval':
        options.disruptionInterval = numberArg(value, '--disruption-interval', { positive: true });
        break;
      case 'invariant-interval':
        options.invariantInterval = numberArg(value, '--invariant-interval', { positive: true });
        break;
      case 'report':
        options.report = value;
        break;
      default:
        throw new Error(`Unknown option --${key}. Use --help for usage.`);
    }
  }
  if (durationOverrides.length > 1) throw new Error('Choose only one of --seconds, --minutes, or --hours.');
  const preset = PRESETS[options.preset];
  options.seeds = options.seed === undefined ? [...preset.seeds] : [options.seed];
  options.durationSeconds = durationOverrides.length
    ? durationOverrides[0][1] * ({ seconds: 1, minutes: 60, hours: 3600 }[durationOverrides[0][0]])
    : preset.durationSeconds;
  options.timestep ??= 0.1;
  options.initialTime ??= DEFAULT_INITIAL_TIME;
  options.disruptionInterval ??= 60;
  options.invariantInterval ??= DEFAULT_INVARIANT_INTERVAL_SECONDS;
  const steps = options.durationSeconds / options.timestep;
  if (!Number.isSafeInteger(Math.round(steps)) || Math.abs(steps - Math.round(steps)) > 1e-8) {
    throw new Error('Duration must be an exact multiple of the selected fixed timestep.');
  }
  return options;
}

// Positions and traits must match production rules: repairs.ts recognizes the exact roles
// "Maintenance", "Security" and "Security guard"; creature care recognizes "Caretaker".
// BEHAVIOR_RULES in roster.ts parses the traits.
export function personnelRoster() {
  const roles = [
    ['Researcher', '3', ['friendly'], 'Human'],
    ['Researcher', '5', ['fast', 'clumsy'], 'Human'],
    ['Intern', '1', ['shy'], 'Human'],
    ['Maintenance', '3', ['slow'], 'Human'],
    ['Security guard', '5', ['phase through walls'], 'Ghost'],
    ['Medical officer', '4', ['sleepy'], 'Human'],
    ['Caretaker', '3', ['friendly'], 'Human'],
    ['Lab assistant', '3', ['anti-social'], 'Feline'],
  ];
  return Array.from({ length: 32 }, (_, index) => {
    const [position, accessLevel, traits, species] = roles[index % roles.length];
    return toSimCharacter({
      id: `stress-personnel-${index + 1}`,
      data: {
        title: `Stress Personnel ${String(index + 1).padStart(2, '0')}`,
        position,
        species,
        height: index % 4 === 0 ? '1.8 m' : '1.7 m',
        accessLevel,
        employeeID: index + 1,
        positiveTraits: traits,
        negativeTraits: [],
        stats: { hunger: 100 - index % 3, thirst: 100 },
      },
    });
  }).filter(Boolean);
}

function creatureRoster() {
  return [
    ['stress-creature-safe', 'C-101', 'Safe', 'Moth'],
    ['stress-creature-containment', 'C-202', 'Containment', 'Lizard'],
    ['stress-creature-maximum', 'C-303', 'Maximum Containment', 'Shapeshifter'],
  ].map(([id, title, containmentClass, species]) => toSimCreature({
    id,
    data: { title, type: 'Creature', containmentClass, species, nickname: title },
  })).filter(Boolean);
}

function impostorRoster() {
  return [toSimImpostor({
    id: 'stress-creature-maximum',
    data: {
      title: 'Stress Shapeshifter',
      nickname: 'Mimic',
      usefulAbilities: ['shapeshifting'],
      noteableEvents: ['keeps escaping'],
    },
  })].filter(Boolean);
}

function makeWorld(roomData, clock) {
  const rooms = roomData.map((data) => new Room(data));
  const roster = personnelRoster();
  const world = new World({
    roster,
    creatureRoster: creatureRoster(),
    rooms,
    now: () => new Date(clock.value),
  });
  const director = new FacilityEventDirector(impostorRoster());
  world.populate();
  const recentEvents = [];
  world.hooks.log = (text, tone) => {
    recentEvents.push({ time: world.time, tone, text });
    if (recentEvents.length > MAX_DIAGNOSTICS) recentEvents.shift();
  };
  return { world, director, recentEvents };
}

function actorDetailsFromFinding(finding) {
  return {
    actor: finding.actor,
    id: finding.id,
    room: finding.room,
    position: finding.position,
    activity: finding.activity,
    spot: finding.spot,
  };
}

function currentClock(world) {
  return world.now().toISOString();
}

function addWarning(run, code, message, details = {}) {
  if (run.warnings.length >= MAX_DIAGNOSTICS || run.warnings.some((warning) => warning.code === code)) return;
  run.warnings.push({ code, message, ...details });
}

function sampleUpdatePercentile(samples, fraction) {
  if (!samples.length) return 0;
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)];
}

function resourceTrendWarnings(run, strict) {
  if (run.snapshots.length < 5 || run.snapshots.at(-1).simulatedSeconds <= WARMUP_SECONDS) return;
  const values = run.snapshots.slice(-5);
  const first = values[0].resources;
  const last = values.at(-1).resources;
  const growingResources = [];
  for (const [name, finalValue] of Object.entries(last)) {
    const series = values.map(({ resources }) => resources[name]);
    if (series.every((value, index) => index === 0 || value > series[index - 1]) &&
      finalValue - first[name] >= Math.max(20, first[name] * 0.5)) {
      growingResources.push(name);
      const bounded = name === 'particles' ? ` (the particle pool is capped at ${MAX_PARTICLES})` : '';
      const message = `${name} increased at each of five consecutive one-minute samples after the ${WARMUP_SECONDS}s warmup (${first[name]} to ${finalValue})${bounded}.`;
      const warning = { code: `resource-growth:${name}`, message };
      if (strict) {
        if (!run.failures.some((failure) => failure.code === warning.code)) {
          run.failures.push({ ...warning, severity: 'failure', strict: true });
        }
      }
      else addWarning(run, warning.code, warning.message);
    }
  }
  const heap = values.map(({ heapUsedBytes }) => heapUsedBytes);
  const rss = values.map(({ rssBytes }) => rssBytes);
  const increasing = (series) => series.every((value, index) => index === 0 || value > series[index - 1]);
  if (growingResources.length && increasing(heap) && increasing(rss) &&
    heap.at(-1) - heap[0] >= 32 * 1024 * 1024 && rss.at(-1) - rss[0] >= 32 * 1024 * 1024) {
    addWarning(run, 'memory-resource-growth',
      `Heap and RSS both rose by at least 32 MiB over five samples alongside growth in ${growingResources.join(', ')}; garbage collection and collection lifetime still need investigation.`);
  }
}

function interventionResult(run, name, status, attempted, reason = '', detail = '') {
  const entry = { at: run.world.time, name, status, attempted, ...(reason ? { reason } : {}), ...(detail ? { detail } : {}) };
  run.interventions.push(entry);
  run.recentEvents.push({ time: run.world.time, tone: status === 'triggered' ? 'warn' : 'muted', text: `Intervention ${status}: ${name}${reason || detail ? ` (${reason || detail})` : ''}` });
  if (run.recentEvents.length > MAX_DIAGNOSTICS) run.recentEvents.shift();
}

/**
 * The intact passage door of a containment cell, preferring cells whose creature is inside.
 * The cell flag sits on the corridor-side door linked to the cell, so both sides are checked.
 */
export function findContainmentDoor(world) {
  const candidates = [];
  for (const room of world.rooms.filter((candidate) => candidate.cell)) {
    for (const door of room.doors) {
      const link = door.to;
      const linked = link && world.room(link.room)?.doors.find((other) => other.id === link.door);
      if (!door.cell && !linked?.cell) continue;
      const state = world.passageDoorFor(door);
      if (!state || state.broken) continue;
      const occupant = world.creatures.find((creature) => creature.home === room && creature.contained);
      candidates.push({ room, door, state, occupant });
    }
  }
  return candidates.find(({ occupant }) => occupant) ?? candidates[0];
}

function disruptionPlan(world, director, run, interval) {
  const action = (name, at, callback) => ({ name, at, callback, done: false });
  return [
    action('floor blackout', interval, () => {
      const level = [...new Set(world.rooms.map((room) => world.level(room.level)))]
        .find((candidate) => candidate?.power.hasBreakers && candidate.power.breakersReady && !candidate.hasEvent('blackout'));
      if (!level) return { ok: false, reason: 'No floor has a ready breaker-backed power system.' };
      return { ok: level.startEvent('blackout'), reason: level.hasEvent('blackout') ? '' : 'Blackout was already active.' };
    }),
    action('facility earthquake', interval * 2, () => {
      const ok = world.events.startEvent('earthquake', interval);
      return { ok, reason: ok ? '' : 'Earthquake is already active.' };
    }),
    action('broken furniture or equipment', interval * 3, () => {
      const prop = world.rooms.flatMap((room) => room.props)
        .find((candidate) => candidate.kind.breakable && !candidate.kind.gridRole && !candidate.broken);
      if (!prop) return { ok: false, reason: 'No intact, non-grid breakable prop is available.' };
      const ok = prop.break();
      return { ok, reason: ok ? '' : `${prop.type} break operation was rejected.` };
    }),
    action('impostor activity', interval * 4, () => {
      const active = world.everyone().some((agent) => agent.impostor && !agent.removed);
      if (active) return { ok: false, reason: 'An impostor is already active.' };
      const ok = director.triggerImpostor(world);
      return { ok, reason: ok ? '' : 'The director found no eligible staff, impostor, or entrance.' };
    }),
    action('transformer failure', interval * 5, () => {
      const transformer = world.rooms.flatMap((room) => room.props)
        .find((candidate) => candidate.kind.gridRole === 'transformer' && !candidate.broken);
      if (!transformer) return { ok: false, reason: 'No intact transformer is available.' };
      const ok = transformer.break();
      return { ok, reason: ok ? '' : 'Transformer break operation was rejected.' };
    }),
    action('containment-door failure', interval * 6, () => {
      const found = findContainmentDoor(world);
      if (!found) return { ok: false, reason: 'No intact containment-cell passage door is available.' };
      const ok = found.state.break();
      const occupant = found.occupant ? `occupied by ${found.occupant.character.name}` : 'unoccupied';
      return ok
        ? { ok, detail: `Broke ${found.room.id} ${found.door.id} door (${occupant}).` }
        : { ok, reason: `${found.room.id} cell door break operation was rejected.` };
    }),
  ];
}

function diagnostic(run, failure) {
  return {
    scenario: run.scenario,
    seed: run.seed,
    initialSimulatedTime: run.initialTime,
    currentSimulatedTime: currentClock(run.world),
    elapsedSimulatedSeconds: run.world.time,
    updateNumber: run.updateNumber,
    timestepSeconds: run.timestep,
    invariant: failure.code,
    message: failure.message,
    ...actorDetailsFromFinding(failure),
    recentEvents: [...run.recentEvents],
    exception: failure.stack,
    reproduce: run.reproduce,
  };
}

export function runScenario(roomData, options, seed) {
  const clock = { value: Date.parse(options.initialTime) };
  const initialTime = new Date(clock.value).toISOString();
  const run = {
    scenario: options.scenario,
    seed,
    initialTime,
    timestep: options.timestep,
    world: null,
    director: null,
    recentEvents: [],
    warnings: [],
    failures: [],
    interventions: [],
    snapshots: [],
    updateNumber: 0,
    fullChecks: 0,
    finalFullCheck: 'skipped',
    strict: options.strict,
    reproduce: `npm run test:sim:stress -- --scenario=${options.scenario} --seed=${seed} --seconds=${options.durationSeconds} --timestep=${options.timestep === 1 / 60 ? '1/60' : options.timestep} --initial-time=${options.initialTime}${options.strict ? ' --strict' : ''}${options.scenario === 'disruptions' && options.disruptionInterval !== 60 ? ` --disruption-interval=${options.disruptionInterval}` : ''}${options.invariantInterval !== DEFAULT_INVARIANT_INTERVAL_SECONDS ? ` --invariant-interval=${options.invariantInterval}` : ''}`,
  };
  const started = performance.now();
  const timings = [];
  let timingIndex = 0;
  let nextSample = SAMPLE_INTERVAL_SECONDS;
  let nextReport = REPORT_INTERVAL_SECONDS;
  let nextFullCheck = options.invariantInterval;
  let updateMs = 0;
  let checkMs = 0;
  let lastFullCheckUpdate = -1;
  const fullCheck = (world) => {
    const fullStart = performance.now();
    const findings = inspectWorld(world);
    checkMs += performance.now() - fullStart;
    run.fullChecks++;
    lastFullCheckUpdate = run.updateNumber;
    const failures = findings.filter(({ severity }) => severity === 'failure');
    if (failures.length) {
      run.failures.push(...failures);
      return false;
    }
    for (const warning of findings.filter(({ severity }) => severity === 'warning')) {
      addWarning(run, warning.code, warning.message, warning);
    }
    return true;
  };
  withRandomSource(seededRandom(seed), () => {
    const { world, director, recentEvents } = makeWorld(roomData, clock);
    run.world = world;
    run.director = director;
    run.recentEvents = recentEvents;
    const interventions = options.scenario === 'disruptions'
      ? disruptionPlan(world, director, run, options.disruptionInterval)
      : [];
    const updates = Math.round(options.durationSeconds / options.timestep);

    for (let step = 0; step < updates; step++) {
      const dt = options.timestep;
      clock.value += dt * 1000;
      const updateStart = performance.now();
      try {
        world.update(dt);
        director.update(world, dt);
      } catch (error) {
        run.failures.push({
          code: 'simulation-exception',
          message: error instanceof Error ? error.message : String(error),
          stack: error instanceof Error ? error.stack : undefined,
        });
        break;
      }
      updateMs += performance.now() - updateStart;
      run.updateNumber++;
      const duration = performance.now() - updateStart;
      if (timings.length < MAX_TIMING_SAMPLES) timings.push(duration);
      else {
        timings[timingIndex] = duration;
        timingIndex = (timingIndex + 1) % MAX_TIMING_SAMPLES;
      }

      const checkStart = performance.now();
      const critical = inspectCriticalWorld(world);
      checkMs += performance.now() - checkStart;
      if (critical.length) {
        run.failures.push(...critical);
        break;
      }

      while (interventions.some(({ done, at }) => !done && world.time + 1e-9 >= at)) {
        const intervention = interventions.find(({ done, at }) => !done && world.time + 1e-9 >= at);
        intervention.done = true;
        try {
          const result = intervention.callback();
          interventionResult(run, intervention.name, result.ok ? 'triggered' : 'skipped', true, result.ok ? '' : result.reason, result.detail);
        } catch (error) {
          run.failures.push({
            code: 'intervention-exception',
            message: `${intervention.name}: ${error instanceof Error ? error.message : String(error)}`,
            stack: error instanceof Error ? error.stack : undefined,
          });
          break;
        }
      }
      if (run.failures.length) break;

      if (world.time + 1e-9 >= nextFullCheck) {
        if (!fullCheck(world)) break;
        nextFullCheck += options.invariantInterval;
      }

      if (world.time + 1e-9 >= nextSample) {
        const resources = summarizeResources(world);
        run.snapshots.push({
          simulatedSeconds: world.time,
          resources,
          heapUsedBytes: process.memoryUsage().heapUsed,
          rssBytes: process.memoryUsage().rss,
        });
        if (run.snapshots.length > MAX_REPORT_SNAPSHOTS) run.snapshots.shift();
        if (world.time + 1e-9 >= nextReport) {
          console.log(`  ${options.scenario} seed ${seed}: ${Math.floor(world.time)}s simulated; ${resources.personnel} personnel, ${resources.creatures} creatures, ${resources.groundItems} ground items.`);
          nextReport += REPORT_INTERVAL_SECONDS;
        }
        resourceTrendWarnings(run, options.strict);
        nextSample += SAMPLE_INTERVAL_SECONDS;
      }
    }
    // A run that finished cleanly always ends with a full check, unless its last update just had one.
    if (!run.failures.length && run.updateNumber === updates) {
      if (lastFullCheckUpdate === run.updateNumber) run.finalFullCheck = 'periodic';
      else {
        fullCheck(world);
        run.finalFullCheck = 'final';
      }
    }
    for (const intervention of interventions) {
      if (!intervention.done) {
        interventionResult(run, intervention.name, 'skipped', false, 'Simulation ended before its scheduled time.');
      }
    }

    if (run.failures.length) {
      const error = run.failures[0];
      run.diagnostic = diagnostic(run, error);
    }

    run.finalResources = summarizeResources(world);
  });

  const finished = performance.now();
  const realSeconds = (finished - started) / 1000;
  const simSeconds = run.world?.time ?? 0;
  run.performance = {
    realSeconds,
    updateAverageMs: run.updateNumber ? updateMs / run.updateNumber : 0,
    updateP95Ms: sampleUpdatePercentile(timings, 0.95),
    slowestRecentUpdateMs: timings.length ? Math.max(...timings) : 0,
    invariantCheckTotalMs: checkMs,
    simulatedSecondsPerRealSecond: realSeconds > 0 ? simSeconds / realSeconds : 0,
    heapUsedBytes: process.memoryUsage().heapUsed,
    rssBytes: process.memoryUsage().rss,
  };
  run.worldTimeSeconds = simSeconds;
  run.world = undefined;
  run.director = undefined;
  run.recentEvents = run.recentEvents.slice(-MAX_DIAGNOSTICS);
  return run;
}

function printRun(run) {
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

async function main() {
  const previousTz = process.env.TZ;
  process.env.TZ = 'UTC';
  try {
    const options = parseArgs(process.argv.slice(2));
    if (options.help) {
      console.log(usage());
      return 0;
    }
    console.log(`Loading production facility for ${options.scenario} scenario (${options.preset} preset, ${options.timestep}s steps, full checks every ${options.invariantInterval}s).`);
    const roomData = await loadFacility();
    console.log(`Loaded ${roomData.length} real facility rooms. Running ${options.seeds.length} seed(s), ${options.durationSeconds}s each.`);
    const runs = [];
    for (const seed of options.seeds) {
      const run = runScenario(roomData, options, seed);
      runs.push(run);
      printRun(run);
    }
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
    if (options.report) {
      const reportPath = path.resolve(options.report);
      await mkdir(path.dirname(reportPath), { recursive: true });
      await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
      console.log(`JSON report written to ${reportPath}`);
    }
    return runs.some(({ failures }) => failures.length) ? 1 : 0;
  } finally {
    if (previousTz === undefined) delete process.env.TZ;
    else process.env.TZ = previousTz;
  }
}

if (import.meta.main) {
  try {
    process.exitCode = await main();
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    console.error(usage());
    process.exitCode = 2;
  }
}
