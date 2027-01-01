import { describe, expect, test } from 'bun:test';
import { findCompletedRouteRules, matchRouteRule } from '@/application/match-route-rules.ts';
import type { AreaMove } from '@/domain/types.ts';
import { buildRouteRule } from '@/test/factories.ts';

const HOUR = 3_600;

/**
 * Moves through `areaIds` in order, one an hour, each taking 10 minutes:
 * `walk('a', 'b', 'c')` is a → b, then b → c.
 */
function walk(...areaIds: string[]): AreaMove[] {
  return areaIds.slice(1).map((toAreaId, index) => ({
    fromAreaId: areaIds[index]!,
    toAreaId,
    leftAt: index * HOUR,
    arrivedAt: index * HOUR + 600,
  }));
}

describe('matchRouteRule', () => {
  test('a two-step rule fires on the move between them', () => {
    const rule = buildRouteRule({ steps: ['home', 'work'] });

    expect(matchRouteRule(rule, walk('home', 'work'))).toEqual({
      rule,
      startedAt: 0,
      arrivedAt: 600,
      stopCount: 0,
    });
  });

  test('only fires on arriving at the last step', () => {
    const rule = buildRouteRule({ steps: ['home', 'work'] });

    expect(matchRouteRule(rule, walk('work', 'home'))).toBeUndefined();
    expect(matchRouteRule(rule, walk('home', 'work', 'gym'))).toBeUndefined();
    expect(matchRouteRule(rule, [])).toBeUndefined();
  });

  test('a longer path needs every step, in order', () => {
    const rule = buildRouteRule({ steps: ['home', 'gym', 'work'] });

    expect(matchRouteRule(rule, walk('home', 'gym', 'work'))).toBeDefined();
    expect(matchRouteRule(rule, walk('gym', 'home', 'work'))).toBeUndefined();
    expect(matchRouteRule(rule, walk('home', 'work'))).toBeUndefined();
  });

  test('with no stops allowed, any other area in between breaks the path', () => {
    const rule = buildRouteRule({ steps: ['home', 'gym', 'work'] });

    expect(matchRouteRule(rule, walk('home', 'cafe', 'gym', 'work'))).toBeUndefined();
    expect(matchRouteRule(rule, walk('home', 'gym', 'cafe', 'work'))).toBeUndefined();
  });

  test('allows up to maxStops other areas between steps, and not one more', () => {
    const rule = buildRouteRule({ steps: ['pickleball', 'home'], maxStops: 2 });

    expect(matchRouteRule(rule, walk('pickleball', 'cafe', 'grocery', 'home'))).toMatchObject({
      stopCount: 2,
    });
    expect(
      matchRouteRule(rule, walk('pickleball', 'cafe', 'grocery', 'gas', 'home')),
    ).toBeUndefined();
  });

  test('the stop limit applies to each gap on its own', () => {
    const rule = buildRouteRule({ steps: ['home', 'gym', 'work'], maxStops: 1 });

    expect(matchRouteRule(rule, walk('home', 'cafe', 'gym', 'bank', 'work'))).toMatchObject({
      stopCount: 2,
    });
    expect(matchRouteRule(rule, walk('home', 'gym', 'cafe', 'bank', 'work'))).toBeUndefined();
  });

  test('a step visited again on the way can be a stop', () => {
    // home, 1 stop, gym, 2 stops (bank, gym again), work: only the first gym
    // visit leaves both gaps within the limit.
    const rule = buildRouteRule({ steps: ['home', 'gym', 'work'], maxStops: 2 });

    expect(matchRouteRule(rule, walk('home', 'cafe', 'gym', 'bank', 'gym', 'work'))).toBeDefined();
  });

  test('going back to the first step restarts the route from there', () => {
    const rule = buildRouteRule({ steps: ['pickleball', 'home'], maxStops: 2 });

    expect(matchRouteRule(rule, walk('pickleball', 'cafe', 'pickleball', 'home'))).toEqual({
      rule,
      startedAt: 2 * HOUR,
      arrivedAt: 2 * HOUR + 600,
      stopCount: 0,
    });
  });

  test('time spent outside every area is not a stop', () => {
    // Left home at 8:00 and arrived at work at 11:00, with no area in between.
    const rule = buildRouteRule({ steps: ['home', 'work'] });
    const moves = [
      { fromAreaId: 'home', toAreaId: 'work', leftAt: 8 * HOUR, arrivedAt: 11 * HOUR },
    ];

    expect(matchRouteRule(rule, moves)).toMatchObject({ stopCount: 0 });
  });

  test('withinSeconds limits the time from leaving the first step to the last arrival', () => {
    const moves = walk('home', 'gym', 'work');

    expect(
      matchRouteRule(
        buildRouteRule({ steps: ['home', 'gym', 'work'], withinSeconds: HOUR + 600 }),
        moves,
      ),
    ).toBeDefined();
    expect(
      matchRouteRule(
        buildRouteRule({ steps: ['home', 'gym', 'work'], withinSeconds: HOUR }),
        moves,
      ),
    ).toBeUndefined();
  });

  test('a later start can still be inside the time limit when an earlier one is not', () => {
    const rule = buildRouteRule({ steps: ['home', 'work'], maxStops: 3, withinSeconds: HOUR });

    // home → cafe → home → work: the second home visit is under an hour from work.
    expect(matchRouteRule(rule, walk('home', 'cafe', 'home', 'work'))).toMatchObject({
      startedAt: 2 * HOUR,
    });
  });

  test('a move that does not follow on from the last one is not joined to it', () => {
    // History broke: home → gym, then a move out of work, which the user was
    // never seen arriving at. gym and work are separate visits.
    const rule = buildRouteRule({ steps: ['home', 'work'], maxStops: 1 });
    const moves: AreaMove[] = [
      { fromAreaId: 'home', toAreaId: 'gym', leftAt: 0, arrivedAt: 600 },
      { fromAreaId: 'work', toAreaId: 'bank', leftAt: HOUR, arrivedAt: HOUR + 600 },
      { fromAreaId: 'bank', toAreaId: 'work', leftAt: 2 * HOUR, arrivedAt: 2 * HOUR + 600 },
    ];

    // home, gym, work, bank, work: the nearest home is 3 visits back.
    expect(matchRouteRule(rule, moves)).toBeUndefined();
    expect(matchRouteRule({ ...rule, maxStops: 3 }, moves)).toMatchObject({ stopCount: 3 });
  });

  describe('with stays in several areas', () => {
    /** Home inside the Neighbourhood to Work, then back into both. */
    const moves: AreaMove[] = [
      {
        fromAreaId: 'home',
        toAreaId: 'work',
        fromAreaIds: ['home', 'neighbourhood'],
        toAreaIds: ['work'],
        leftAt: 0,
        arrivedAt: 600,
      },
      {
        fromAreaId: 'work',
        toAreaId: 'home',
        fromAreaIds: ['work'],
        toAreaIds: ['home', 'neighbourhood'],
        leftAt: HOUR,
        arrivedAt: HOUR + 600,
      },
    ];

    test('a step is at a stay when it is any of the stay’s areas', () => {
      expect(
        matchRouteRule(buildRouteRule({ steps: ['neighbourhood', 'work'] }), moves.slice(0, 1)),
      ).toMatchObject({ startedAt: 0, stopCount: 0 });
      expect(
        matchRouteRule(buildRouteRule({ steps: ['home', 'work'] }), moves.slice(0, 1)),
      ).toMatchObject({ startedAt: 0, stopCount: 0 });
      expect(
        matchRouteRule(buildRouteRule({ steps: ['work', 'neighbourhood'] }), moves),
      ).toMatchObject({ startedAt: HOUR, arrivedAt: HOUR + 600 });
    });

    test('two areas of one stay are one visit, not a route between them', () => {
      const rule = buildRouteRule({ steps: ['neighbourhood', 'home'] });

      expect(matchRouteRule(rule, moves)).toBeUndefined();
    });
  });

  describe('round trips', () => {
    const walkAroundTheBlock = (leftAt: number): AreaMove => ({
      fromAreaId: 'home',
      toAreaId: 'home',
      leftAt,
      arrivedAt: leftAt + 1_200,
    });

    test('never complete a rule, even one ending where they come back to', () => {
      const rule = buildRouteRule({ steps: ['work', 'home'], maxStops: 2 });
      const moves = [...walk('work', 'home'), walkAroundTheBlock(2 * HOUR)];

      expect(matchRouteRule(rule, moves.slice(0, 1))).toBeDefined();
      expect(matchRouteRule(rule, moves)).toBeUndefined();
    });

    test('are not stops: the stay they leave from and come back to is one visit', () => {
      const rule = buildRouteRule({ steps: ['work', 'gym'], maxStops: 1 });
      const [toHome, toGym] = walk('work', 'home', 'gym');
      const moves = [toHome!, walkAroundTheBlock(700), walkAroundTheBlock(2_000), toGym!];

      expect(matchRouteRule(rule, moves)).toMatchObject({ startedAt: 0, stopCount: 1 });
    });
  });
});

describe('findCompletedRouteRules', () => {
  const areaIds = new Set(['home', 'gym', 'work']);

  test('overlapping rules can fire on the same move', () => {
    const direct = buildRouteRule({ id: 'direct', steps: ['gym', 'work'] });
    const viaGym = buildRouteRule({ id: 'via-gym', steps: ['home', 'gym', 'work'] });
    const homeToWork = buildRouteRule({ id: 'home-work', steps: ['home', 'work'] });

    const matches = findCompletedRouteRules(
      [direct, viaGym, homeToWork],
      walk('home', 'gym', 'work'),
      areaIds,
    );

    expect(matches.map((match) => match.rule.id)).toEqual(['direct', 'via-gym']);
  });

  test('skips disabled rules and rules with a deleted area', () => {
    const disabled = buildRouteRule({ id: 'disabled', isEnabled: false });
    const broken = buildRouteRule({ id: 'broken', steps: ['deleted', 'work'] });

    expect(findCompletedRouteRules([disabled, broken], walk('deleted', 'work'), areaIds)).toEqual(
      [],
    );
  });
});
