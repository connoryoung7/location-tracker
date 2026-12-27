/**
 * Measures how a store's fixes were sampled, for `docs/data-model.md`:
 * intervals while moving and while still, reported accuracy, repeats, and
 * fixes that arrived after a newer one.
 *
 *   bun scripts/measure-fixes.ts --db=location-tracker.db
 *   bun scripts/measure-fixes.ts --postgres-url=postgres://…
 *
 * Only aggregates are printed: no coordinates, tracker IDs, dates or places,
 * so the output can be pasted into the doc. The store is only read (SQLite is
 * opened read-only).
 */
import { Database } from 'bun:sqlite';
import { SQL } from 'bun';
import { distanceMeters } from '@/application/replay-geofence.ts';

type Fix = { id: number; tst: number; lat: number; lon: number; acc: number | null };

/** Between two fixes the device moved if it went further than either fix's accuracy, at walking pace or faster. */
const MOVING_MIN_SPEED_MPS = 0.5;
const MOVING_MIN_DISTANCE_METERS = 20;
/** Longer gaps are counted, not averaged in: a phone off overnight says nothing about cadence. */
const GAP_SECONDS = 6 * 3600;
const POSTGRES_PAGE = 10_000;

/** Every tracker's fixes in arrival order, one tracker at a time. */
type FixSource = { trackers(): Promise<string[]>; fixes(tid: string): AsyncIterable<Fix[]> };

function sqliteSource(path: string): FixSource {
  const db = new Database(path, { readonly: true });
  return {
    trackers: async () =>
      db
        .query<{ tid: string }, []>('SELECT DISTINCT tid FROM locations')
        .all()
        .map(({ tid }) => tid),
    async *fixes(tid) {
      yield db
        .query<Fix, [string]>(
          'SELECT id, tst, lat, lon, acc FROM locations WHERE tid = ? ORDER BY id',
        )
        .all(tid);
    },
  };
}

function postgresSource(url: string): FixSource {
  const sql = new SQL(url);
  return {
    trackers: async () =>
      (await sql<{ tid: string }[]>`SELECT DISTINCT tid FROM locations`).map(({ tid }) => tid),
    async *fixes(tid) {
      for (let after = 0; ; ) {
        const page = await sql<Fix[]>`
          SELECT id, tst, lat, lon, acc FROM locations
          WHERE tid = ${tid} AND id > ${after} ORDER BY id LIMIT ${POSTGRES_PAGE}`;
        if (page.length === 0) return;
        yield page;
        after = page.at(-1)!.id;
      }
    },
  };
}

/** The value below which `fraction` of the sorted values fall (nearest rank). */
function quantile(sorted: number[], fraction: number): number | null {
  if (sorted.length === 0) return null;
  return sorted[Math.min(sorted.length - 1, Math.ceil(fraction * sorted.length) - 1)]!;
}

function summarize(values: number[]) {
  const sorted = values.toSorted((a, b) => a - b);
  return {
    count: sorted.length,
    p50: quantile(sorted, 0.5),
    p90: quantile(sorted, 0.9),
    p99: quantile(sorted, 0.99),
    max: sorted.at(-1) ?? null,
  };
}

function share(values: number[], above: number): number | null {
  if (values.length === 0) return null;
  return Math.round((values.filter((value) => value > above).length / values.length) * 1000) / 1000;
}

async function measure(source: FixSource) {
  const movingIntervals: number[] = [];
  const stillIntervals: number[] = [];
  const accuracies: number[] = [];
  const lateness: number[] = [];
  let [fixes, withoutAccuracy, sameSecond, exactRepeats, gaps, first, last] = [
    0,
    0,
    0,
    0,
    0,
    Infinity,
    -Infinity,
  ];
  const trackers = await source.trackers();

  for (const tid of trackers) {
    const all: Fix[] = [];
    for await (const page of source.fixes(tid)) all.push(...page);
    fixes += all.length;
    const seen = new Map<number, Fix[]>();
    let newest = -Infinity;
    for (const fix of all) {
      if (fix.acc === null) withoutAccuracy += 1;
      else accuracies.push(fix.acc);
      if (fix.tst < newest) lateness.push(newest - fix.tst);
      newest = Math.max(newest, fix.tst);
      const sameTime = seen.get(fix.tst) ?? [];
      if (sameTime.length) sameSecond += 1;
      if (sameTime.some((other) => other.lat === fix.lat && other.lon === fix.lon))
        exactRepeats += 1;
      seen.set(fix.tst, [...sameTime, fix]);
    }

    // Cadence: one fix per second, in time order.
    const byTime = [...seen.values()].map((sameTime) => sameTime[0]!).sort((a, b) => a.tst - b.tst);
    if (byTime.length) {
      first = Math.min(first, byTime[0]!.tst);
      last = Math.max(last, byTime.at(-1)!.tst);
    }
    for (let i = 1; i < byTime.length; i += 1) {
      const [a, b] = [byTime[i - 1]!, byTime[i]!];
      const seconds = b.tst - a.tst;
      if (seconds > GAP_SECONDS) {
        gaps += 1;
        continue;
      }
      const meters = distanceMeters(a, b.lat, b.lon);
      const isMoving =
        meters > Math.max(a.acc ?? 0, b.acc ?? 0, MOVING_MIN_DISTANCE_METERS) &&
        meters / seconds >= MOVING_MIN_SPEED_MPS;
      (isMoving ? movingIntervals : stillIntervals).push(seconds);
    }
  }

  return {
    trackers: trackers.length,
    fixes,
    spanDays: fixes ? Math.round(((last - first) / 86_400) * 10) / 10 : 0,
    intervalSeconds: {
      moving: summarize(movingIntervals),
      still: summarize(stillIntervals),
      gapsOverSixHours: gaps,
    },
    accuracyMeters: {
      ...summarize(accuracies),
      missing: withoutAccuracy,
      shareOver50: share(accuracies, 50),
      shareOver100: share(accuracies, 100),
      shareOver500: share(accuracies, 500),
    },
    repeats: { sameSecond, exact: exactRepeats },
    arrivedAfterNewer: { count: lateness.length, lateBySeconds: summarize(lateness) },
  };
}

const args = Object.fromEntries(
  process.argv
    .slice(2)
    .map((argument) => argument.replace(/^--/, '').split('=', 2) as [string, string]),
);
if (!args.db === !args['postgres-url']) {
  console.error('Usage: bun scripts/measure-fixes.ts --db=<sqlite file> | --postgres-url=<url>');
  process.exit(2);
}
const source = args.db ? sqliteSource(args.db) : postgresSource(args['postgres-url']!);
console.log(JSON.stringify(await measure(source), null, 2));
process.exit(0);
