import { loadFacility } from '../src/lib/sim/rooms/roomLoader.ts';
import { parseArgs, usage } from './stress/options.mjs';
import { printRun, writeReport } from './stress/report.mjs';
import { runScenario } from './stress/runner.mjs';

// Headless soak runner: simulates the production facility for a long stretch and checks invariants as it goes.
// Options, rosters, scenarios, invariants and reporting live in ./stress and ./sim-stress-invariants.mjs.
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
    if (options.report) await writeReport(options, runs);
    return runs.some(({ failures }) => failures.length) ? 1 : 0;
  } finally {
    if (previousTz === undefined) delete process.env.TZ;
    else process.env.TZ = previousTz;
  }
}

try {
  process.exitCode = await main();
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  console.error(usage());
  process.exitCode = 2;
}
