import { afterAll, expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import { findScenario } from '@/test/scenarios/catalog/index.ts';
import { runScenario } from '@/test/scenarios/scenario-runner.ts';

const workDir = await mkdtemp(join(tmpdir(), 'measure-fixes-'));
afterAll(() => rm(workDir, { recursive: true, force: true }));

async function measure(dbPath: string) {
  const script = join(import.meta.dir, 'measure-fixes.ts');
  const child = Bun.spawn([process.execPath, '--no-env-file', script, `--db=${dbPath}`], {
    stdout: 'pipe',
  });
  const output = await new Response(child.stdout).text();
  expect(await child.exited).toBe(0);
  return JSON.parse(output);
}

/** Stores a scenario's fixes in a fresh SQLite file and measures them. */
async function measureScenario(name: string) {
  const dbPath = join(workDir, `${name}.db`);
  await runScenario(findScenario(name)!, { geofence: { kind: 'replay' }, dbPath });
  return measure(dbPath);
}

test('tells moving cadence from still cadence', async () => {
  // Commute: a fix a minute on the move, every five minutes at a place.
  const measured = await measureScenario('commute');
  expect(measured.fixes).toBe(260);
  expect(measured.intervalSeconds.moving.p50).toBe(60);
  expect(measured.intervalSeconds.still.p50).toBe(300);
  expect(measured.repeats).toEqual({ sameSecond: 0, exact: 0 });
});

test('counts repeats, as a store from before fixes were deduplicated holds them', async () => {
  // Today's schema keeps one row per tracker, time and position; older stores have no such index.
  const dbPath = join(workDir, 'legacy.db');
  const db = new Database(dbPath, { create: true });
  db.run(`CREATE TABLE locations (
    id INTEGER PRIMARY KEY AUTOINCREMENT, tid TEXT, tst INTEGER, lat REAL, lon REAL, acc REAL)`);
  const insert = db.prepare(
    'INSERT INTO locations (tid, tst, lat, lon, acc) VALUES (?, ?, ?, ?, ?)',
  );
  for (const [tst, lat] of [
    [100, 1],
    [100, 1],
    [100, 2],
    [160, 1],
  ] as const) {
    insert.run('L1', tst, lat, 0, 10);
  }
  db.close();
  expect((await measure(dbPath)).repeats).toEqual({ sameSecond: 2, exact: 1 });
});

test('counts fixes that arrived after a newer one', async () => {
  // Offline sync: 30 queued fixes land after the 08:30 one, 1 to 30 minutes late.
  const late = (await measureScenario('offline-sync')).arrivedAfterNewer;
  expect(late.count).toBe(30);
  expect(late.lateBySeconds).toMatchObject({ p50: 900, max: 1800 });
});

test('prints no coordinates or tracker IDs', async () => {
  const output = JSON.stringify(await measureScenario('two-devices'));
  expect(output).not.toContain('P1');
  expect(output).not.toMatch(/37\.7|-122\./);
});
