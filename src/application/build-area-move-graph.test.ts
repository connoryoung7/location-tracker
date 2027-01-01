import { describe, expect, test } from 'bun:test';
import { buildAreaMoveGraph } from '@/application/build-area-move-graph.ts';
import type { GeofenceEvent } from '@/domain/events.ts';
import { buildArea } from '@/test/factories.ts';

const HOME = buildArea({ id: 'home', name: 'Home' });
const WORK = buildArea({ id: 'work', name: 'Work', lat: 42.37, lon: -71.04 });
const GYM = buildArea({ id: 'gym', name: 'Gym', lat: 42.35, lon: -71.06 });

function entered(areaId: string, tst: number): GeofenceEvent {
  return { _type: 'area.entered', userId: 'AB', areaId, lat: 0, lon: 0, tst };
}

function exited(areaId: string, tst: number): GeofenceEvent {
  return { _type: 'area.exited', userId: 'AB', areaId, lat: 0, lon: 0, tst };
}

/** Home → Work on two days, then Work → Gym → Home. Oldest first. */
const COMMUTE: GeofenceEvent[] = [
  entered('home', 0),
  exited('home', 1_000),
  entered('work', 2_200),
  exited('work', 10_000),
  entered('home', 11_000),
  exited('home', 90_000),
  entered('work', 91_000),
  exited('work', 100_000),
  entered('gym', 100_600),
  exited('gym', 104_000),
  entered('home', 105_000),
];

