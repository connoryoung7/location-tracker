import { describe, expect, test } from 'bun:test';
import type { AreaMoveGraph } from '@/application/build-area-move-graph.ts';
import {
  buildAreaMoveView,
  curveBetween,
  formatTravelTime,
  loopAround,
  type AreaMoveArrowFeature,
  type AreaMoveLineFeature,
} from '@/application/build-area-move-view.ts';
import { distanceMeters } from '@/application/replay-geofence.ts';
import type { Trip } from '@/domain/types.ts';
import { buildArea } from '@/test/factories.ts';

const HOME = buildArea({ id: 'home', name: 'Home', lat: 42.36, lon: -71.06 });
const WORK = buildArea({ id: 'work', name: 'Work', lat: 42.36, lon: -71.03 });

/** 2023-11-14T22:13:20Z: a Tuesday, 5:13 PM in New York. */
const TST = 1_700_000_000;

const GRAPH: AreaMoveGraph = {
  nodes: [HOME, WORK],
  edges: [
    {
      fromAreaId: 'home',
      toAreaId: 'work',
      count: 4,
      lastArrivedAt: TST,
      medianTravelSeconds: 1_500,
    },
    {
      fromAreaId: 'work',
      toAreaId: 'home',
      count: 1,
      lastArrivedAt: TST - 60,
      medianTravelSeconds: 30,
    },
  ],
  position: { kind: 'at', areaId: 'work', since: TST },
  recentMoves: [{ fromAreaId: 'home', toAreaId: 'work', leftAt: TST - 1_500, arrivedAt: TST }],
  moves: [
    { fromAreaId: 'work', toAreaId: 'home', leftAt: TST - 90, arrivedAt: TST - 60 },
    { fromAreaId: 'home', toAreaId: 'work', leftAt: TST - 1_500, arrivedAt: TST },
  ],
};

/** A complete Home → Work trip arriving at `TST`, 25 minutes and 2.4 km along two fixes. */
function trip(overrides: Partial<Trip> = {}): Trip {
  return {
    userId: 'AB',
    origin: { areaId: 'home', entryEventId: 1 },
    destination: { areaId: 'work', entryEventId: 2 },
    startedAt: TST - 1_500,
    endedAt: TST,
    elapsedSeconds: 1_500,
    observedSeconds: 1_500,
    unknownSeconds: 0,
    segments: [
      [
        { lat: 42.36, lon: -71.06, tst: TST - 1_500 },
        { lat: 42.36, lon: -71.03, tst: TST },
      ],
    ],
    distanceMeters: 2_400,
    status: 'complete',
    reasons: [],
    algorithmVersion: 1,
    ...overrides,
  };
}

function lines(view: ReturnType<typeof buildAreaMoveView>) {
  return view.featureCollection.features.filter(
    (feature): feature is AreaMoveLineFeature => feature.geometry.type === 'LineString',
  );
}

function arrows(view: ReturnType<typeof buildAreaMoveView>) {
  return view.featureCollection.features.filter(
    (feature): feature is AreaMoveArrowFeature => feature.geometry.type === 'Point',
  );
}

