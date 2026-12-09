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
  test('counts each pair of areas as one edge, busiest first', () => {
    const graph = buildAreaMoveGraph(COMMUTE, [HOME, WORK, GYM]);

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

  test('records when each edge was last travelled and how long it usually takes', () => {
    const graph = buildAreaMoveGraph(COMMUTE, [HOME, WORK, GYM]);
    const homeToWork = graph.edges.find((edge) => edge.fromAreaId === 'home')!;

    expect(homeToWork.lastArrivedAt).toBe(91_000);
    // 1 200 s and 1 000 s.
    expect(homeToWork.medianTravelSeconds).toBe(1_100);
  });

  test('reads events in any order, as the repository returns them newest first', () => {
    const graph = buildAreaMoveGraph([...COMMUTE].reverse(), [HOME, WORK, GYM]);

    expect(graph.edges).toEqual(buildAreaMoveGraph(COMMUTE, [HOME, WORK, GYM]).edges);
  });

  test('has a node for each area in an edge', () => {
    const graph = buildAreaMoveGraph(COMMUTE, [HOME, WORK, GYM, buildArea({ id: 'unused' })]);

    expect(graph.nodes.map((area) => area.id).sort()).toEqual(['gym', 'home', 'work']);
  });

  test('knows where the user is now and the moves that led there', () => {
    const graph = buildAreaMoveGraph(COMMUTE, [HOME, WORK, GYM], { recentMoveLimit: 2 });

    expect(graph.position).toEqual({ kind: 'at', areaId: 'home', since: 105_000 });
    expect(graph.recentMoves.map((move) => `${move.fromAreaId}>${move.toAreaId}`)).toEqual([
      'work>gym',
      'gym>home',
    ]);
  });

  test('counts only moves in the period, but places the user by every event', () => {
    const graph = buildAreaMoveGraph(COMMUTE, [HOME, WORK, GYM], { since: 95_000 });

    expect(graph.edges.map((edge) => `${edge.fromAreaId}>${edge.toAreaId}`)).toEqual([
      'gym>home',
      'work>gym',
    ]);

    // No move since the last arrival, but the user is still placed at Home.
    const quiet = buildAreaMoveGraph(COMMUTE, [HOME, WORK, GYM], { since: 200_000 });
    expect(quiet.edges).toEqual([]);
    expect(quiet.position).toEqual({ kind: 'at', areaId: 'home', since: 105_000 });
    expect(quiet.nodes.map((area) => area.id)).toEqual(['home']);
  });

  test('leaves out moves to or from a deleted area without joining its neighbours', () => {
    // The gym is gone: Work → Gym → Home must not become Work → Home.
    const graph = buildAreaMoveGraph(COMMUTE.slice(6), [HOME, WORK]);

    expect(graph.edges).toEqual([]);
    expect(graph.recentMoves).toEqual([]);
  });

  test('is empty with no events', () => {
    expect(buildAreaMoveGraph([], [HOME])).toEqual({
      nodes: [],
      edges: [],
      position: { kind: 'unknown' },
      recentMoves: [],
      moves: [],
    });
  });

  test('counts only moves that arrived within since and until, including one that left before', () => {
    // Work → Gym arrives at 100,600, Gym → Home at 105,000; Home → Work arrived at 91,000.
    const graph = buildAreaMoveGraph(COMMUTE, [HOME, WORK, GYM], {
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

  test('lists every move in the period, oldest first, however many recent moves are kept', () => {
    const graph = buildAreaMoveGraph(COMMUTE, [HOME, WORK, GYM], { recentMoveLimit: 1 });

    expect(graph.moves).toHaveLength(5);
    expect(graph.moves[0]).toEqual({
      fromAreaId: 'home',
      toAreaId: 'work',
      leftAt: 1_000,
      arrivedAt: 2_200,
    });
    expect(graph.recentMoves).toHaveLength(1);
  });
});
