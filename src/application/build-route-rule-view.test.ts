import { describe, expect, test } from 'bun:test';
import { buildRouteRuleView } from '@/application/build-route-rule-view.ts';
import { buildArea, buildRouteRule } from '@/test/factories.ts';

const AREAS = [
  buildArea({ id: 'work', name: 'Work' }),
  buildArea({ id: 'home', name: 'home' }),
  buildArea({ id: 'gym', name: 'Gym' }),
];

describe('buildRouteRuleView', () => {
  test('names the path, the stop limit, the time limit and the last firing', () => {
    const rule = buildRouteRule({
      steps: ['home', 'gym', 'work'],
      maxStops: 2,
      withinSeconds: 7_500,
    });
    // 2023-11-14T22:13:20Z: 5:13 PM in New York.
    const firing = { ruleId: rule.id, userId: 'AB', arrivedAt: 1_700_000_000, firedAt: 1 };

    const view = buildRouteRuleView('AB', [rule], [firing], AREAS, {
      timeZone: 'America/New_York',
    });

    expect(view.rows[0]).toEqual({
      ruleId: 'rule-1',
      userId: 'AB',
      name: 'Commute',
      pathLabel: 'home → Gym → Work',
      isBroken: false,
      stopsLabel: 'Up to 2 stops between steps',
      withinLabel: 'Within 2 h 5 min',
      lastFiredLabel: 'Last fired Tue, Nov 14, 5:13 PM',
      isEnabled: true,
      maxStops: 2,
      withinMinutes: 125,
    });
  });

  test('a rule with no limits that has never fired', () => {
    const view = buildRouteRuleView('AB', [buildRouteRule()], [], AREAS);

    expect(view.rows[0]).toMatchObject({
      stopsLabel: 'Back to back',
      withinLabel: null,
      lastFiredLabel: "Hasn't fired yet",
      withinMinutes: null,
    });
    expect(
      buildRouteRuleView('AB', [buildRouteRule({ maxStops: 1 })], [], AREAS).rows[0]!.stopsLabel,
    ).toBe('Up to 1 stop between steps');
  });

  test('a rule through a deleted area is broken', () => {
    const view = buildRouteRuleView('AB', [buildRouteRule({ steps: ['home', 'gone'] })], [], AREAS);

    expect(view.rows[0]).toMatchObject({ pathLabel: 'home → a deleted area', isBroken: true });
  });

  test('offers the areas as steps by name, ignoring case', () => {
    const view = buildRouteRuleView('AB', [], [], AREAS);

    expect(view.areaOptions.map((area) => area.name)).toEqual(['Gym', 'home', 'Work']);
    expect(view).toMatchObject({ maxSteps: 10, maxStops: 10, timeZone: 'UTC' });
  });
});
