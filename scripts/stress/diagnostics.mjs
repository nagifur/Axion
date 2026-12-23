import { MAX_PARTICLES } from '../sim-stress-invariants.mjs';

/** Cap on retained warnings and on the recent-event window shown with a failure. */
export const MAX_DIAGNOSTICS = 60;
export const WARMUP_SECONDS = 5 * 60;
const GROWTH_SAMPLES = 5;
const MEMORY_GROWTH_BYTES = 32 * 1024 * 1024;

/** Adds a warning once per code, up to the diagnostics cap. */
export function addWarning(run, code, message, details = {}) {
  if (run.warnings.length >= MAX_DIAGNOSTICS || run.warnings.some((warning) => warning.code === code)) return;
  run.warnings.push({ code, message, ...details });
}

/** Appends to the rolling window of recent events that accompanies a failure. */
export function recordRecentEvent(events, event) {
  events.push(event);
  if (events.length > MAX_DIAGNOSTICS) events.shift();
}

const increasing = (series) => series.every((value, index) => index === 0 || value > series[index - 1]);

/**
 * Flags resources that grew at every one of the last five samples after the warmup. A growing resource is a warning
 * (a failure under `--strict`); growth together with rising heap and RSS adds a memory warning.
 */
export function resourceTrendWarnings(run, strict) {
  if (run.snapshots.length < GROWTH_SAMPLES || run.snapshots.at(-1).simulatedSeconds <= WARMUP_SECONDS) return;
  const values = run.snapshots.slice(-GROWTH_SAMPLES);
  const first = values[0].resources;
  const last = values.at(-1).resources;
  const growingResources = [];
  for (const [name, finalValue] of Object.entries(last)) {
    const series = values.map(({ resources }) => resources[name]);
    if (!increasing(series) || finalValue - first[name] < Math.max(20, first[name] * 0.5)) continue;
    growingResources.push(name);
    const bounded = name === 'particles' ? ` (the particle pool is capped at ${MAX_PARTICLES})` : '';
    const message = `${name} increased at each of five consecutive one-minute samples after the ${WARMUP_SECONDS}s warmup (${first[name]} to ${finalValue})${bounded}.`;
    const code = `resource-growth:${name}`;
    if (!strict) addWarning(run, code, message);
    else if (!run.failures.some((failure) => failure.code === code)) {
      run.failures.push({ code, message, severity: 'failure', strict: true });
    }
  }
  const heap = values.map(({ heapUsedBytes }) => heapUsedBytes);
  const rss = values.map(({ rssBytes }) => rssBytes);
  if (growingResources.length && increasing(heap) && increasing(rss) &&
    heap.at(-1) - heap[0] >= MEMORY_GROWTH_BYTES && rss.at(-1) - rss[0] >= MEMORY_GROWTH_BYTES) {
    addWarning(run, 'memory-resource-growth',
      `Heap and RSS both rose by at least 32 MiB over five samples alongside growth in ${growingResources.join(', ')}; garbage collection and collection lifetime still need investigation.`);
  }
}

/** Everything needed to reproduce and understand one failed run. */
export function failureDiagnostic(run, failure) {
  return {
    scenario: run.scenario,
    seed: run.seed,
    initialSimulatedTime: run.initialTime,
    currentSimulatedTime: run.world.now().toISOString(),
    elapsedSimulatedSeconds: run.world.time,
    updateNumber: run.updateNumber,
    timestepSeconds: run.timestep,
    invariant: failure.code,
    message: failure.message,
    actor: failure.actor,
    id: failure.id,
    room: failure.room,
    position: failure.position,
    activity: failure.activity,
    spot: failure.spot,
    recentEvents: [...run.recentEvents],
    exception: failure.stack,
    reproduce: run.reproduce,
  };
}
