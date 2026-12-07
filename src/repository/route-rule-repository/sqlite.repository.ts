import type { Database } from 'bun:sqlite';
import type { RouteRuleRepository } from '@/domain/ports.ts';
import type { RouteRule, RouteRuleFiring } from '@/domain/types.ts';
import {
  RULE_COLUMNS,
  toRouteRule,
  toRouteRuleFiring,
  type RouteRuleFiringRow,
  type RouteRuleRow,
} from '@/repository/route-rule-repository/route-rule-row.ts';

/** Route rules when running without Postgres. */
export class SqliteRouteRuleRepository implements RouteRuleRepository {
  private db: Database;

  constructor(db: Database) {
    this.db = db;
  }

  async listRules(userId: string): Promise<RouteRule[]> {
    const rows = this.db
      .query(`SELECT ${RULE_COLUMNS} FROM route_rules WHERE user_id = ? ORDER BY lower(name), id`)
      .all(userId) as RouteRuleRow[];
    return rows.map(toRouteRule);
  }

  async getRule(userId: string, ruleId: string): Promise<RouteRule | undefined> {
    const row = this.db
      .query(`SELECT ${RULE_COLUMNS} FROM route_rules WHERE id = ? AND user_id = ?`)
      .get(ruleId, userId) as RouteRuleRow | null;
    return row ? toRouteRule(row) : undefined;
  }

  async addRule(rule: RouteRule): Promise<void> {
    this.db.run(
      `INSERT INTO route_rules (id, user_id, name, steps, max_stops, within_seconds, is_enabled)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        rule.id,
        rule.userId,
        rule.name,
        JSON.stringify(rule.steps),
        rule.maxStops,
        rule.withinSeconds,
        rule.isEnabled ? 1 : 0,
      ],
    );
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
    this.db.run(
      `UPDATE route_rules
       SET name = ?, steps = ?, max_stops = ?, within_seconds = ?, is_enabled = ?,
           updated_at = datetime('now')
       WHERE id = ? AND user_id = ?`,
      [
        next.name,
        JSON.stringify(next.steps),
        next.maxStops,
        next.withinSeconds,
        next.isEnabled ? 1 : 0,
        ruleId,
        userId,
      ],
    );
    return true;
  }

  async removeRule(userId: string, ruleId: string): Promise<boolean> {
    // This connection doesn't enforce foreign keys, so the firings are deleted
    // here rather than by ON DELETE CASCADE.
    return this.db.transaction(() => {
      const { changes } = this.db.run(`DELETE FROM route_rules WHERE id = ? AND user_id = ?`, [
        ruleId,
        userId,
      ]);
      if (changes > 0) {
        this.db.run(`DELETE FROM route_rule_firings WHERE rule_id = ? AND user_id = ?`, [
          ruleId,
          userId,
        ]);
      }
      return changes > 0;
    })();
  }

  async recordFiring(firing: RouteRuleFiring): Promise<boolean> {
    const { changes } = this.db.run(
      `INSERT INTO route_rule_firings (rule_id, user_id, arrived_at, fired_at)
       VALUES (?, ?, ?, ?) ON CONFLICT (rule_id, arrived_at) DO NOTHING`,
      [firing.ruleId, firing.userId, firing.arrivedAt, firing.firedAt],
    );
    return changes > 0;
  }

  async listLatestFirings(userId: string): Promise<RouteRuleFiring[]> {
    const rows = this.db
      .query(
        `SELECT rule_id, user_id, arrived_at, fired_at FROM route_rule_firings AS firing
         WHERE user_id = ? AND arrived_at = (
           SELECT MAX(arrived_at) FROM route_rule_firings WHERE rule_id = firing.rule_id
         )`,
      )
      .all(userId) as RouteRuleFiringRow[];
    return rows.map(toRouteRuleFiring);
  }
}
