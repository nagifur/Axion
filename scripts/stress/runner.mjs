import { performance } from 'node:perf_hooks';
import { FacilityEventDirector } from '../../src/lib/sim/events/facilityEvents.ts';
import { seededRandom, withRandomSource } from '../../src/lib/sim/random.ts';
import { Room } from '../../src/lib/sim/rooms/room.ts';
import { World } from '../../src/lib/sim/world.ts';
import { inspectCriticalWorld, inspectWorld, summarizeResources } from '../sim-stress-invariants.mjs';
import { MAX_DIAGNOSTICS, addWarning, failureDiagnostic, recordRecentEvent, resourceTrendWarnings } from './diagnostics.mjs';
import { disruptionPlan } from './disruptions.mjs';
import { reproduceCommand } from './options.mjs';
import { creatureRoster, impostorRoster, personnelRoster } from './rosters.mjs';

const SAMPLE_INTERVAL_SECONDS = 60;
const REPORT_INTERVAL_SECONDS = 5 * 60;
const MAX_TIMING_SAMPLES = 512;
const MAX_REPORT_SNAPSHOTS = 100;
// Scheduled times are compared against accumulated float time.
const TIME_SLACK = 1e-9;

const reached = (world, at) => world.time + TIME_SLACK >= at;
const errorMessage = (error) => error instanceof Error ? error.message : String(error);

function makeWorld(roomData, clock) {
  // Built in this order on purpose: the seeded random stream is already running.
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
  world.hooks.log = (text, tone) => recordRecentEvent(recentEvents, { time: world.time, tone, text });
  return { world, director, recentEvents };
}

function newRun(options, seed, initialTime) {
  return {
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
    reproduce: reproduceCommand(options, seed),
  };
}

/** Per-update timings (a rolling window) and the time spent in invariant checks. */
function newMeter() {
  const samples = [];
  let oldest = 0;
  return {
    samples,
    updateMs: 0,
    checkMs: 0,
    recordUpdate(ms) {
      this.updateMs += ms;
      if (samples.length < MAX_TIMING_SAMPLES) samples.push(ms);
      else {
        samples[oldest] = ms;
        oldest = (oldest + 1) % MAX_TIMING_SAMPLES;
      }
    },
    timeCheck(check) {
      const start = performance.now();
      try {
        return check();
      } finally {
        this.checkMs += performance.now() - start;
      }
    },
  };
}

function percentile(samples, fraction) {
  if (!samples.length) return 0;
  const sorted = [...samples].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * fraction) - 1)];
}

function recordIntervention(run, name, status, attempted, reason = '', detail = '') {
  const entry = { at: run.world.time, name, status, attempted, ...(reason ? { reason } : {}), ...(detail ? { detail } : {}) };
  run.interventions.push(entry);
  recordRecentEvent(run.recentEvents, {
    time: run.world.time,
    tone: status === 'triggered' ? 'warn' : 'muted',
    text: `Intervention ${status}: ${name}${reason || detail ? ` (${reason || detail})` : ''}`,
  });
}

/** Runs every intervention that has come due. Returns false once one throws. */
function runDueInterventions(run, interventions) {
  const { world } = run;
  const nextDue = () => interventions.find(({ done, at }) => !done && reached(world, at));
  for (let due = nextDue(); due; due = nextDue()) {
    due.done = true;
    try {
      const result = due.callback();
      recordIntervention(run, due.name, result.ok ? 'triggered' : 'skipped', true, result.ok ? '' : result.reason, result.detail);
    } catch (error) {
      run.failures.push({
        code: 'intervention-exception',
        message: `${due.name}: ${errorMessage(error)}`,
        stack: error instanceof Error ? error.stack : undefined,
      });
      return false;
    }
  }
  return true;
}

