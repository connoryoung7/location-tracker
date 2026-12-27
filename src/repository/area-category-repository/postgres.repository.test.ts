import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { SQL } from 'bun';
import { describeAreaCategoryRepositoryContract } from '@/repository/area-category-repository/area-category-repository.contract.ts';
import { PostgresLocationRepository } from '@/repository/location-repository/postgres.repository.ts';
import { openPostgresBackend } from '@/test/repository-backends.ts';
import { postgresTestUrl } from '@/test/services.ts';

// Use a dedicated throwaway database: this suite clears the area tables.
describe.skipIf(!postgresTestUrl)('Postgres', () => {
  describeAreaCategoryRepositoryContract('Postgres', () => openPostgresBackend(postgresTestUrl!));

  describe('PostgresAreaCategoryRepository schema', () => {
    let sql: SQL;

    beforeAll(async () => {
      sql = new SQL(postgresTestUrl!);
      // Running it twice must be harmless on an existing database.
      await new PostgresLocationRepository(sql).migrate();
      await new PostgresLocationRepository(sql).migrate();
      await sql`TRUNCATE areas, area_categories`;
    });
    afterAll(async () => {
      await sql.close();
    });

    test('a unique index backs up the case-insensitive name check', async () => {
      await sql`INSERT INTO area_categories (id, user_id, name, color) VALUES ('c1', 'AB', 'Gym', 'blue')`;
      // Wrapped in a real promise: a Bun SQL query is lazy, so handing the query
      // itself to `rejects` never runs it and the test hangs.
      const insertDuplicate = async () => {
        await sql`INSERT INTO area_categories (id, user_id, name, color) VALUES ('c2', 'AB', 'gym', 'blue')`;
      };
      await expect(insertDuplicate()).rejects.toThrow();
    });
  });
});
