import { SQL } from 'bun';
import { Database } from 'bun:sqlite';
import type {
  AreaCategoryRepository,
  AreaEventRepository,
  AreaRepository,
  LocationHistoryRepository,
  LocationRepository,
  ReplayStateRepository,
  RouteRuleRepository,
  TrackedUserRepository,
  UserLock,
  VisitRepository,
} from '@/domain/ports.ts';
import { runMigrations } from '@/infrastructure/persistence/migrate.ts';
import { PostgresAreaCategoryRepository } from '@/repository/area-category-repository/postgres.repository.ts';
import { SqliteAreaCategoryRepository } from '@/repository/area-category-repository/sqlite.repository.ts';
import { PostgresAreaRepository } from '@/repository/area-repository/postgres.repository.ts';
import { SqliteAreaRepository } from '@/repository/area-repository/sqlite.repository.ts';
import { PostgresLocationRepository } from '@/repository/location-repository/postgres.repository.ts';
import { SqliteLocationRepository } from '@/repository/location-repository/sqlite.repository.ts';
import { PostgresRouteRuleRepository } from '@/repository/route-rule-repository/postgres.repository.ts';
import { SqliteRouteRuleRepository } from '@/repository/route-rule-repository/sqlite.repository.ts';

/** Every port the location repository classes implement. */
export type LocationStore = LocationRepository &
  LocationHistoryRepository &
  AreaEventRepository &
  TrackedUserRepository &
  VisitRepository &
  UserLock & { replayState: ReplayStateRepository };

/**
 * One storage backend's repositories, sharing a database, for the contract
 * suites that every backend must pass.
 */
export type RepositoryBackend = {
  locations: LocationStore;
  areas: AreaRepository;
  categories: AreaCategoryRepository;
  routeRules: RouteRuleRepository;
  /** Empties every table, keeping the schema. */
  reset(): Promise<void>;
  close(): Promise<void>;
};

/** Opens a fresh backend; each contract suite opens its own. */
export type RepositoryBackendOpener = () => Promise<RepositoryBackend>;

const TABLES = [
  'locations',
  'transitions',
  'waypoints',
  'addresses',
  'area_events',
  'areas',
  'area_categories',
  'route_rules',
  'route_rule_firings',
  'geofence_replay_state',
];

/** An in-memory SQLite database, migrated the way the app migrates it. */
export async function openSqliteBackend(): Promise<RepositoryBackend> {
  const db = new Database(':memory:');
  runMigrations(db);
  return {
    locations: new SqliteLocationRepository(db),
    areas: new SqliteAreaRepository(db),
    categories: new SqliteAreaCategoryRepository(db),
    routeRules: new SqliteRouteRuleRepository(db),
    reset: async () => {
      for (const table of TABLES) db.run(`DELETE FROM ${table}`);
    },
    close: async () => db.close(),
  };
}

/** A throwaway Postgres database, migrated by `PostgresLocationRepository`. */
export async function openPostgresBackend(url: string): Promise<RepositoryBackend> {
  const sql = new SQL(url);
  const locations = new PostgresLocationRepository(sql);
  await locations.migrate();
  return {
    locations,
    areas: new PostgresAreaRepository(sql),
    categories: new PostgresAreaCategoryRepository(sql),
    routeRules: new PostgresRouteRuleRepository(sql),
    reset: async () => {
      await sql.unsafe(`TRUNCATE ${TABLES.join(', ')} RESTART IDENTITY`);
    },
    close: () => sql.close(),
  };
}