describe('buildAreaMoveView', () => {
  test('lists each edge by area name, with how often, when and how long', () => {
    const view = buildAreaMoveView('AB', GRAPH, { timeZone: 'America/New_York' });

    expect(
      view.rows.map(({ fromLabel, toLabel, count, travelLabel }) => ({
        fromLabel,
        toLabel,
        count,
        travelLabel,
      })),
    ).toEqual([
      { fromLabel: 'Home', toLabel: 'Work', count: 4, travelLabel: 'usually 25 min' },
      { fromLabel: 'Work', toLabel: 'Home', count: 1, travelLabel: 'took under a minute' },
    ]);
    expect(view.rows[0]!.lastArrivedIso).toBe('2023-11-14T22:13:20.000Z');
    expect(view.rows[0]!.lastArrivedLabel).toBe('Tue, Nov 14, 5:13 PM');
  });

  test('says where the user is, in their time zone', () => {
    expect(buildAreaMoveView('AB', GRAPH, { timeZone: 'America/New_York' }).position).toEqual({
      kind: 'at',
      summary: 'At Work since Tue, Nov 14, 5:13 PM',
    });

    const travelling = buildAreaMoveView('AB', {
      ...GRAPH,
      position: { kind: 'travelling', fromAreaId: 'home', since: TST },
    });
    expect(travelling.position.summary).toBe(
      'Between areas since leaving Home, Tue, Nov 14, 10:13 PM',
    );

    const unknown = buildAreaMoveView('AB', { ...GRAPH, position: { kind: 'unknown' } });
    expect(unknown.position.kind).toBe('unknown');
  });

  test('names a position in an area that no longer exists', () => {
    const view = buildAreaMoveView('AB', {
      ...GRAPH,
      position: { kind: 'at', areaId: 'gone', since: TST },
    });

    expect(view.position.summary).toStartWith('At a deleted area since');
  });

  test("lists the period's trips newest first, each linked to its edge", () => {
    const view = buildAreaMoveView('AB', GRAPH, { timeZone: 'UTC' });

    expect(view.tripCount).toBe(2);
    expect(view.trips).toEqual([
      {
        edgeId: 'move-0',
        fromLabel: 'Home',
        toLabel: 'Work',
        leftIso: '2023-11-14T21:48:20.000Z',
        leftLabel: 'Tue, Nov 14, 9:48 PM',
        arrivedIso: '2023-11-14T22:13:20.000Z',
        arrivedLabel: 'Tue, Nov 14, 10:13 PM',
        durationLabel: '25 min',
      },
      expect.objectContaining({
        edgeId: 'move-1',
        fromLabel: 'Work',
        durationLabel: 'under a minute',
      }),
    ]);
  });

  test('with trips, lists each with what its fixes saw, newest first, and one still under way', () => {
    const view = buildAreaMoveView('AB', GRAPH, {
      timeZone: 'America/New_York',
      areas: [HOME, WORK],
      trips: [
        trip(),
        trip({
          origin: { areaId: 'work', entryEventId: 2 },
          destination: { areaId: 'home', entryEventId: 3 },
          startedAt: TST + 600,
          endedAt: TST + 2_400,
          elapsedSeconds: 1_800,
          observedSeconds: 600,
          unknownSeconds: 1_200,
          segments: [[{ lat: 42.36, lon: -71.03, tst: TST + 600 }], []],
          distanceMeters: null,
          status: 'incomplete',
          reasons: ['gap'],
        }),
        trip({
          origin: { areaId: 'home', entryEventId: 3 },
          destination: null,
          startedAt: TST + 3_000,
          endedAt: null,
          elapsedSeconds: 240,
          observedSeconds: 0,
          unknownSeconds: 240,
          segments: [],
          distanceMeters: null,
          status: 'estimated',
          reasons: ['missing-destination', 'no-path'],
        }),
      ],
    });

    expect(
      view.trips.map(({ fromLabel, toLabel, durationLabel, qualityLabel }) => [
        `${fromLabel} → ${toLabel}`,
        durationLabel,
        qualityLabel,
      ]),
    ).toEqual([
      [
        'Home → Under way',
        '4 min so far',
        'Estimated · distance unknown · 4 min unseen · not arrived yet · no fixes on the way',
      ],
      [
        'Work → Home',
        '30 min',
        'Incomplete · distance unknown · 20 min unseen · a gap in the fixes',
      ],
      ['Home → Work', '25 min', '2.4 km'],
    ]);
    expect(view.trips[0]!).toMatchObject({ edgeId: '', arrivedIso: '', arrivedLabel: '' });
    expect(view.trips[2]!.segments).toEqual([
      [
        [-71.06, 42.36],
        [-71.03, 42.36],
      ],
    ]);
    // A lone fix is no line to draw.
    expect(view.trips[1]!.segments).toEqual([]);
    expect(view.tripCount).toBe(3);
  });

  test('with trips, leaves out those to or from an area the user no longer has', () => {
    const view = buildAreaMoveView('AB', GRAPH, {
      areas: [HOME, WORK],
      trips: [trip(), trip({ destination: { areaId: 'gone', entryEventId: 9 } })],
    });

    expect(view.trips).toHaveLength(1);
    expect(view.tripCount).toBe(1);
  });

  test('lists at most 200 trips, the newest, but counts them all', () => {
    const moves = Array.from({ length: 250 }, (_, index) => ({
      fromAreaId: 'home',
      toAreaId: 'work',
      leftAt: TST + index * 100,
      arrivedAt: TST + index * 100 + 50,
    }));
    const view = buildAreaMoveView('AB', { ...GRAPH, moves });

    expect(view.tripCount).toBe(250);
    expect(view.trips).toHaveLength(200);
    expect(view.trips[0]!.arrivedIso).toBe(new Date((TST + 249 * 100 + 50) * 1000).toISOString());
  });

  test('draws each edge as a line from centre to centre with an arrow halfway', () => {
    const view = buildAreaMoveView('AB', GRAPH);

    const [homeToWork] = lines(view);
    expect(homeToWork!.geometry.coordinates.at(0)).toEqual([HOME.lon, HOME.lat]);
    expect(homeToWork!.geometry.coordinates.at(-1)).toEqual([WORK.lon, WORK.lat]);
    expect(homeToWork!.properties).toMatchObject({
      edgeId: 'move-0',
      fromLabel: 'Home',
      weight: 1,
    });
    expect(lines(view)[1]!.properties.weight).toBe(0.25);

    const [arrow] = arrows(view);
    expect(arrow!.properties.edgeId).toBe('move-0');
    // Work is due east of Home.
    expect(arrow!.properties.bearing).toBeCloseTo(90, 5);
  });

  test('bows the two directions of a pair to opposite sides', () => {
    const [there, back] = arrows(buildAreaMoveView('AB', GRAPH));

    // Heading east bows right, which is south; heading back west bows north.
    expect(there!.geometry.coordinates[1]).toBeLessThan(HOME.lat);
    expect(back!.geometry.coordinates[1]).toBeGreaterThan(HOME.lat);
  });

  test('frames each edge around both areas', () => {
    expect(buildAreaMoveView('AB', GRAPH).rows[0]!.bounds).toEqual([-71.06, 42.36, -71.03, 42.36]);
  });

  test('lists but does not draw a move between areas with the same centre', () => {
    const inner = buildArea({ id: 'inner', name: 'Inner', lat: HOME.lat, lon: HOME.lon });
    const view = buildAreaMoveView('AB', {
      ...GRAPH,
      nodes: [HOME, inner],
      edges: [
        {
          fromAreaId: 'home',
          toAreaId: 'inner',
          count: 1,
          lastArrivedAt: TST,
          medianTravelSeconds: 0,
        },
      ],
    });

    expect(view.rows).toHaveLength(1);
    expect(view.featureCollection.features).toEqual([]);
  });

  test('draws round trips as a loop out of the area and back, framed around it', () => {
    const view = buildAreaMoveView('AB', {
      ...GRAPH,
      nodes: [HOME],
      edges: [
        {
          fromAreaId: 'home',
          toAreaId: 'home',
          count: 2,
          lastArrivedAt: TST,
          medianTravelSeconds: 1_200,
        },
      ],
      moves: [{ fromAreaId: 'home', toAreaId: 'home', leftAt: TST - 1_200, arrivedAt: TST }],
    });

    const [line, arrow] = view.featureCollection.features as [
      AreaMoveLineFeature,
      AreaMoveArrowFeature,
    ];
    expect(view.rows[0]).toMatchObject({ fromLabel: 'Home', toLabel: 'Home', count: 2 });
    expect(view.trips).toMatchObject([{ fromLabel: 'Home', toLabel: 'Home', edgeId: 'move-0' }]);
    expect(line.geometry.coordinates.at(0)).toEqual([HOME.lon, HOME.lat]);
    expect(line.geometry.coordinates.at(-1)).toEqual([HOME.lon, HOME.lat]);
    const [west, south, east, north] = view.rows[0]!.bounds;
    for (const [lon, lat] of line.geometry.coordinates) {
      expect(lon).toBeWithin(west, east + 1e-12);
      expect(lat).toBeWithin(south, north + 1e-12);
    }
    expect(arrow.geometry.coordinates).toEqual(
      loopAround([HOME.lon, HOME.lat], HOME.radius).midpoint,
    );
  });
});

