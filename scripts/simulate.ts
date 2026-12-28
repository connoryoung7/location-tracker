/**
 * Plays a synthetic scenario through ingestion.
 *
 *   bun scripts/simulate.ts list
 *   bun scripts/simulate.ts <scenario | all> [--seed=N] [--geofence=auto|replay|redis] [--db=path]
 *   bun scripts/simulate.ts <scenario> --payloads
 *   bun scripts/simulate.ts <scenario> <url>
 *
 * Without a URL, the scenario runs in this process against an isolated SQLite
 * database, and the result is printed as JSON on stdout: what was stored and
 * published, and a line diff against what the scenario expects. A readable
 * diff goes to stderr. The exit code is 0 only when the outcome matches.
 * `all` exits 0 when every scenario matches, except those marked with a known
 * issue, which must still differ.
 *
 * The geofence is the live Lua script when a Redis is reachable (`--redis-url`,
 * `TEST_REDIS_URL`, or redis://localhost:6379/1), and otherwise the same rules
 * in TypeScript. `--geofence` picks one. Only keys for this run's own
 * `sim-…` users are written, and they are removed afterwards.
 *
 * `--payloads` prints the scenario's payloads as JSON lines, in delivery order.
 *
 * With a URL, the scenario's areas and fixes are sent to a running ingestion
 * server (`POST /areas`, `POST /pub`) under `sim-` tracker IDs, and the
 * replies are summarised. Use a development server: the fixes are stored.
 */
import { RedisClient } from 'bun';
import { SCENARIOS, findScenario } from '@/test/scenarios/catalog/index.ts';
import { formatDiff } from '@/test/scenarios/scenario-diff.ts';
import {
  runScenario,
  type ScenarioGeofence,
  type ScenarioRunResult,
} from '@/test/scenarios/scenario-runner.ts';
import {
  buildScenarioDeliveries,
  toCoordinates,
  type Scenario,
} from '@/test/scenarios/scenario.ts';
import { isListening } from '@/test/is-listening.ts';

const DEFAULT_REDIS_URL = 'redis://localhost:6379/1';
const HTTP_TID_PREFIX = 'sim-';

type Options = {
  seed?: number;
  geofence: 'auto' | 'replay' | 'redis';
  redisUrl?: string;
  dbPath?: string;
  isPayloads: boolean;
};

function parseArguments(argv: string[]): { positional: string[]; options: Options } {
  const positional: string[] = [];
  const options: Options = { geofence: 'auto', isPayloads: false };
  for (const argument of argv) {
    const [flag, value] = argument.split('=', 2) as [string, string | undefined];
    if (flag === '--seed') options.seed = Number(value);
    else if (flag === '--geofence') options.geofence = value as Options['geofence'];
    else if (flag === '--redis-url') options.redisUrl = value;
    else if (flag === '--db') options.dbPath = value;
    else if (flag === '--payloads') options.isPayloads = true;
    else if (flag.startsWith('--')) throw new Error(`Unknown option ${flag}`);
    else positional.push(argument);
  }
  if (options.seed !== undefined && !Number.isInteger(options.seed)) {
    throw new Error('--seed must be an integer');
  }
  if (!['auto', 'replay', 'redis'].includes(options.geofence)) {
    throw new Error('--geofence must be auto, replay or redis');
  }
  return { positional, options };
}

async function openGeofence(options: Options): Promise<ScenarioGeofence> {
  if (options.geofence === 'replay') return { kind: 'replay' };
  const url = options.redisUrl ?? process.env.TEST_REDIS_URL?.trim() ?? DEFAULT_REDIS_URL;
  if (options.geofence === 'auto' && !(await isListening(url, 6379))) return { kind: 'replay' };
  const redis = new RedisClient(url, { maxRetries: 0, enableOfflineQueue: false });
  await redis.connect();
  return { kind: 'redis', redis };
}

function report(result: ScenarioRunResult, scenario: Scenario): void {
  if (result.isMatch) {
    console.error(
      `${scenario.name}: matches (${result.deliveries} fixes, ${result.geofence} geofence)`,
    );
    return;
  }
  const known = scenario.knownIssue
    ? ` (known issue #${scenario.knownIssue.issue}: ${scenario.knownIssue.summary})`
    : '';
  console.error(`${scenario.name}: differs from what it expects${known}`);
  if (result.diff.length) console.error(formatDiff(result.diff));
  for (const error of result.errors) console.error(`  ingestion logged: ${error}`);
}

