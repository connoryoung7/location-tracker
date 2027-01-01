import { afterAll, describe, expect, test } from 'bun:test';
import { RedisClient } from 'bun';
import { OwnTracksPayloadSchema } from '@/domain/schemas.ts';
import { SCENARIOS } from '@/test/scenarios/catalog/index.ts';
import { referenceDay } from '@/test/scenarios/catalog/reference-day.ts';
import { diffLines, diffOutcome } from '@/test/scenarios/scenario-diff.ts';
import { runScenario, type ScenarioGeofence } from '@/test/scenarios/scenario-runner.ts';
import {
  buildScenarioDeliveries,
  formatScenarioTime,
  scenarioInstant,
  type Scenario,
  type ScenarioDevice,
} from '@/test/scenarios/scenario.ts';
import { redisTestUrl } from '@/test/services.ts';

/**
 * Every scenario must come out as it expects. One marked with a known issue
 * is expected to differ until that issue is fixed: then `test.failing`
 * fails, as a reminder to drop the marker.
 */
function describeScenarios(geofence: () => ScenarioGeofence) {
  for (const scenario of SCENARIOS) {
    const check = scenario.knownIssue ? test.failing : test;
    const label = scenario.knownIssue
      ? `${scenario.name} (known issue #${scenario.knownIssue.issue}: ${scenario.knownIssue.summary})`
      : scenario.name;
    check(label, async () => {
      const result = await runScenario(scenario, { geofence: geofence() });
      expect(result.errors).toEqual([]);
      expect(result.diff).toEqual([]);
    });
  }
}

describe('scenarios with the replay geofence', () => {
  describeScenarios(() => ({ kind: 'replay' }));
});

describe.skipIf(!redisTestUrl)('scenarios with the Redis geofence', () => {
  const redis = new RedisClient(redisTestUrl!);
  afterAll(() => redis.close());

  describeScenarios(() => ({ kind: 'redis', redis }));

  test('leaves no keys behind', async () => {
    await runScenario(referenceDay, { geofence: { kind: 'redis', redis }, tidPrefix: 'sim-keys-' });
    expect(await redis.keys('*sim-keys-*')).toEqual([]);
  });
});

describe('the reference day', () => {
  const deliveries = buildScenarioDeliveries(referenceDay);
  const at = (time: string) => scenarioInstant(referenceDay.date, time, referenceDay.timeZone);

  test('observes a fix a minute from 07:00 to 10:45, and one repeat', () => {
    const observed = new Set(deliveries.map(({ payload }) => payload.tst));
    expect(observed.size).toBe(226);
    expect(Math.min(...observed)).toBe(at('07:00'));
    expect(Math.max(...observed)).toBe(at('10:45'));
    expect(deliveries).toHaveLength(227);
  });

  test('delivers valid OwnTracks payloads, none before it is observed', () => {
    for (const { deliveredAt, payload } of deliveries) {
      expect(OwnTracksPayloadSchema.safeParse(payload).success).toBe(true);
      expect(deliveredAt).toBeGreaterThanOrEqual(payload.tst);
    }
    const order = deliveries.map(({ deliveredAt }) => deliveredAt);
    expect(order).toEqual(order.toSorted((a, b) => a - b));
  });

  test('gives byte-identical payloads for a seed, and others for another', () => {
    expect(JSON.stringify(buildScenarioDeliveries(referenceDay))).toBe(JSON.stringify(deliveries));
    // Pinned: a changed generator changes every scenario's fixes, so it should be deliberate.
    expect(deliveries[0]).toEqual({
      deliveredAt: 1781100000,
      payload: {
        _type: 'location',
        tid: 'R1',
        tst: 1781100000,
        lat: 37.7694796,
        lon: -122.4862352,
        acc: 10,
      },
    });
    const reseeded = buildScenarioDeliveries(referenceDay, { seed: 2 });
    expect(reseeded[0]!.payload).not.toEqual(deliveries[0]!.payload);
    expect(reseeded.map(({ payload }) => payload.tst)).toEqual(
      deliveries.map(({ payload }) => payload.tst),
    );
  });

  test('reports a changed expectation as a readable diff', async () => {
    const events = referenceDay.expected.areaEvents;
    const wrong = {
      ...referenceDay,
      expected: { ...referenceDay.expected, areaEvents: events.with(1, 'R1 exited Home 08:05') },
    };
    const result = await runScenario(wrong, { geofence: { kind: 'replay' } });
    expect(result.isMatch).toBe(false);
    const kept = (line: string) => ({ op: ' ' as const, line });
    expect(result.diff).toEqual([
      {
        section: 'areaEvents',
        lines: [
          kept(events[0]!),
          { op: '+', line: events[1]! },
          { op: '-', line: 'R1 exited Home 08:05' },
          ...events.slice(2).map(kept),
        ],
      },
    ]);
  });

  test('moves to another date and prefixes tracker IDs', () => {
    const moved = buildScenarioDeliveries(referenceDay, { date: '2026-06-11', tidPrefix: 'x-' });
    expect(moved[0]!.payload.tst).toBe(at('07:00') + 86_400);
    expect(moved[0]!.payload.tid).toBe('x-R1');
  });
});

