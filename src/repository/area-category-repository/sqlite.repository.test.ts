import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { runMigrations } from '@/infrastructure/persistence/migrate.ts';
import { describeAreaCategoryRepositoryContract } from '@/repository/area-category-repository/area-category-repository.contract.ts';
import { openSqliteBackend } from '@/test/repository-backends.ts';

describeAreaCategoryRepositoryContract('SQLite', openSqliteBackend);

test('a unique index backs up the case-insensitive name check in SQLite', () => {
  const db = new Database(':memory:');
  runMigrations(db);
  try {
    db.run(
      `INSERT INTO area_categories (id, user_id, name, color) VALUES ('c1', 'AB', 'Gym', 'blue')`,
    );

    expect(() =>
      db.run(
        `INSERT INTO area_categories (id, user_id, name, color) VALUES ('c2', 'AB', 'gym', 'blue')`,
      ),
    ).toThrow(/UNIQUE/);
  } finally {
    db.close();
  }
});
