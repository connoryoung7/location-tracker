import type {
  AreaRepository,
  UserLock,
  LocationHistoryRepository,
  Logger,
  MetricsCollector,
} from '@/domain/ports.ts';
import type { GeofenceEvent } from '@/domain/events.ts';
import { ReplayGeofence } from '@/application/replay-geofence.ts';

export async function recomputeAreaEvents(
  userId: string,
  deps: {
    userLock: UserLock;
    areaRepo: AreaRepository;
    repo: LocationHistoryRepository;
    thresholdSeconds: number;
    logger: Logger;
    metrics: MetricsCollector;
  },
) {
  const started = Date.now();
  const counts = await deps.userLock.withUserLock(userId, () => replayAreaHistory(userId, deps));
  const result = { ...counts, durationMs: Date.now() - started };
  deps.logger.info('Recomputed area events', { userId, ...result });
  deps.metrics.recordRecompute?.(result.durationMs, result.locations, result.after);
  return result;
}

export async function replayAreaHistory(
  userId: string,
  deps: {
    repo: LocationHistoryRepository;
    areaRepo: AreaRepository;
    thresholdSeconds: number;
  },
) {
  const replay = new ReplayGeofence(await deps.areaRepo.listAreas(userId), deps.thresholdSeconds);
  const events: GeofenceEvent[] = [];
  let lastEvaluatedAt: number | undefined;
  let locations = 0;
  for await (const location of deps.repo.listLocations(userId)) {
    events.push(...replay.evaluate(location));
    locations++;
    lastEvaluatedAt = location.tst;
  }
  const state = {
    ...(lastEvaluatedAt === undefined ? {} : { lastEvaluatedAt }),
    inside: [...replay.inside],
    pending: [...replay.pendingExit],
  };
  const before = await deps.repo.replaceAreaEvents(userId, events, state);
  return { locations, before, after: events.length };
}
