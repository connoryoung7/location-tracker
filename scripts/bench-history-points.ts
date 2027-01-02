/**
 * Times the history points reads on a large synthetic history, to see whether
 * the time index is enough before reaching for spatial infrastructure.
 *
 *   bun scripts/bench-history-points.ts [--days 365] [--postgres]
 *
 * One tracker's seeded year: a fix every 2 minutes at home and at work, every
 * 10 seconds on the two commutes, about 1% inaccurate, and a 30-minute outage
 * every fourth day. For a day, a month and the whole history it times reading
 * the fixes, paging through `/history/points`, and building the Points view.
 * Runs on SQLite in a temporary file, and on a throwaway Postgres container
 * too with `--postgres`. Prints a Markdown table.
 */
import { SQL } from 'bun';
import { Database } from 'bun:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { buildLocationPointView } from '@/application/build-location-point-view.ts';
import {
  readHistoryPointPage,
  type HistoryPointCursor,
} from '@/application/read-history-points.ts';
import type { LocationHistoryRepository } from '@/domain/ports.ts';
import type { LocationPayload } from '@/domain/types.ts';
import { runMigrations } from '@/infrastructure/persistence/migrate.ts';
import { PostgresLocationRepository } from '@/repository/location-repository/postgres.repository.ts';
import { SqliteLocationRepository } from '@/repository/location-repository/sqlite.repository.ts';
import {
  POSTGRES_IMAGE,
  ThrowawayContainers,
  isDockerRunning,
  waitUntilReady,
} from './throwaway-containers.ts';

const { values } = parseArgs({
  options: { days: { type: 'string', default: '365' }, postgres: { type: 'boolean' } },
});
const DAYS = Number(values.days);
const USER = 'BM';
/** 2026-01-01T00:00:00Z. */
const START = 1_767_225_600;
const DAY = 86_400;
const HOME = { lat: 42.3467, lon: -71.0972 };
const WORK = { lat: 42.3601, lon: -71.0589 };
const AREAS = [
  { ...HOME, radius: 150 },
  { ...WORK, radius: 150 },
];

type Fix = Pick<LocationPayload, 'lat' | 'lon' | 'tst' | 'acc'>;

/** A seeded history, oldest first. */
function generateHistory(days: number): Fix[] {
  let state = 42;
  const random = () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
  const jitter = (meters: number) => ((random() - 0.5) * 2 * meters) / 111_195;
  const fixes: Fix[] = [];
  const push = (tst: number, lat: number, lon: number) => {
    const isBad = random() < 0.01;
    fixes.push({
      tst,
      lat: lat + jitter(isBad ? 2_000 : 8),
      lon: lon + jitter(isBad ? 2_000 : 8),
      acc: isBad ? 1_500 : Math.round(5 + random() * 20),
    });
  };
  const stay = (at: typeof HOME, from: number, to: number) => {
    for (let tst = from; tst < to; tst += 120) push(tst, at.lat, at.lon);
  };
  const drive = (from: typeof HOME, to: typeof HOME, start: number, seconds: number) => {
    for (let t = 0; t < seconds; t += 10) {
      const share = t / seconds;
      // A bend in the road, so the route has a shape to keep.
      const bend = Math.sin(share * Math.PI) * 0.01;
      push(
        start + t,
        from.lat + (to.lat - from.lat) * share + bend,
        from.lon + (to.lon - from.lon) * share,
      );
    }
  };
  for (let day = 0; day < days; day += 1) {
    const midnight = START + day * DAY;
    const at = (hours: number) => midnight + Math.round(hours * 3_600);
    stay(HOME, at(0), at(8));
    drive(HOME, WORK, at(8), 30 * 60);
    stay(WORK, at(8.5), at(17.5));
    drive(WORK, HOME, at(17.5), 35 * 60);
    stay(HOME, at(17.5 + 35 / 60), at(24));
  }
  // An outage every fourth day, mid-morning at work.
  return fixes.filter((fix) => {
    const day = Math.floor((fix.tst - START) / DAY);
    const hour = (fix.tst - START - day * DAY) / 3_600;
    return !(day % 4 === 0 && hour >= 10 && hour < 10.5);
  });
}

/** The median of `runs` timings of `work`, in milliseconds, and its last result. */
async function time<Result>(
  runs: number,
  work: () => Promise<Result>,
): Promise<{ ms: number; result: Result }> {
  const timings: number[] = [];
  let result!: Result;
  for (let run = 0; run < runs; run += 1) {
    const started = performance.now();
    result = await work();
    timings.push(performance.now() - started);
  }
  timings.sort((a, b) => a - b);
  return { ms: timings[Math.floor(timings.length / 2)]!, result };
}

async function readFixes(
  repo: Pick<LocationHistoryRepository, 'listLocations'>,
  window: { from: number; to: number },
): Promise<LocationPayload[]> {
  const fixes: LocationPayload[] = [];
  for await (const fix of repo.listLocations(USER, { from: window.from, to: window.to - 1 })) {
    fixes.push(fix);
  }
  return fixes;
}

