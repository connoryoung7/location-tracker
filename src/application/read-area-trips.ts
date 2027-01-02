import { confirmRoundTrips, type UserFixes } from '@/application/confirm-round-trips.ts';
import { measurePath } from '@/application/measure-path.ts';
import { AreaMoveTracker, groupEventsByFix } from '@/application/track-area-moves.ts';
import type { GeofenceEvent } from '@/domain/events.ts';
import type { TripHistory } from '@/domain/ports.ts';
import type {
  Area,
  AreaMove,
  Trip,
  TripEndpoint,
  TripQualityReason,
  TripStatus,
} from '@/domain/types.ts';

/** Raise whenever a change to these rules could change a trip already worked out. */
export const AREA_TRIP_ALGORITHM_VERSION = 1;

export type AreaTripQuery = {
  /** Only trips at or after this (Unix epoch seconds), by {@link AreaTripQuery.by}. */
  from?: number;
  /** Only trips before this (Unix epoch seconds), by {@link AreaTripQuery.by}. */
  to?: number;
  /**
   * Which time `from` and `to` go by: when the trip set off (the default), or
   * when it arrived, as the move graph counts. A trip still under way goes by
   * when it set off either way.
   */
  by?: 'startedAt' | 'endedAt';
  /**
   * Only trips on this route, and only ones that arrived: the user set off from
   * `fromAreaId`, still inside it when they left, into a stay that includes
   * `toAreaId`. Either can be any area of its stay, as for route rules.
   */
  route?: Pick<AreaMove, 'fromAreaId' | 'toAreaId'>;
};

/** A trip with any of these is `incomplete`, however good its fixes. */
const INCOMPLETE_REASONS: readonly TripQualityReason[] = [
  'missing-origin',
  'missing-destination',
  'gap',
  'jump',
];

/** One time the user was inside an area, from the event that began it. */
type AreaVisit = { entryEventId: number; enteredAt: number; exitedAt: number | null };

type AreaVisits = Map<string, AreaVisit[]>;

/**
 * Works out a user's trips: their moves between areas, as the move graph finds
 * them, each with the route their fixes show and how far it can be trusted.
 * Round trips count only when `confirmRoundTrips` says so. Also includes, last,
 * a trip still under way, when the user has left an area and not yet arrived
 * anywhere.
 *
 * Reads every one of the user's area events, a few a day, so that each stay is
 * named after all its areas whatever the query's period; fixes are read only
 * for the trips the query returns.
 */
export async function readAreaTrips(
  history: TripHistory,
  userId: string,
  areas: Area[],
  query: AreaTripQuery = {},
): Promise<Trip[]> {
  const { from = Number.NEGATIVE_INFINITY, to = Number.POSITIVE_INFINITY, route } = query;
  const isInPeriod = (tst: number) => tst >= from && tst < to;
  const tracker = new AreaMoveTracker(areas);
  const visits: AreaVisits = new Map();
  for (const fix of groupEventsByFix(await Array.fromAsync(history.streamAreaEvents(userId)))) {
    recordVisits(visits, fix);
    tracker.applyFix(fix);
  }

  // Named once every event is in, so each stay is named after all its areas.
  const moves = tracker.moves.filter(
    (move) =>
      isInPeriod(query.by === 'endedAt' ? move.arrivedAt : move.leftAt) &&
      (!route || isOnRoute(move, route, visits)),
  );
  const fixes: UserFixes = (range) => history.listLocations(userId, range);
  const trips: Trip[] = [];
  for (const move of await confirmRoundTrips(moves, areas, fixes)) {
    trips.push(
      await measureTrip(history, userId, {
        origin: originOf(move.fromAreaId, move.leftAt, visits),
        destination: destinationOf(move.toAreaId, move.arrivedAt, visits),
        startedAt: move.leftAt,
        endedAt: move.arrivedAt,
      }),
    );
  }

  const { position } = tracker;
  if (!route && position.kind === 'travelling' && isInPeriod(position.since)) {
    trips.push(
      await measureTrip(history, userId, {
        origin: originOf(position.fromAreaId, position.since, visits),
        destination: null,
        startedAt: position.since,
        endedAt: null,
      }),
    );
  }
  return trips;
}

