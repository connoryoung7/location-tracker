import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { runMigrations } from '@/infrastructure/persistence/migrate.ts';
import { SqliteRouteRuleRepository } from '@/repository/route-rule-repository/sqlite.repository.ts';
import { buildRouteRule } from '@/test/factories.ts';

let db: Database;
let rules: SqliteRouteRuleRepository;

beforeEach(() => {
  db = new Database(':memory:');
  runMigrations(db);
  rules = new SqliteRouteRuleRepository(db);
});

afterEach(() => {
  db.close();
});

describe('SqliteRouteRuleRepository', () => {
  test("lists only the user's own rules, by name regardless of case, as they were saved", async () => {
    const commute = buildRouteRule({
      id: 'r1',
      name: 'commute',
      steps: ['home', 'gym', 'work'],
      maxStops: 2,
      withinSeconds: 7_200,
    });
    await rules.addRule(commute);
    await rules.addRule(buildRouteRule({ id: 'r2', name: 'Back home', isEnabled: false }));
    await rules.addRule(buildRouteRule({ id: 'r3', userId: 'CD', name: 'Other' }));

    const listed = await rules.listRules('AB');

    expect(listed.map((rule) => rule.id)).toEqual(['r2', 'r1']);
    expect(listed[1]).toEqual(commute);
    expect(listed[0]!.isEnabled).toBe(false);
    expect(await rules.getRule('CD', 'r1')).toBeUndefined();
  });

  test('updates only what is given, including clearing the time limit', async () => {
    await rules.addRule(buildRouteRule({ id: 'r1', withinSeconds: 3_600 }));

    expect(await rules.updateRule('AB', 'r1', { isEnabled: false, withinSeconds: null })).toBe(
      true,
    );
    expect(await rules.getRule('AB', 'r1')).toMatchObject({
      name: 'Commute',
      steps: ['home', 'work'],
      isEnabled: false,
      withinSeconds: null,
    });
    expect(await rules.updateRule('CD', 'r1', { name: 'Taken' })).toBe(false);
  });

  test('records a firing once per rule and arrival, and lists the latest of each', async () => {
    await rules.addRule(buildRouteRule({ id: 'r1' }));
    await rules.addRule(buildRouteRule({ id: 'r2' }));
    const firing = { ruleId: 'r1', userId: 'AB', arrivedAt: 100, firedAt: 105 };

    expect(await rules.recordFiring(firing)).toBe(true);
    expect(await rules.recordFiring({ ...firing, firedAt: 200 })).toBe(false);
    expect(await rules.recordFiring({ ...firing, arrivedAt: 300, firedAt: 301 })).toBe(true);
    expect(await rules.recordFiring({ ...firing, ruleId: 'r2' })).toBe(true);

    const latest = await rules.listLatestFirings('AB');
    expect(latest.sort((a, b) => a.ruleId.localeCompare(b.ruleId))).toEqual([
      { ruleId: 'r1', userId: 'AB', arrivedAt: 300, firedAt: 301 },
      { ruleId: 'r2', userId: 'AB', arrivedAt: 100, firedAt: 105 },
    ]);
    expect(await rules.listLatestFirings('CD')).toEqual([]);
  });

  test('removing a rule removes its firings, and only for its own user', async () => {
    await rules.addRule(buildRouteRule({ id: 'r1' }));
    await rules.recordFiring({ ruleId: 'r1', userId: 'AB', arrivedAt: 100, firedAt: 100 });

    expect(await rules.removeRule('CD', 'r1')).toBe(false);
    expect(await rules.removeRule('AB', 'r1')).toBe(true);
    expect(await rules.listRules('AB')).toEqual([]);
    expect(await rules.listLatestFirings('AB')).toEqual([]);
    expect(await rules.removeRule('AB', 'r1')).toBe(false);
  });
});
