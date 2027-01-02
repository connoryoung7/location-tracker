import type { GeofenceEvent } from '@/domain/events.ts';
import type { Area, AreaMove, AreaPosition, Trip } from '@/domain/types.ts';
import { confirmRoundTrips, type UserFixes } from '@/application/confirm-round-trips.ts';
import { AreaMoveTracker, groupEventsByFix } from '@/application/track-area-moves.ts';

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
 * current areas; an edge A → B counts the moves from A to B, and an edge
 * A → A the round trips.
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
  /** Every move within the period, oldest first. */
  moves: AreaMove[];
};

export type AreaMoveGraphOptions = {
  /** Count only moves that arrived at or after this time (Unix epoch seconds). */
  since?: number;
  /** Count only moves that arrived before this time (Unix epoch seconds). */
  until?: number;
  /** How many of the latest moves `recentMoves` keeps. */
  recentMoveLimit?: number;
  /** The user's fixes, to tell a short round trip from GPS drift; without them only long ones count. */
  fixes?: UserFixes;
};

const DEFAULT_RECENT_MOVE_LIMIT = 5;

/**
 * Builds the graph of a user's moves between their areas from their area
 * events, in any order.
 *
 * Moves to or from an area the user no longer has are left out: there is no
 * circle left to draw them from. They still happened, though, so the tracker
 * sees every event and a deleted area in between never joins up the areas
 * either side of it. Round trips count only when `confirmRoundTrips` does.
 */
export async function buildAreaMoveGraph(
  events: GeofenceEvent[],
  areas: Area[],
  options: AreaMoveGraphOptions = {},
): Promise<AreaMoveGraph> {
  const { since = Number.NEGATIVE_INFINITY, until = Number.POSITIVE_INFINITY } = options;
  const tracker = new AreaMoveTracker(areas);
  for (const fix of groupEventsByFix(events)) tracker.applyFix(fix);
  // Named once every event is in, so each stay is named after all its areas.
  const inPeriod = tracker.moves.filter(
    (move) => move.arrivedAt >= since && move.arrivedAt < until,
  );
  const moves = await confirmRoundTrips(inPeriod, areas, options.fixes);
  return graphOf(moves, tracker.position, areas, options);
}

/**
 * Builds the same graph from a user's trips, as `readAreaTrips` works them
 * out, so the graph and the trips list count the same moves. A trip still
 * under way has no edge yet. Pass the trips of the period: all are counted.
 *
 * @param position Where the user is now, which trips alone cannot say.
 */
export function buildAreaTripGraph(
  trips: Trip[],
  position: AreaPosition,
  areas: Area[],
  options: Pick<AreaMoveGraphOptions, 'recentMoveLimit'> = {},
): AreaMoveGraph {
  const moves = trips.flatMap((trip): AreaMove[] =>
    trip.destination && trip.endedAt !== null
      ? [
          {
            fromAreaId: trip.origin.areaId,
            toAreaId: trip.destination.areaId,
            leftAt: trip.startedAt,
            arrivedAt: trip.endedAt,
          },
        ]
      : [],
  );
  return graphOf(moves, position, areas, options);
}

/** Counts `moves` into edges, leaving out any to or from an area the user no longer has. */
function graphOf(
  allMoves: AreaMove[],
  position: AreaPosition,
  areas: Area[],
  options: Pick<AreaMoveGraphOptions, 'recentMoveLimit'>,
): AreaMoveGraph {
  const { recentMoveLimit = DEFAULT_RECENT_MOVE_LIMIT } = options;
  const areasById = new Map(areas.map((area) => [area.id, area]));
  const moves = allMoves.filter(
    (move) => areasById.has(move.fromAreaId) && areasById.has(move.toAreaId),
  );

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

  const nodeIds = new Set(sortedEdges.flatMap((edge) => [edge.fromAreaId, edge.toAreaId]));
  if (position.kind === 'at') nodeIds.add(position.areaId);
  if (position.kind === 'travelling') nodeIds.add(position.fromAreaId);

  return {
    nodes: [...nodeIds].flatMap((id) => areasById.get(id) ?? []),
    edges: sortedEdges,
    position,
    recentMoves: recentMoveLimit > 0 ? moves.slice(-recentMoveLimit) : [],
    moves,
  };
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length === 0) return 0;
  return sorted.length % 2 === 1 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}
