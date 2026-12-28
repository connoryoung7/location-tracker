import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { runMigrations } from '@/infrastructure/persistence/migrate.ts';
import { describeLocationRepositoryContract } from '@/repository/location-repository/location-repository.contract.ts';
import { SqliteLocationRepository } from '@/repository/location-repository/sqlite.repository.ts';
import { openSqliteBackend } from '@/test/repository-backends.ts';

describeLocationRepositoryContract('SQLite', openSqliteBackend);

test('SQLite releases its write lock and rolls back replay after a worker is killed', async () => {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const directory = await mkdtemp('/tmp/location-replay-');
  const path = `${directory}/test.db`;
  const db = new Database(path);
  runMigrations(db);
  const repo = new SqliteLocationRepository(db);
  const child = Bun.spawn(
    [
      process.execPath,
      '-e',
      `
    import { Database } from 'bun:sqlite';
    import { SqliteLocationRepository } from './src/repository/location-repository/sqlite.repository.ts';
    const repo = new SqliteLocationRepository(new Database(process.env.TEST_SQLITE_PATH));
    await repo.withUserLock('u', async () => {
      await repo.replaceAreaEvents('u', [], { inside: ['a'], pending: [] });
      console.log('locked');
      await new Promise(() => {});
    });
  `,
    ],
    { env: { ...process.env, TEST_SQLITE_PATH: path }, stdout: 'pipe', stderr: 'pipe' },
  );
  try {
    const ready = await child.stdout.getReader().read();
    expect(new TextDecoder().decode(ready.value)).toContain('locked');
    child.kill('SIGKILL');
    await child.exited;
    await repo.withUserLock('u', async () => {
      expect(await repo.replayState.readReplayState('u')).toBeUndefined();
    });
  } finally {
    child.kill();
    await child.exited;
    db.close();
    await rm(directory, { recursive: true });
  }
});

test("reads one user's fixes over a time frame through the (tid, tst) index", () => {
  const db = new Database(':memory:');
  runMigrations(db);
  try {
    const plan = db
      .query(
        'EXPLAIN QUERY PLAN SELECT lat, lon, tst, tid, acc FROM locations WHERE tid = ? AND tst >= ? AND tst <= ? ORDER BY tst, id',
      )
      .all('u', 0, 10) as { detail: string }[];
    expect(plan.map((step) => step.detail).join('\n')).toContain('locations_tid_tst_idx');
  } finally {
    db.close();
  }
});
