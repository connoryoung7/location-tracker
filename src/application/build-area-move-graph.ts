import type { GeofenceEvent } from '@/domain/events.ts';
import type { Area, AreaMove, AreaPosition } from '@/domain/types.ts';
import { AreaMoveTracker } from '@/application/track-area-moves.ts';

/** Every move a user made from one area to another, counted together. */
export type AreaMoveEdge = {
  fromAreaId: string;
  toAreaId: string;
  count: number;
  /** When the latest of these moves arrived (Unix epoch seconds). */
  lastArrivedAt: number;
  /** Median time from leaving to arriving, in seconds. */
  medianTravelSeconds: number;
};

/**
 * A user's places and how they move between them. Nodes are the user's
 * current areas; an edge A → B counts the moves from A to B.
 */
export type AreaMoveGraph = {
  /** The areas that appear in an edge or are the user's position, in no particular order. */
  nodes: Area[];
  /** Busiest first, then most recent first. */
  edges: AreaMoveEdge[];
  /** Where the user is now, by their latest events, whatever the period. */
  position: AreaPosition;
  /** The user's latest moves within the period, oldest first: the path that led here. */
  recentMoves: AreaMove[];
};

export type AreaMoveGraphOptions = {
  /** Count only moves that arrived at or after this time (Unix epoch seconds). */
  since?: number;
  /** How many of the latest moves `recentMoves` keeps. */
  recentMoveLimit?: number;
};

const DEFAULT_RECENT_MOVE_LIMIT = 5;

/**
 * Builds the graph of a user's moves between their areas from their area
 * events, in any order.
 *
 * Moves to or from an area the user no longer has are left out: there is no
 * circle left to draw them from. They still happened, though, so the tracker
 * sees every event and a deleted area in between never joins up the areas
 * either side of it.
 */
export function buildAreaMoveGraph(
  events: GeofenceEvent[],
  areas: Area[],
  options: AreaMoveGraphOptions = {},
): AreaMoveGraph {
  const { since = Number.NEGATIVE_INFINITY, recentMoveLimit = DEFAULT_RECENT_MOVE_LIMIT } = options;
  const areasById = new Map(areas.map((area) => [area.id, area]));

  const tracker = new AreaMoveTracker();
  const moves: AreaMove[] = [];
  for (const fix of groupByFix(events)) {
    for (const move of tracker.applyFix(fix)) {
      if (move.arrivedAt >= since && areasById.has(move.fromAreaId) && areasById.has(move.toAreaId))
        moves.push(move);
    }
  }

  const edges = new Map<string, { edge: AreaMoveEdge; travelSeconds: number[] }>();
  for (const move of moves) {
    // JSON, so no area ID can collide with another pair however it is spelt.
    const key = JSON.stringify([move.fromAreaId, move.toAreaId]);
    const entry = edges.get(key) ?? {
      edge: {
        fromAreaId: move.fromAreaId,
        toAreaId: move.toAreaId,
        count: 0,
        lastArrivedAt: move.arrivedAt,
        medianTravelSeconds: 0,
      },
      travelSeconds: [],
    };
    entry.edge.count += 1;
    entry.edge.lastArrivedAt = Math.max(entry.edge.lastArrivedAt, move.arrivedAt);
    entry.travelSeconds.push(move.arrivedAt - move.leftAt);
    edges.set(key, entry);
  }

  const sortedEdges = [...edges.values()]
    .map(({ edge, travelSeconds }) => ({ ...edge, medianTravelSeconds: median(travelSeconds) }))
    .sort((a, b) => b.count - a.count || b.lastArrivedAt - a.lastArrivedAt);

  const { position } = tracker;
  const nodeIds = new Set(sortedEdges.flatMap((edge) => [edge.fromAreaId, edge.toAreaId]));
  if (position.kind === 'at') nodeIds.add(position.areaId);
  if (position.kind === 'travelling') nodeIds.add(position.fromAreaId);

  return {
    nodes: [...nodeIds].flatMap((id) => areasById.get(id) ?? []),
    edges: sortedEdges,
    position,
    recentMoves: recentMoveLimit > 0 ? moves.slice(-recentMoveLimit) : [],
  };
}

/**
 * The events in time order, one group per location fix. Events of one fix
 * share its `tst`; the repository returns them newest first, so this sorts
 * rather than trusting the order.
 */
function groupByFix(events: GeofenceEvent[]): GeofenceEvent[][] {
  const sorted = [...events].sort((a, b) => a.tst - b.tst);
  const fixes: GeofenceEvent[][] = [];
  for (const event of sorted) {
    const current = fixes.at(-1);
    if (current?.[0]?.tst === event.tst) current.push(event);
    else fixes.push([event]);
  }
  return fixes;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length === 0) return 0;
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}