describe('loopAround', () => {
  test('reaches three radii out to the north-east and turns right, like every edge', () => {
    const centre: [number, number] = [-71.06, 42.36];
    const loop = loopAround(centre, 100);
    const [lon, lat] = loop.midpoint;

    expect(distanceMeters({ lat: centre[1], lon: centre[0] }, lat, lon)).toBeCloseTo(300, -1);
    expect(lon).toBeGreaterThan(centre[0]);
    expect(lat).toBeGreaterThan(centre[1]);
    // Going clockwise, it crosses its far end heading south-east.
    expect(loop.bearing).toBeCloseTo(135, 5);
    // Out on the northern side: a quarter of the way round is north of the way back.
    expect(loop.line[8]![1]).toBeGreaterThan(loop.line[24]![1]);
  });
});

describe('curveBetween', () => {
  test('points the arrow the way the user went', () => {
    const north = curveBetween([0, 0], [0, 1])!;
    const southWest = curveBetween([0, 0], [-1, -1])!;

    expect(north.bearing).toBeCloseTo(0, 5);
    expect(southWest.bearing).toBeGreaterThan(180);
    expect(southWest.bearing).toBeLessThan(270);
  });
});

describe('formatTravelTime', () => {
  test.each([
    [20, 'under a minute'],
    [1_500, '25 min'],
    [3_600, '1 h'],
    [7_500, '2 h 5 min'],
  ])('%p seconds reads %p', (seconds, label) => {
    expect(formatTravelTime(seconds)).toBe(label);
  });
});
