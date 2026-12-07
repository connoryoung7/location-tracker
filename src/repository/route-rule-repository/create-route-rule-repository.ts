import type { RouteRuleRepository } from '@/domain/ports.ts';
import type { AreaStore } from '@/repository/area-repository/create-area-repository.ts';
import { PostgresRouteRuleRepository } from '@/repository/route-rule-repository/postgres.repository.ts';
import { SqliteRouteRuleRepository } from '@/repository/route-rule-repository/sqlite.repository.ts';

/** Route rules live in the same store as the areas they go through. */
export function createRouteRuleRepository(store: AreaStore): RouteRuleRepository {
  return store.kind === 'postgres'
    ? new PostgresRouteRuleRepository(store.sql)
    : new SqliteRouteRuleRepository(store.db);
}
