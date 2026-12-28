import { test, expect } from 'bun:test';
import { Database } from 'bun:sqlite';
import { runMigrations } from '@/infrastructure/persistence/migrate.ts';
import { describeAreaRepositoryContract } from '@/repository/area-repository/area-repository.contract.ts';
import { SqliteAreaRepository } from '@/repository/area-repository/sqlite.repository.ts';
import { buildArea } from '@/test/factories.ts';
import { openSqliteBackend } from '@/test/repository-backends.ts';

describeAreaRepositoryContract('SQLite', openSqliteBackend);

test('SqliteAreaRepository survives a reopened database, unlike the Redis-only store', async () => {
  const path = `/tmp/area-repo-${Bun.randomUUIDv7()}.db`;
  const first = new Database(path, { create: true });
  runMigrations(first);
  await new SqliteAreaRepository(first).addArea(buildArea({ id: 'a1', userId: 'AB' }));
  first.close();

  const second = new Database(path);
  const areas = await new SqliteAreaRepository(second).listAllAreas();
  second.close();

  expect(areas).toHaveLength(1);
});