/** Adds one fix's events to each area's visits: exits first, then enters, as the tracker takes them. */
function recordVisits(visits: AreaVisits, events: (GeofenceEvent & { id: number })[]): void {
  for (const event of events) {
    if (event._type !== 'area.exited') continue;
    const open = visits.get(event.areaId)?.at(-1);
    // An exit never seen entered starts no visit: the history begins part-way through it.
    if (open && open.exitedAt === null) open.exitedAt = event.tst;
  }
  for (const event of events) {
    if (event._type !== 'area.entered') continue;
    const areaVisits = visits.get(event.areaId) ?? [];
    // A repeated enter keeps the visit it repeats.
    if (areaVisits.at(-1)?.exitedAt === null) continue;
    areaVisits.push({ entryEventId: event.id, enteredAt: event.tst, exitedAt: null });
    visits.set(event.areaId, areaVisits);
  }
}

/** The visit to `areaId` the user set off from: the latest begun by `leftAt`. */
function originOf(areaId: string, leftAt: number, visits: AreaVisits): TripEndpoint {
  const visit = visits.get(areaId)?.findLast((candidate) => candidate.enteredAt <= leftAt);
  return { areaId, entryEventId: visit?.entryEventId ?? null };
}

/** The visit to `areaId` the user arrived for: the first still going at `arrivedAt`, or begun after. */
function destinationOf(areaId: string, arrivedAt: number, visits: AreaVisits): TripEndpoint {
  const visit = visits
    .get(areaId)
    ?.find((candidate) => candidate.exitedAt === null || candidate.exitedAt >= arrivedAt);
  return { areaId, entryEventId: visit?.entryEventId ?? null };
}

function isOnRoute(
  move: AreaMove,
  route: NonNullable<AreaTripQuery['route']>,
  visits: AreaVisits,
): boolean {
  if (!(move.toAreaIds ?? [move.toAreaId]).includes(route.toAreaId)) return false;
  if (!(move.fromAreaIds ?? [move.fromAreaId]).includes(route.fromAreaId)) return false;
  // Left when the trip set off: not earlier in the stay, and not an exit never seen entered.
  return (visits.get(route.fromAreaId) ?? []).some(
    (visit) =>
      visit.enteredAt <= move.leftAt && visit.exitedAt !== null && visit.exitedAt >= move.leftAt,
  );
}

type TripEnds = Pick<Trip, 'origin' | 'destination' | 'startedAt' | 'endedAt'>;

/** Traces a trip's route through the fixes from setting off to arriving, and says how complete it is. */
async function measureTrip(history: TripHistory, userId: string, ends: TripEnds): Promise<Trip> {
  const { origin, destination, startedAt, endedAt } = ends;
  const fixes = await Array.fromAsync(
    history.listLocations(
      userId,
      endedAt === null ? { from: startedAt } : { from: startedAt, to: endedAt },
    ),
  );
  const path = measurePath(fixes);
  // Still under way: as far as the latest fix says.
  const lastKnownAt = endedAt ?? fixes.at(-1)?.tst ?? startedAt;
  const elapsedSeconds = lastKnownAt - startedAt;
  const points = path.segments.flat();
  const hasFixOnTheWay = points.some((point) => point.tst > startedAt && point.tst < lastKnownAt);

  const reasons = new Set<TripQualityReason>(path.reasons);
  if (origin.entryEventId === null) reasons.add('missing-origin');
  if (!destination) reasons.add('missing-destination');
  if (!hasFixOnTheWay && elapsedSeconds > 0) reasons.add('no-path');
  // Fixes that start late or stop early leave time unseen at the ends.
  const isBroken = reasons.has('gap') || reasons.has('jump');
  if (points.length > 0 && !isBroken && path.observedSeconds < elapsedSeconds) reasons.add('gap');

  const status = statusOf(reasons, { hasFixOnTheWay, hasFixes: points.length > 0, elapsedSeconds });
  const observedSeconds = hasFixOnTheWay ? path.observedSeconds : 0;
  return {
    userId,
    origin,
    destination,
    startedAt,
    endedAt,
    elapsedSeconds,
    observedSeconds,
    unknownSeconds: elapsedSeconds - observedSeconds,
    // Only the ends were seen: no route to draw between them.
    segments: hasFixOnTheWay ? path.segments : points.map((point) => [point]),
    distanceMeters: status === 'complete' ? path.meters : null,
    status,
    reasons: [...reasons],
    algorithmVersion: AREA_TRIP_ALGORITHM_VERSION,
  };
}

function statusOf(
  reasons: Set<TripQualityReason>,
  seen: { hasFixOnTheWay: boolean; hasFixes: boolean; elapsedSeconds: number },
): TripStatus {
  if (INCOMPLETE_REASONS.some((reason) => reasons.has(reason))) return 'incomplete';
  // A handover can arrive the moment it leaves, with nothing in between to see.
  const isSeen = seen.elapsedSeconds === 0 ? seen.hasFixes : seen.hasFixOnTheWay;
  return isSeen ? 'complete' : 'estimated';
}
