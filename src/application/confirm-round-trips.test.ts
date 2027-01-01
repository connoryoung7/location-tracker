import { describe, expect, test } from 'bun:test';
import {
  confirmRoundTrips,
  isRoundTrip,
  ROUND_TRIP_MIN_METERS_BEYOND_EDGE,
  ROUND_TRIP_MIN_SECONDS,
  type UserFixes,
} from '@/application/confirm-round-trips.ts';
import type { Area, AreaMove } from '@/domain/types.ts';
import { buildArea } from '@/test/factories.ts';

const HOME = buildArea({ id: 'home', radius: 100 });
/** Around Home, sharing its centre. */
const NEIGHBOURHOOD = buildArea({ id: 'neighbourhood', name: 'Neighbourhood', radius: 1_000 });

/** Meters per degree of latitude, on the sphere `distanceMeters` uses. */
const METERS_PER_DEGREE = (6372797.560856 * Math.PI) / 180;

/** A fix `meters` due north of `area`'s centre. */
function north(area: Area, meters: number, tst: number, acc?: number) {
  return { lat: area.lat + meters / METERS_PER_DEGREE, lon: area.lon, tst, ...(acc && { acc }) };
}

function roundTrip(seconds: number, areaIds = ['home']): AreaMove {
  return {
    fromAreaId: areaIds[0]!,
    toAreaId: areaIds[0]!,
    fromAreaIds: areaIds,
    toAreaIds: areaIds,
    leftAt: 1_000,
    arrivedAt: 1_000 + seconds,
  };
}

/** Serves `fixes` by time, and records every range asked for. */
function fixSource(fixes: ReturnType<typeof north>[]) {
  const ranges: { from: number; to: number }[] = [];
  const source: UserFixes = async function* (range) {
    ranges.push(range);
    yield* fixes.filter((fix) => fix.tst >= range.from && fix.tst <= range.to);
  };
  return { source, ranges };
}

describe('isRoundTrip', () => {
  test('is a move back to the place it left', () => {
    expect(isRoundTrip(roundTrip(60))).toBe(true);
    expect(isRoundTrip({ fromAreaId: 'home', toAreaId: 'work', leftAt: 0, arrivedAt: 1 })).toBe(
      false,
    );
  });
});

describe('confirmRoundTrips', () => {
  const homeToWork: AreaMove = { fromAreaId: 'home', toAreaId: 'work', leftAt: 0, arrivedAt: 60 };

  test('keeps every move that is not a round trip, reading no fixes', async () => {
    const { source, ranges } = fixSource([]);

    expect(await confirmRoundTrips([homeToWork], [HOME], source)).toEqual([homeToWork]);
    expect(ranges).toEqual([]);
  });

  test('keeps a round trip longer than five minutes, however close it stayed', async () => {
    const { source, ranges } = fixSource([]);
    const walk = roundTrip(ROUND_TRIP_MIN_SECONDS + 1);

    expect(await confirmRoundTrips([walk], [HOME], source)).toEqual([walk]);
    expect(await confirmRoundTrips([walk], [HOME])).toEqual([walk]);
    expect(ranges).toEqual([]);
  });

  test('drops a round trip of five minutes or less that nothing shows went far', async () => {
    const { source } = fixSource([north(HOME, 150, 1_100), north(HOME, 190, 1_200)]);

    expect(await confirmRoundTrips([roundTrip(ROUND_TRIP_MIN_SECONDS)], [HOME], source)).toEqual(
      [],
    );
    // Without fixes, only the time rule can keep one.
    expect(await confirmRoundTrips([roundTrip(120)], [HOME])).toEqual([]);
  });

  test('keeps a short round trip with a fix more than 100 m past the edge', async () => {
    const drive = roundTrip(180);
    const { source, ranges } = fixSource([
      north(HOME, 150, 1_060),
      north(HOME, 100 + ROUND_TRIP_MIN_METERS_BEYOND_EDGE + 5, 1_120),
    ]);

    expect(await confirmRoundTrips([drive], [HOME], source)).toEqual([drive]);
    // Only the trip's own minutes are read.
    expect(ranges).toEqual([{ from: 1_000, to: 1_180 }]);
  });

  test('allows for each fix’s accuracy', async () => {
    // 250 m from the centre is 150 m past the edge, but could be 60 m nearer.
    const { source } = fixSource([north(HOME, 250, 1_100, 60)]);
    expect(await confirmRoundTrips([roundTrip(180)], [HOME], source)).toEqual([]);

    const { source: sharper } = fixSource([north(HOME, 250, 1_100, 40)]);
    expect(await confirmRoundTrips([roundTrip(180)], [HOME], sharper)).toHaveLength(1);
  });

  test('ignores a fix less accurate than 200 m, however far it claims to be', async () => {
    const { source } = fixSource([north(HOME, 5_000, 1_100, 201)]);
    expect(await confirmRoundTrips([roundTrip(180)], [HOME], source)).toEqual([]);

    const { source: reliable } = fixSource([north(HOME, 5_000, 1_100, 200)]);
    expect(await confirmRoundTrips([roundTrip(180)], [HOME], reliable)).toHaveLength(1);
  });

  test('ignores fixes from before the user left or after they came back', async () => {
    const { source } = fixSource([north(HOME, 5_000, 999), north(HOME, 5_000, 1_181)]);

    expect(await confirmRoundTrips([roundTrip(180)], [HOME], source)).toEqual([]);
  });

  test('measures from the edge of every area of the stay, so the outermost decides', async () => {
    const stay = ['home', 'neighbourhood'];
    // Far past Home's edge, but still inside the Neighbourhood around it.
    const { source } = fixSource([north(HOME, 900, 1_100)]);
    expect(await confirmRoundTrips([roundTrip(180, stay)], [HOME, NEIGHBOURHOOD], source)).toEqual(
      [],
    );

    const { source: further } = fixSource([north(HOME, 1_200, 1_100)]);
    expect(
      await confirmRoundTrips([roundTrip(180, stay)], [HOME, NEIGHBOURHOOD], further),
    ).toHaveLength(1);
  });

  test('drops a short round trip from a deleted area, with no edge to measure from', async () => {
    const { source } = fixSource([north(HOME, 5_000, 1_100)]);

    expect(await confirmRoundTrips([roundTrip(180)], [], source)).toEqual([]);
  });
});