async function pageThrough(
  repo: Pick<LocationHistoryRepository, 'listLocations'>,
  window: { from: number; to: number },
  limit: number,
): Promise<{ points: number; pages: number }> {
  let cursor: HistoryPointCursor | undefined;
  let points = 0;
  let pages = 0;
  do {
    const page = await readHistoryPointPage(repo, USER, window, {
      ...(cursor ? { cursor } : {}),
      limit,
    });
    points += page.points.length;
    pages += 1;
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return { points, pages };
}

type Row = string[];

async function measure(
  backend: string,
  repo: Pick<LocationHistoryRepository, 'listLocations'>,
): Promise<Row[]> {
  const middle = START + Math.floor(DAYS / 2) * DAY;
  const windows = [
    { name: 'day', from: middle, to: middle + DAY, runs: 7 },
    { name: 'month', from: middle, to: middle + 30 * DAY, runs: 5 },
    { name: `${DAYS} days`, from: START, to: START + DAYS * DAY, runs: 3 },
  ];
  const rows: Row[] = [];
  for (const { name, runs, ...window } of windows) {
    const read = await time(runs, () => readFixes(repo, window));
    const paged = await time(runs, () => pageThrough(repo, window, 1_000));
    const pagedLarge = await time(runs, () => pageThrough(repo, window, 5_000));
    const view = await time(runs, async () =>
      buildLocationPointView(USER, await readFixes(repo, window), { areas: AREAS }),
    );
    const buildOnly = await time(runs, async () =>
      buildLocationPointView(USER, read.result, { areas: AREAS }),
    );
    const bytes = JSON.stringify(view.result).length;
    rows.push([
      backend,
      name,
      read.result.length.toLocaleString('en-US'),
      read.ms.toFixed(0),
      `${paged.ms.toFixed(0)} (${paged.result.pages})`,
      `${pagedLarge.ms.toFixed(0)} (${pagedLarge.result.pages})`,
      view.ms.toFixed(0),
      buildOnly.ms.toFixed(0),
      `${view.result.shown.toLocaleString('en-US')} · ${view.result.gapCount}`,
      `${(bytes / 1024).toFixed(0)} KiB`,
    ]);
  }
  return rows;
}

function printTable(rows: Row[]) {
  const header = [
    'Store',
    'Window',
    'Fixes',
    'Read (ms)',
    'Pages of 1,000 (ms, pages)',
    'Pages of 5,000 (ms, pages)',
    'Points view (ms)',
    'Of which building it (ms)',
    'Drawn · gaps',
    'View JSON',
  ];
  const widths = header.map((title, column) =>
    Math.max(title.length, ...rows.map((row) => row[column]!.length)),
  );
  const line = (cells: string[]) =>
    `| ${cells.map((cell, column) => cell.padEnd(widths[column]!)).join(' | ')} |`;
  console.log(line(header));
  console.log(line(widths.map((width) => '-'.repeat(width))));
  for (const row of rows) console.log(line(row));
}

const history = generateHistory(DAYS);
console.warn(`Generated ${history.length.toLocaleString('en-US')} fixes over ${DAYS} days`);
const rows: Row[] = [];

const folder = mkdtempSync(join(tmpdir(), 'bench-history-points-'));
try {
  const db = new Database(join(folder, 'bench.db'));
  runMigrations(db);
  const insert = db.prepare(
    'INSERT INTO locations (lat, lon, tst, tid, acc) VALUES (?, ?, ?, ?, ?)',
  );
  db.transaction(() => {
    for (const fix of history) insert.run(fix.lat, fix.lon, fix.tst, USER, fix.acc ?? null);
  })();
  rows.push(...(await measure('SQLite', new SqliteLocationRepository(db))));
  db.close();
} finally {
  rmSync(folder, { recursive: true, force: true });
}

if (values.postgres) {
  if (!(await isDockerRunning())) throw new Error('Docker is needed for the Postgres run');
  const containers = new ThrowawayContainers('location-tracker-bench');
  containers.removeOnSignal();
  try {
    const port = await containers.run('postgres', POSTGRES_IMAGE, 5432, {
      POSTGRES_PASSWORD: 'bench',
      POSTGRES_DB: 'bench',
    });
    const sql = new SQL(`postgres://postgres:bench@127.0.0.1:${port}/bench`);
    await waitUntilReady('Postgres', () => sql`SELECT 1`);
    const repo = new PostgresLocationRepository(sql);
    await repo.migrate();
    for (let start = 0; start < history.length; start += 5_000) {
      const batch = history
        .slice(start, start + 5_000)
        .map((fix) => ({ ...fix, acc: fix.acc ?? null, tid: USER }));
      await sql`INSERT INTO locations ${sql(batch, 'lat', 'lon', 'tst', 'tid', 'acc')}`;
    }
    await sql`ANALYZE locations`;
    rows.push(...(await measure('Postgres', repo)));
    await sql.close();
  } finally {
    await containers.removeAll();
  }
}

printTable(rows);
