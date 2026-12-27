import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import type { RepositoryBackend, RepositoryBackendOpener } from '@/test/repository-backends.ts';
import { buildRouteRule } from '@/test/factories.ts';

/** What every `RouteRuleRepository` must do, whichever store it writes to. */
export function describeRouteRuleRepositoryContract(
  name: string,
  open: RepositoryBackendOpener,
): void {
  describe(`${name} RouteRuleRepository contract`, () => {
    let backend: RepositoryBackend;

    beforeAll(async () => {
      backend = await open();
    });
    beforeEach(async () => {
      await backend.reset();
    });
    afterAll(async () => {
      await backend.close();
    });

    test("lists only the user's own rules, by name regardless of case, as they were saved", async () => {
      const commute = buildRouteRule({
        id: 'r1',
        name: 'commute',
        steps: ['home', 'gym', 'work'],
        maxStops: 2,
        withinSeconds: 7_200,
      });
      await backend.routeRules.addRule(commute);
      await backend.routeRules.addRule(
        buildRouteRule({ id: 'r2', name: 'Back home', isEnabled: false }),
      );
      await backend.routeRules.addRule(buildRouteRule({ id: 'r3', userId: 'CD', name: 'Other' }));

      const listed = await backend.routeRules.listRules('AB');

      expect(listed.map((rule) => rule.id)).toEqual(['r2', 'r1']);
      expect(listed[1]).toEqual(commute);
      expect(listed[0]!.isEnabled).toBe(false);
      expect(await backend.routeRules.getRule('CD', 'r1')).toBeUndefined();
    });

    test('updates only what is given, including clearing the time limit', async () => {
      await backend.routeRules.addRule(buildRouteRule({ id: 'r1', withinSeconds: 3_600 }));

      expect(
        await backend.routeRules.updateRule('AB', 'r1', { isEnabled: false, withinSeconds: null }),
      ).toBe(true);
      expect(await backend.routeRules.getRule('AB', 'r1')).toMatchObject({
        name: 'Commute',
        steps: ['home', 'work'],
        isEnabled: false,
        withinSeconds: null,
      });
      expect(await backend.routeRules.updateRule('CD', 'r1', { name: 'Taken' })).toBe(false);
    });

    test('records a firing once per rule and arrival, and lists the latest of each', async () => {
      await backend.routeRules.addRule(buildRouteRule({ id: 'r1' }));
      await backend.routeRules.addRule(buildRouteRule({ id: 'r2' }));
      const firing = { ruleId: 'r1', userId: 'AB', arrivedAt: 100, firedAt: 105 };

      expect(await backend.routeRules.recordFiring(firing)).toBe(true);
      expect(await backend.routeRules.recordFiring({ ...firing, firedAt: 200 })).toBe(false);
      expect(
        await backend.routeRules.recordFiring({ ...firing, arrivedAt: 300, firedAt: 301 }),
      ).toBe(true);
      expect(await backend.routeRules.recordFiring({ ...firing, ruleId: 'r2' })).toBe(true);

      const latest = await backend.routeRules.listLatestFirings('AB');
      expect(latest.sort((a, b) => a.ruleId.localeCompare(b.ruleId))).toEqual([
        { ruleId: 'r1', userId: 'AB', arrivedAt: 300, firedAt: 301 },
        { ruleId: 'r2', userId: 'AB', arrivedAt: 100, firedAt: 105 },
      ]);
      expect(await backend.routeRules.listLatestFirings('CD')).toEqual([]);
    });

    test('removing a rule removes its firings, and only for its own user', async () => {
      await backend.routeRules.addRule(buildRouteRule({ id: 'r1' }));
      await backend.routeRules.recordFiring({
        ruleId: 'r1',
        userId: 'AB',
        arrivedAt: 100,
        firedAt: 100,
      });

      expect(await backend.routeRules.removeRule('CD', 'r1')).toBe(false);
      expect(await backend.routeRules.removeRule('AB', 'r1')).toBe(true);
      expect(await backend.routeRules.listRules('AB')).toEqual([]);
      expect(await backend.routeRules.listLatestFirings('AB')).toEqual([]);
      expect(await backend.routeRules.removeRule('AB', 'r1')).toBe(false);
    });
  });
}