describe('buildAreaMoveGraph', () => {
  test('counts each pair of areas as one edge, busiest first', async () => {
    const graph = await buildAreaMoveGraph(COMMUTE, [HOME, WORK, GYM]);

    expect(
      graph.edges.map(({ fromAreaId, toAreaId, count }) => [fromAreaId, toAreaId, count]),
    ).toEqual([
      ['home', 'work', 2],
      // Equal counts: the latest first.
      ['gym', 'home', 1],
      ['work', 'gym', 1],
      ['work', 'home', 1],
    ]);
  });

  test('records when each edge was last travelled and how long it usually takes', async () => {
    const graph = await buildAreaMoveGraph(COMMUTE, [HOME, WORK, GYM]);
    const homeToWork = graph.edges.find((edge) => edge.fromAreaId === 'home')!;

    expect(homeToWork.lastArrivedAt).toBe(91_000);
    // 1 200 s and 1 000 s.
    expect(homeToWork.medianTravelSeconds).toBe(1_100);
  });

  test('reads events in any order, as the repository returns them newest first', async () => {
    const graph = await buildAreaMoveGraph([...COMMUTE].reverse(), [HOME, WORK, GYM]);

    expect(graph.edges).toEqual((await buildAreaMoveGraph(COMMUTE, [HOME, WORK, GYM])).edges);
  });

  test('has a node for each area in an edge', async () => {
    const graph = await buildAreaMoveGraph(COMMUTE, [HOME, WORK, GYM, buildArea({ id: 'unused' })]);

    expect(graph.nodes.map((area) => area.id).sort()).toEqual(['gym', 'home', 'work']);
  });

  test('knows where the user is now and the moves that led there', async () => {
    const graph = await buildAreaMoveGraph(COMMUTE, [HOME, WORK, GYM], { recentMoveLimit: 2 });

    expect(graph.position).toEqual({ kind: 'at', areaId: 'home', since: 105_000 });
    expect(graph.recentMoves.map((move) => `${move.fromAreaId}>${move.toAreaId}`)).toEqual([
      'work>gym',
      'gym>home',
    ]);
  });

  test('counts only moves in the period, but places the user by every event', async () => {
    const graph = await buildAreaMoveGraph(COMMUTE, [HOME, WORK, GYM], { since: 95_000 });

    expect(graph.edges.map((edge) => `${edge.fromAreaId}>${edge.toAreaId}`)).toEqual([
      'gym>home',
      'work>gym',
    ]);

    // No move since the last arrival, but the user is still placed at Home.
    const quiet = await buildAreaMoveGraph(COMMUTE, [HOME, WORK, GYM], { since: 200_000 });
    expect(quiet.edges).toEqual([]);
    expect(quiet.position).toEqual({ kind: 'at', areaId: 'home', since: 105_000 });
    expect(quiet.nodes.map((area) => area.id)).toEqual(['home']);
  });

  test('leaves out moves to or from a deleted area without joining its neighbours', async () => {
    // The gym is gone: Work → Gym → Home must not become Work → Home.
    const graph = await buildAreaMoveGraph(COMMUTE.slice(6), [HOME, WORK]);

    expect(graph.edges).toEqual([]);
    expect(graph.recentMoves).toEqual([]);
  });

  test('is empty with no events', async () => {
    expect(await buildAreaMoveGraph([], [HOME])).toEqual({
      nodes: [],
      edges: [],
      position: { kind: 'unknown' },
      recentMoves: [],
      moves: [],
    });
  });

  test('counts only moves that arrived within since and until, including one that left before', async () => {
    // Work → Gym arrives at 100,600, Gym → Home at 105,000; Home → Work arrived at 91,000.
    const graph = await buildAreaMoveGraph(COMMUTE, [HOME, WORK, GYM], {
      since: 91_000,
      until: 105_000,
    });

    // Home → Work left at 90,000, before the period, but arrived in it, so it counts.
    expect(graph.moves.map((move) => `${move.fromAreaId}>${move.toAreaId}`)).toEqual([
      'home>work',
      'work>gym',
    ]);
    expect(graph.edges.map((edge) => edge.count)).toEqual([1, 1]);
    // The end is excluded: Gym → Home arrived exactly at `until`.
    expect(graph.moves.some((move) => move.toAreaId === 'home')).toBe(false);
    // Where the user is comes from every event, whatever the period.
    expect(graph.position).toEqual({ kind: 'at', areaId: 'home', since: 105_000 });
  });

  test('lists every move in the period, oldest first, however many recent moves are kept', async () => {
    const graph = await buildAreaMoveGraph(COMMUTE, [HOME, WORK, GYM], { recentMoveLimit: 1 });

    expect(graph.moves).toHaveLength(5);
    expect(graph.moves[0]).toEqual({
      fromAreaId: 'home',
      toAreaId: 'work',
      fromAreaIds: ['home'],
      toAreaIds: ['work'],
      leftAt: 1_000,
      arrivedAt: 2_200,
    });
    expect(graph.recentMoves).toHaveLength(1);
  });

  describe('round trips', () => {
    /** Three times out of Home and back: 20 minutes, 3 minutes, and 3 minutes far away. */
    const OUTINGS: GeofenceEvent[] = [
      entered('home', 0),
      exited('home', 1_000),
      entered('home', 2_200),
      exited('home', 5_000),
      entered('home', 5_180),
      exited('home', 9_000),
      entered('home', 9_180),
    ];
    /** Meters per degree of latitude, on the sphere the geofence measures on. */
    const METERS_PER_DEGREE = (6372797.560856 * Math.PI) / 180;

    test('count as an edge from an area to itself once confirmed, reading fixes only for short ones', async () => {
      const ranges: { from: number; to: number }[] = [];
      const graph = await buildAreaMoveGraph(OUTINGS, [HOME], {
        async *fixes(range) {
          ranges.push(range);
          // 1 km north of Home, on the third outing only.
          if (range.from === 9_000) {
            yield { lat: HOME.lat + 1_000 / METERS_PER_DEGREE, lon: HOME.lon, tst: 9_060 };
          }
        },
      });

      expect(graph.moves.map(({ leftAt, arrivedAt }) => [leftAt, arrivedAt])).toEqual([
        [1_000, 2_200],
        [9_000, 9_180],
      ]);
      expect(graph.edges).toEqual([
        {
          fromAreaId: 'home',
          toAreaId: 'home',
          count: 2,
          lastArrivedAt: 9_180,
          medianTravelSeconds: 690,
        },
      ]);
      expect(ranges).toEqual([
        { from: 5_000, to: 5_180 },
        { from: 9_000, to: 9_180 },
      ]);
    });

    test('are checked only within the period', async () => {
      const ranges: { from: number; to: number }[] = [];
      const graph = await buildAreaMoveGraph(OUTINGS, [HOME], {
        since: 6_000,
        async *fixes(range) {
          ranges.push(range);
          // No fixes at all: only the time rule can keep a round trip.
          yield* [];
        },
      });

      expect(graph.moves).toEqual([]);
      expect(ranges).toEqual([{ from: 9_000, to: 9_180 }]);
    });
  });

  test('names each stay after its smallest area, as the whole history shows it', async () => {
    const neighbourhood = buildArea({ id: 'neighbourhood', name: 'Neighbourhood', radius: 1_000 });
    const graph = await buildAreaMoveGraph(
      [
        entered('work', 0),
        exited('work', 1_000),
        // Into the Neighbourhood, then on into Home inside it.
        entered('neighbourhood', 2_000),
        entered('home', 2_100),
        exited('home', 9_000),
        exited('neighbourhood', 9_100),
        entered('work', 10_000),
      ],
      [HOME, WORK, neighbourhood],
    );

    expect(graph.moves.map((move) => `${move.fromAreaId}→${move.toAreaId}`)).toEqual([
      'work→home',
      'home→work',
    ]);
  });
});