function takeSample(run, options, schedule) {
  const { world } = run;
  const resources = summarizeResources(world);
  run.snapshots.push({
    simulatedSeconds: world.time,
    resources,
    heapUsedBytes: process.memoryUsage().heapUsed,
    rssBytes: process.memoryUsage().rss,
  });
  if (run.snapshots.length > MAX_REPORT_SNAPSHOTS) run.snapshots.shift();
  if (reached(world, schedule.report)) {
    console.log(`  ${options.scenario} seed ${run.seed}: ${Math.floor(world.time)}s simulated; ${resources.personnel} personnel, ${resources.creatures} creatures, ${resources.groundItems} ground items.`);
    schedule.report += REPORT_INTERVAL_SECONDS;
  }
  resourceTrendWarnings(run, options.strict);
  schedule.sample += SAMPLE_INTERVAL_SECONDS;
}

/** The fixed-step loop. Stops at the first failure, which is left in `run.failures`. */
function simulate(run, roomData, options, clock, meter) {
  const { world, director, recentEvents } = makeWorld(roomData, clock);
  run.world = world;
  run.director = director;
  run.recentEvents = recentEvents;
  const interventions = options.scenario === 'disruptions'
    ? disruptionPlan(world, director, options.disruptionInterval)
    : [];
  const updates = Math.round(options.durationSeconds / options.timestep);
  const schedule = { sample: SAMPLE_INTERVAL_SECONDS, report: REPORT_INTERVAL_SECONDS, fullCheck: options.invariantInterval };
  let lastFullCheckUpdate = -1;

  // Returns false when the check found a failure.
  const fullCheck = () => {
    const findings = meter.timeCheck(() => inspectWorld(world));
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
        message: errorMessage(error),
        stack: error instanceof Error ? error.stack : undefined,
      });
      break;
    }
    meter.recordUpdate(performance.now() - updateStart);
    run.updateNumber++;

    const critical = meter.timeCheck(() => inspectCriticalWorld(world));
    if (critical.length) {
      run.failures.push(...critical);
      break;
    }
    if (!runDueInterventions(run, interventions)) break;
    if (reached(world, schedule.fullCheck)) {
      if (!fullCheck()) break;
      schedule.fullCheck += options.invariantInterval;
    }
    if (reached(world, schedule.sample)) takeSample(run, options, schedule);
  }

  // A run that finished cleanly always ends with a full check, unless its last update just had one.
  if (!run.failures.length && run.updateNumber === updates) {
    if (lastFullCheckUpdate === run.updateNumber) run.finalFullCheck = 'periodic';
    else {
      fullCheck();
      run.finalFullCheck = 'final';
    }
  }
  for (const intervention of interventions) {
    if (!intervention.done) recordIntervention(run, intervention.name, 'skipped', false, 'Simulation ended before its scheduled time.');
  }
  if (run.failures.length) run.diagnostic = failureDiagnostic(run, run.failures[0]);
  run.finalResources = summarizeResources(world);
}

/** Replaces the live world with the numbers worth keeping, so finished runs can be reported and discarded. */
function finishRun(run, meter, realSeconds) {
  const simSeconds = run.world?.time ?? 0;
  run.performance = {
    realSeconds,
    updateAverageMs: run.updateNumber ? meter.updateMs / run.updateNumber : 0,
    updateP95Ms: percentile(meter.samples, 0.95),
    slowestRecentUpdateMs: meter.samples.length ? Math.max(...meter.samples) : 0,
    invariantCheckTotalMs: meter.checkMs,
    simulatedSecondsPerRealSecond: realSeconds > 0 ? simSeconds / realSeconds : 0,
    heapUsedBytes: process.memoryUsage().heapUsed,
    rssBytes: process.memoryUsage().rss,
  };
  run.worldTimeSeconds = simSeconds;
  run.world = undefined;
  run.director = undefined;
  run.recentEvents = run.recentEvents.slice(-MAX_DIAGNOSTICS);
}

/** Simulates one seed of a scenario on the production facility and returns its findings. */
export function runScenario(roomData, options, seed) {
  const clock = { value: Date.parse(options.initialTime) };
  const run = newRun(options, seed, new Date(clock.value).toISOString());
  const meter = newMeter();
  const started = performance.now();
  withRandomSource(seededRandom(seed), () => simulate(run, roomData, options, clock, meter));
  finishRun(run, meter, (performance.now() - started) / 1000);
  return run;
}