describe('building deliveries', () => {
  const scenario = (device: Omit<ScenarioDevice, 'tid' | 'areas'>): Scenario => ({
    name: 'unit',
    summary: '',
    timeZone: 'UTC',
    date: '2026-06-10',
    seed: 1,
    places: [{ name: 'A', at: { x: 0, y: 0 }, radius: 50 }],
    devices: [{ tid: 'U1', areas: [], ...device }],
    expected: { areaEvents: [] },
  });
  const clock = (tst: number) => formatScenarioTime(tst, '2026-06-10', 'UTC');
  const summarize = (s: Scenario) =>
    buildScenarioDeliveries(s).map(
      ({ deliveredAt, payload }) => `${clock(payload.tst)}@${clock(deliveredAt)}`,
    );
  const stay = { kind: 'stay', place: 'A', from: '09:00', to: '09:05' } as const;

  test('an outage clears its window and a fix overrides the stay under it', () => {
    const built = scenario({
      timeline: [
        stay,
        { kind: 'outage', from: '09:01', to: '09:03' },
        { kind: 'fix', time: '09:04', place: { x: 500, y: 0 }, acc: 300 },
      ],
    });
    expect(summarize(built)).toEqual(['09:00@09:00', '09:03@09:03', '09:04@09:04']);
    expect(buildScenarioDeliveries(built).at(-1)!.payload.acc).toBe(300);
  });

  test('drops, delays (newest first) and duplicates', () => {
    const built = scenario({
      timeline: [stay],
      delivery: [
        { kind: 'duplicate', observedAt: '09:00', after: 30 },
        {
          kind: 'delay',
          from: '09:01',
          to: '09:04',
          deliveredAt: '09:04:30',
          order: 'newest-first',
        },
        { kind: 'drop', from: '09:02', to: '09:03' },
      ],
    });
    expect(summarize(built)).toEqual([
      '09:00@09:00',
      '09:00@09:00:30',
      '09:04@09:04',
      '09:03@09:04:30',
      '09:01@09:04:30',
    ]);
  });

  test('a travel leg starts and ends just outside the places it joins', () => {
    const built = buildScenarioDeliveries({
      ...scenario({
        timeline: [
          {
            kind: 'travel',
            route: ['A', 'B'],
            from: '09:00',
            to: '09:10',
            jitter: 0,
          },
        ],
      }),
      places: [
        { name: 'A', at: { x: 0, y: 0 }, radius: 50 },
        { name: 'B', at: { x: 1000, y: 0 }, radius: 100 },
      ],
    });
    // 70 m east of A (radius 50 plus a 20 m margin), heading for 120 m short of B.
    const metersEast = (lon: number) =>
      (((lon - -122.4862) * Math.PI) / 180) * 6372797.560856 * Math.cos((37.7694 * Math.PI) / 180);
    expect(metersEast(built[0]!.payload.lon)).toBeCloseTo(70, 0);
    expect(metersEast(built.at(-1)!.payload.lon)).toBeCloseTo(70 + (810 * 9) / 10, 0);
  });

  test('names a missing fix to duplicate', () => {
    const built = scenario({
      timeline: [stay],
      delivery: [{ kind: 'duplicate', observedAt: '10:00' }],
    });
    expect(() => buildScenarioDeliveries(built)).toThrow('no fix at 10:00 to duplicate');
  });
});

describe('scenario clock', () => {
  test('converts wall-clock times in the zone, across daylight-saving changes', () => {
    const iso = (date: string, time: string) =>
      new Date(scenarioInstant(date, time, 'America/Los_Angeles') * 1000).toISOString();
    expect(iso('2026-06-10', '07:00')).toBe('2026-06-10T14:00:00.000Z');
    expect(iso('2026-03-08', '01:30')).toBe('2026-03-08T09:30:00.000Z');
    expect(iso('2026-03-08', '03:30')).toBe('2026-03-08T10:30:00.000Z');
    expect(iso('2026-11-01', '12:00')).toBe('2026-11-01T20:00:00.000Z');
  });

  test('renders seconds only when there are some, and the date only when it differs', () => {
    const tst = scenarioInstant('2026-06-10', '07:00', 'Asia/Kolkata');
    expect(formatScenarioTime(tst, '2026-06-10', 'Asia/Kolkata')).toBe('07:00');
    expect(formatScenarioTime(tst + 30, '2026-06-10', 'Asia/Kolkata')).toBe('07:00:30');
    expect(formatScenarioTime(tst + 86_400, '2026-06-10', 'Asia/Kolkata')).toBe('2026-06-11 07:00');
  });
});

describe('diffing outcomes', () => {
  test('a changed line shows as one removal and one addition among kept lines', () => {
    expect(diffLines(['a', 'b', 'c'], ['a', 'x', 'c'])).toEqual([
      { op: ' ', line: 'a' },
      { op: '+', line: 'x' },
      { op: '-', line: 'b' },
      { op: ' ', line: 'c' },
    ]);
    expect(diffLines([], ['a'])).toEqual([{ op: '+', line: 'a' }]);
    expect(diffLines(['a'], [])).toEqual([{ op: '-', line: 'a' }]);
  });

  test('checks only the sections the expectation names', () => {
    const actual = {
      areaEvents: ['e'],
      moves: ['m'],
      trips: [],
      storedFixes: { R1: 3 },
      visits: [],
      totals: [],
    };
    expect(diffOutcome({ areaEvents: ['e'] }, actual)).toEqual([]);
    expect(diffOutcome({ areaEvents: ['e'], storedFixes: { R1: 2 } }, actual)).toEqual([
      {
        section: 'storedFixes',
        lines: [
          { op: '+', line: 'R1 3' },
          { op: '-', line: 'R1 2' },
        ],
      },
    ]);
  });
});