async function simulateInProcess(scenarios: Scenario[], options: Options): Promise<number> {
  const geofence = await openGeofence(options);
  const results = [];
  let isPassing = true;
  try {
    for (const scenario of scenarios) {
      const result = await runScenario(scenario, {
        geofence,
        seed: options.seed,
        dbPath: options.dbPath,
      });
      report(result, scenario);
      results.push({ ...result, knownIssue: scenario.knownIssue ?? null });
      // Alone, a scenario must match. In `all`, a known issue must still show.
      const isExpected =
        scenarios.length > 1 && scenario.knownIssue ? !result.isMatch : result.isMatch;
      isPassing &&= isExpected;
    }
  } finally {
    if (geofence.kind === 'redis') geofence.redis.close();
  }
  console.log(JSON.stringify(results.length === 1 ? results[0] : results, null, 2));
  return isPassing ? 0 : 1;
}

async function simulateOverHttp(
  scenario: Scenario,
  url: string,
  options: Options,
): Promise<number> {
  const base = url.replace(/\/$/, '');
  const statuses: Record<string, number> = {};
  const post = async (path: string, body: unknown) => {
    const response = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    statuses[response.status] = (statuses[response.status] ?? 0) + 1;
    return response.ok;
  };

  let areas = 0;
  for (const device of scenario.devices) {
    for (const name of device.areas) {
      const place = scenario.places.find((candidate) => candidate.name === name)!;
      const userId = `${HTTP_TID_PREFIX}${device.tid}`;
      const id = `${userId}-${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;
      if (
        await post('/areas', { id, userId, name, ...toCoordinates(place.at), radius: place.radius })
      )
        areas += 1;
    }
  }
  const deliveries = buildScenarioDeliveries(scenario, {
    seed: options.seed,
    tidPrefix: HTTP_TID_PREFIX,
  });
  let failed = 0;
  for (const { payload } of deliveries) if (!(await post('/pub', payload))) failed += 1;

  console.log(
    JSON.stringify(
      { scenario: scenario.name, url: base, areas, sent: deliveries.length, failed, statuses },
      null,
      2,
    ),
  );
  console.error(
    `${scenario.name}: sent ${deliveries.length} fixes to ${base} as ${HTTP_TID_PREFIX}* users; ` +
      'compare events in the map UI, or run without a URL for a diff',
  );
  return failed === 0 ? 0 : 1;
}

async function main(argv: string[]): Promise<number> {
  const { positional, options } = parseArguments(argv);
  const [name, url] = positional;
  if (!name) {
    console.error(
      'Usage: just simulate <scenario | all | list> [url] [--seed=N] [--geofence=auto|replay|redis] [--payloads] [--db=path]\n',
    );
  }
  if (!name || name === 'list') {
    for (const scenario of SCENARIOS) {
      const known = scenario.knownIssue ? `  [known issue #${scenario.knownIssue.issue}]` : '';
      console.log(`${scenario.name.padEnd(24)}${scenario.summary}${known}`);
    }
    return name ? 0 : 2;
  }
  const scenarios =
    name === 'all' ? SCENARIOS : [findScenario(name)].filter((s) => s !== undefined);
  if (scenarios.length === 0) {
    console.error(`No scenario called ${name}. Run \`just simulate list\` to see them.`);
    return 2;
  }
  if (options.isPayloads) {
    for (const scenario of scenarios) {
      for (const delivery of buildScenarioDeliveries(scenario, { seed: options.seed })) {
        console.log(JSON.stringify(delivery));
      }
    }
    return 0;
  }
  if (options.dbPath) {
    // One run per file: a second run's rows would mix with the first's.
    if (scenarios.length !== 1) throw new Error('--db keeps one scenario; name one, not all');
    if (await Bun.file(options.dbPath).exists()) {
      throw new Error(`${options.dbPath} already exists; pick a new path or remove it first`);
    }
  }
  if (url) {
    if (scenarios.length !== 1) throw new Error('Send one scenario at a time over HTTP');
    return simulateOverHttp(scenarios[0]!, url, options);
  }
  return simulateInProcess(scenarios, options);
}

if (import.meta.main) {
  try {
    process.exit(await main(process.argv.slice(2)));
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exit(2);
  }
}
