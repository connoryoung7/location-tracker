import type { RouteRule, RouteRuleFiring } from '@/domain/types.ts';

/** A `route_rules` row as both SQLite and Postgres return it. */
export type RouteRuleRow = {
  id: string;
  user_id: string;
  name: string;
  /** A JSON array of area IDs. */
  steps: string;
  max_stops: number;
  within_seconds: number | null;
  /** 0 or 1 in SQLite, a boolean in Postgres. */
  is_enabled: number | boolean;
};

export type RouteRuleFiringRow = {
  rule_id: string;
  user_id: string;
  arrived_at: number;
  fired_at: number;
};

export const RULE_COLUMNS = 'id, user_id, name, steps, max_stops, within_seconds, is_enabled';

export function toRouteRule(row: RouteRuleRow): RouteRule {
  return {
    id: row.id,
    userId: row.user_id,
    name: row.name,
    steps: JSON.parse(row.steps) as string[],
    maxStops: Number(row.max_stops),
    withinSeconds: row.within_seconds === null ? null : Number(row.within_seconds),
    isEnabled: Boolean(row.is_enabled),
  };
}

export function toRouteRuleFiring(row: RouteRuleFiringRow): RouteRuleFiring {
  return {
    ruleId: row.rule_id,
    userId: row.user_id,
    arrivedAt: Number(row.arrived_at),
    firedAt: Number(row.fired_at),
  };
}
