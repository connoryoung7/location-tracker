import { isRoundTrip, ROUND_TRIP_MIN_SECONDS } from '@/application/confirm-round-trips.ts';
import { DEFAULT_VISIT_DETECTION_OPTIONS } from '@/application/detect-visits.ts';
import { distanceMeters } from '@/application/replay-geofence.ts';
import { AreaMoveTracker } from '@/application/track-area-moves.ts';
import type { GeofenceEvent } from '@/domain/events.ts';
import type { LocationHistoryRepository, VisitRepository } from '@/domain/ports.ts';
import type { AreaMove, LocationPayload } from '@/domain/types.ts';

type History = Pick<VisitRepository, 'streamAreaEvents'> &
  Pick<LocationHistoryRepository, 'listLocations'>;
export type Route = Pick<AreaMove, 'fromAreaId' | 'toAreaId'>;

// Until persisted trip quality is available, admit only observed travel:
// reliable endpoint fixes, an intermediate fix, and continuous plausible segments.
async function hasObservedPath(history: History, userId: string, move: AreaMove) {
  let previous: LocationPayload | undefined;
  let count = 0;
  for await (const fix of history.listLocations(userId, {
    from: move.leftAt,
    to: move.arrivedAt,
  })) {
    if ((fix.acc ?? 0) > DEFAULT_VISIT_DETECTION_OPTIONS.maxAccuracyMeters) continue;
    if (!previous && fix.tst !== move.leftAt) return false;
    if (previous) {
      const elapsed = fix.tst - previous.tst;
      if (elapsed > 300 || distanceMeters(previous, fix.lat, fix.lon) > elapsed * 100) return false;
      if (elapsed === 0) continue;
    }
    count++;
    previous = fix;
  }
  return count >= 3 && previous?.tst === move.arrivedAt;
}

async function* fixesWithEvents(history: History, userId: string) {
  let group: GeofenceEvent[] = [];
  for await (const event of history.streamAreaEvents(userId)) {
    if (group.length && event.tst !== group[0]!.tst) {
      yield group;
      group = [];
    }
    group.push(event);
  }
  if (group.length) yield group;
}

export async function observedRouteTrips(history: History, userId: string, route: Route) {
  const tracker = new AreaMoveTracker();
  let insideOrigin = false;
  let confirmedExit: number | undefined;
  const trips: AreaMove[] = [];
  for await (const events of fixesWithEvents(history, userId)) {
    // An unmatched exit cannot establish the origin of an observed trip.
    if (events.some((e) => e.areaId === route.fromAreaId && e._type === 'area.exited')) {
      confirmedExit = insideOrigin ? events[0]!.tst : undefined;
      insideOrigin = false;
    }
    if (events.some((e) => e.areaId === route.fromAreaId && e._type === 'area.entered'))
      insideOrigin = true;
    for (const move of tracker.applyFix(events)) {
      // Short returns need fixes to tell them from drift; an observed route needs more anyway.
      if (isRoundTrip(move) && move.arrivedAt - move.leftAt <= ROUND_TRIP_MIN_SECONDS) continue;
      // Either end can be any area of its stay, as for route rules.
      if (
        move.leftAt === confirmedExit &&
        (move.fromAreaIds ?? [move.fromAreaId]).includes(route.fromAreaId) &&
        (move.toAreaIds ?? [move.toAreaId]).includes(route.toAreaId) &&
        move.leftAt < move.arrivedAt &&
        (await hasObservedPath(history, userId, move))
      )
        trips.push(move);
    }
  }
  return trips;
}
