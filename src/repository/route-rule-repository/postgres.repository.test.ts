import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { SQL } from 'bun';
import { PostgresLocationRepository } from '@/repository/location-repository/postgres.repository.ts';
import { PostgresRouteRuleRepository } from '@/repository/route-rule-repository/postgres.repository.ts';
import { buildRouteRule } from '@/test/factories.ts';

// Use a dedicated throwaway database: this suite clears the route rule tables.
const url = process.env.TEST_POSTGRES_URL;
describe.skipIf(!url)('PostgresRouteRuleRepository', () => {
  let sql: SQL;
  let rules: PostgresRouteRuleRepository;

  beforeAll(async () => {
    sql = new SQL(url!);
    // Creates route_rules and route_rule_firings along with everything else.
    await new PostgresLocationRepository(sql).migrate();
    // Running it twice must be harmless on an existing database.
    await new PostgresLocationRepository(sql).migrate();
    rules = new PostgresRouteRuleRepository(sql);
  });
  beforeEach(async () => {
    await sql`TRUNCATE route_rules, route_rule_firings`;
  });
  afterAll(async () => {
    await sql.close();
  });

  test("lists only the user's own rules, as they were saved", async () => {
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
    expect(await rules.getRule('CD', 'r1')).toBeUndefined();
  });

  test('updates only what is given, including clearing the time limit', async () => {
    await rules.addRule(buildRouteRule({ id: 'r1', withinSeconds: 3_600 }));

    expect(await rules.updateRule('AB', 'r1', { isEnabled: false, withinSeconds: null })).toBe(
      true,
    );
    expect(await rules.getRule('AB', 'r1')).toMatchObject({
      isEnabled: false,
      withinSeconds: null,
    });
    expect(await rules.updateRule('CD', 'r1', { name: 'Taken' })).toBe(false);
  });

  test('records a firing once per rule and arrival; removing the rule removes them', async () => {
    await rules.addRule(buildRouteRule({ id: 'r1' }));
    const firing = { ruleId: 'r1', userId: 'AB', arrivedAt: 100, firedAt: 105 };

    expect(await rules.recordFiring(firing)).toBe(true);
    expect(await rules.recordFiring({ ...firing, firedAt: 200 })).toBe(false);
    expect(await rules.recordFiring({ ...firing, arrivedAt: 300, firedAt: 301 })).toBe(true);
    expect(await rules.listLatestFirings('AB')).toEqual([
      { ruleId: 'r1', userId: 'AB', arrivedAt: 300, firedAt: 301 },
    ]);

    expect(await rules.removeRule('AB', 'r1')).toBe(true);
    expect(await rules.listLatestFirings('AB')).toEqual([]);
  });
});
