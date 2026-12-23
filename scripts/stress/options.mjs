export const PRESETS = {
  quick: { durationSeconds: 15 * 60, seeds: [41001, 41002, 41003] },
  standard: { durationSeconds: 2 * 60 * 60, seeds: [42001, 42002, 42003, 42004, 42005] },
  extended: { durationSeconds: 24 * 60 * 60, seeds: [43001, 43002, 43003] },
};
export const DEFAULT_INITIAL_TIME = '2026-01-05T05:55:00.000Z';
export const DEFAULT_DISRUPTION_INTERVAL_SECONDS = 60;
export const DEFAULT_INVARIANT_INTERVAL_SECONDS = 5 * 60;

export function usage() {
  return `Usage: npm run test:sim:stress -- [options]

Options:
  --preset=quick|standard|extended  Default: standard
  --seed=N                         Run one numeric seed instead of the preset seed list
  --seconds=N | --minutes=N | --hours=N
  --timestep=0.1|1/60              Default: 0.1 seconds
  --initial-time=ISO-8601          Default: ${DEFAULT_INITIAL_TIME}
  --scenario=normal|disruptions    Default: normal
  --disruption-interval=N          Seconds between scheduled interventions (default: ${DEFAULT_DISRUPTION_INTERVAL_SECONDS})
  --invariant-interval=N           Seconds between full consistency checks (default: ${DEFAULT_INVARIANT_INTERVAL_SECONDS})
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
  options.disruptionInterval ??= DEFAULT_DISRUPTION_INTERVAL_SECONDS;
  options.invariantInterval ??= DEFAULT_INVARIANT_INTERVAL_SECONDS;
  const steps = options.durationSeconds / options.timestep;
  if (!Number.isSafeInteger(Math.round(steps)) || Math.abs(steps - Math.round(steps)) > 1e-8) {
    throw new Error('Duration must be an exact multiple of the selected fixed timestep.');
  }
  return options;
}

/** The command line that repeats one seed of a run exactly, with only the non-default options spelled out. */
export function reproduceCommand(options, seed) {
  const flags = [
    `--scenario=${options.scenario}`,
    `--seed=${seed}`,
    `--seconds=${options.durationSeconds}`,
    `--timestep=${options.timestep === 1 / 60 ? '1/60' : options.timestep}`,
    `--initial-time=${options.initialTime}`,
  ];
  if (options.strict) flags.push('--strict');
  if (options.scenario === 'disruptions' && options.disruptionInterval !== DEFAULT_DISRUPTION_INTERVAL_SECONDS) {
    flags.push(`--disruption-interval=${options.disruptionInterval}`);
  }
  if (options.invariantInterval !== DEFAULT_INVARIANT_INTERVAL_SECONDS) {
    flags.push(`--invariant-interval=${options.invariantInterval}`);
  }
  return `npm run test:sim:stress -- ${flags.join(' ')}`;
}
