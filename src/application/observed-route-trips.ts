import { readAreaTrips } from '@/application/read-area-trips.ts';
import type { TripHistory } from '@/domain/ports.ts';
import type { Area, AreaMove } from '@/domain/types.ts';

export type Route = Pick<AreaMove, 'fromAreaId' | 'toAreaId'>;

/**
 * A user's trips on `route` whose fixes show the whole way, for departure
 * times: only `complete` trips, so the times are travel the fixes saw rather
 * than an outage or a guess. Each is the move as the trip names it.
 *
 * @param areas The user's areas, to name stays and check round trips by.
 */
export async function observedRouteTrips(
  history: TripHistory,
  userId: string,
  route: Route,
  areas: Area[] = [],
): Promise<AreaMove[]> {
  const trips = await readAreaTrips(history, userId, areas, { route });
  return trips.flatMap((trip) =>
    trip.status === 'complete' &&
    trip.destination &&
    trip.endedAt !== null &&
    trip.endedAt > trip.startedAt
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
}
