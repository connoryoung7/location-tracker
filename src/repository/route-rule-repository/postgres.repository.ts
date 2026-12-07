import type { SQL } from 'bun';
import type { RouteRuleRepository } from '@/domain/ports.ts';
import type { RouteRule, RouteRuleFiring } from '@/domain/types.ts';
import {
  toRouteRule,
  toRouteRuleFiring,
  type RouteRuleFiringRow,
  type RouteRuleRow,
} from '@/repository/route-rule-repository/route-rule-row.ts';

/**
 * Route rules in Postgres. The tables are created by
 * `PostgresLocationRepository.migrate()`, alongside `area_events`.
 */
export class PostgresRouteRuleRepository implements RouteRuleRepository {
  private conn: SQL;

  constructor(conn: SQL) {
    this.conn = conn;
  }

  async listRules(userId: string): Promise<RouteRule[]> {
    const rows = (await this.conn`
      SELECT id, user_id, name, steps, max_stops, within_seconds, is_enabled FROM route_rules
      WHERE user_id = ${userId}
      ORDER BY lower(name), id
    `) as RouteRuleRow[];
    return rows.map(toRouteRule);
  }

  async getRule(userId: string, ruleId: string): Promise<RouteRule | undefined> {
    const rows = (await this.conn`
      SELECT id, user_id, name, steps, max_stops, within_seconds, is_enabled FROM route_rules
      WHERE id = ${ruleId} AND user_id = ${userId}
    `) as RouteRuleRow[];
    return rows[0] ? toRouteRule(rows[0]) : undefined;
  }

  async addRule(rule: RouteRule): Promise<void> {
    await this.conn`
      INSERT INTO route_rules (id, user_id, name, steps, max_stops, within_seconds, is_enabled)
      VALUES (
        ${rule.id},
        ${rule.userId},
        ${rule.name},
        ${JSON.stringify(rule.steps)},
        ${rule.maxStops},
        ${rule.withinSeconds},
        ${rule.isEnabled}
      )
    `;
  }

  async updateRule(
    userId: string,
    ruleId: string,
    changes: Partial<Omit<RouteRule, 'id' | 'userId'>>,
  ): Promise<boolean> {
    const rule = await this.getRule(userId, ruleId);
    if (!rule) return false;
    // Read, merge and write back: `withinSeconds` can be changed to null, which
    // COALESCE could not tell apart from "unchanged".
    const next = { ...rule, ...changes };
    await this.conn`
      UPDATE route_rules
      SET name = ${next.name},
          steps = ${JSON.stringify(next.steps)},
          max_stops = ${next.maxStops},
          within_seconds = ${next.withinSeconds},
          is_enabled = ${next.isEnabled},
          updated_at = NOW()
      WHERE id = ${ruleId} AND user_id = ${userId}
    `;
    return true;
  }

  async removeRule(userId: string, ruleId: string): Promise<boolean> {
    // ON DELETE CASCADE removes the firings too.
    const rows = await this.conn`
      DELETE FROM route_rules WHERE id = ${ruleId} AND user_id = ${userId} RETURNING id
    `;
    return rows.length > 0;
  }

  async recordFiring(firing: RouteRuleFiring): Promise<boolean> {
    const rows = await this.conn`
      INSERT INTO route_rule_firings (rule_id, user_id, arrived_at, fired_at)
      VALUES (${firing.ruleId}, ${firing.userId}, ${firing.arrivedAt}, ${firing.firedAt})
      ON CONFLICT (rule_id, arrived_at) DO NOTHING
      RETURNING rule_id
    `;
    return rows.length > 0;
  }

  async listLatestFirings(userId: string): Promise<RouteRuleFiring[]> {
    const rows = (await this.conn`
      SELECT DISTINCT ON (rule_id) rule_id, user_id, arrived_at, fired_at
      FROM route_rule_firings
      WHERE user_id = ${userId}
      ORDER BY rule_id, arrived_at DESC
    `) as RouteRuleFiringRow[];
    return rows.map(toRouteRuleFiring);
  }
}
