import { LateLocationError, type GeofenceEvent } from '@/domain/events.ts';
import type { LocationPayload } from '@/domain/types.ts';
import type {
  EventPublisher,
  UserLock,
  ReplayStateRepository,
  Geocoder,
  GeofenceEvaluator,
  LocationRepository,
  Logger,
} from '@/domain/ports.ts';

export async function handleLocation(
  payload: LocationPayload,
  deps: {
    repo: LocationRepository;
    userLock?: UserLock;
    reconcile?: (userId: string) => Promise<unknown>;
    replayState?: ReplayStateRepository;
    logger: Logger;
    reverseGeocoder: Geocoder;
    geofence: GeofenceEvaluator;
    eventPublisher: EventPublisher;
    /**
     * Works out the moves between areas a fix's events complete and checks the
     * user's route rules against them. Called inside the user's lock, after
     * the events are published, and only for a fix that has events.
     */
    areaMoves?: (userId: string, events: GeofenceEvent[]) => Promise<unknown>;
  },
): Promise<void> {
  const isDuplicate = (await deps.repo.saveLocation(payload)) === false;
  deps.logger.info(`Location received for tid=${payload.tid}`);
  deps.reverseGeocoder
    .reverseGeocode(payload.lat, payload.lon)
    .then(async (result) => {
      if (result.address) {
        deps.logger.info(`Address: ${result.address.displayName}`);
        await deps.repo.saveAddress(result.lat, result.lon, result.address);
      }
    })
    .catch((err) => {
      deps.logger.error(`Reverse geocode failed: ${err}`);
    });

  const ingest = async () => {
    try {
      let needsEvaluation = !isDuplicate;
      if (deps.replayState) {
        const state = await deps.replayState.readReplayState(payload.tid);
        if (state) {
          if (!deps.geofence.restoreState)
            throw new Error('Geofence state restoration is unavailable');
          await deps.geofence.restoreState(payload.tid, state);
          await deps.replayState.clearReplayState(payload.tid);
          needsEvaluation = !isDuplicate || payload.tst > (state.lastEvaluatedAt ?? -1);
        }
      }
      if (!needsEvaluation) return;
      const events = await deps.geofence.evaluate(
        payload.tid,
        payload.lon,
        payload.lat,
        payload.tst,
      );
      for (const event of events) {
        await deps.eventPublisher.publish(event);
      }
      if (events.length === 0 || !deps.areaMoves) return;
      try {
        await deps.areaMoves(payload.tid, events);
      } catch (err) {
        deps.logger.error(`Checking moves and route rules failed: ${err}`);
      }
    } catch (err) {
      if (err instanceof LateLocationError && deps.reconcile) {
        await deps.reconcile(payload.tid);
        return;
      }
      deps.logger.error(`Geofence evaluation failed: ${err}`);
    }
  };
  try {
    if (deps.userLock) await deps.userLock.withUserLock(payload.tid, ingest);
    else await ingest();
  } catch (error) {
    deps.logger.error('Geofence work deferred; location is persisted', error);
  }
}
