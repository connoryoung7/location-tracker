import { replayAreaHistory } from '@/application/recompute-area-events.ts';
import { SQL } from 'bun';
import { Database } from 'bun:sqlite';

import { loadConfig } from '@/config.ts';
import { createHttpServer } from '@/infrastructure/http/server.ts';
import { LibsodiumDecryptor } from '@/infrastructure/crypto/libsodium.decryptor.ts';
import { PinoLogger } from '@/infrastructure/logging/pino.logger.ts';
import { runMigrations } from '@/infrastructure/persistence/migrate.ts';
import { SqliteLocationRepository } from '@/repository/location-repository/sqlite.repository';
import { PostgresLocationRepository } from '@/repository/location-repository/postgres.repository';
import { NominatimGeocoder } from '@/infrastructure/geocoder/nominatim.geocoder';
import { PrometheusMetricsCollector } from '@/infrastructure/metrics/prometheus.metrics';
import { CoordinatePrecision } from '@/domain/types';
import type { Deps } from '@/application/handle-payload.ts';
import { createRedisClient, waitForRedis } from '@/infrastructure/redis/client.ts';
import { createAreaRepository } from '@/repository/area-repository/create-area-repository.ts';
import { RedisGeofenceEvaluator } from '@/infrastructure/geofence/redis.geofence-evaluator.ts';
import { RedisEventPublisher } from '@/infrastructure/events/redis.event-publisher.ts';
import { DbEventPublisher } from '@/infrastructure/events/db.event-publisher.ts';
import { NotificationEventPublisher } from '@/infrastructure/events/notification.event-publisher.ts';
import { CompositeEventPublisher } from '@/infrastructure/events/composite.event-publisher.ts';
import { LogNotificationSender } from '@/infrastructure/notifications/log.notification-sender.ts';
import { NtfyNotificationSender } from '@/infrastructure/notifications/ntfy.notification-sender.ts';
import { handleAreaMoves } from '@/application/handle-area-moves.ts';
import type {
  AreaEventRepository,
  LocationHistoryRepository,
  AreaRepository,
  EventPublisher,
  LocationRepository,
  NotificationSender,
} from '@/domain/ports.ts';
import type { AreaStore } from '@/repository/area-repository/create-area-repository.ts';
import { createRouteRuleRepository } from '@/repository/route-rule-repository/create-route-rule-repository.ts';
import type { SyncingAreaRepository } from '@/repository/area-repository/syncing.repository.ts';

const config = loadConfig();
const logger = new PinoLogger();
const reverseGeocoder = new NominatimGeocoder(CoordinatePrecision.Building);
const metrics = new PrometheusMetricsCollector();

const decryptor = await LibsodiumDecryptor.create(
  Buffer.from(btoa(config.encryptionKey), 'base64'),
);

const redis = createRedisClient(config.redisUrl);
const geofence = new RedisGeofenceEvaluator(redis, config.geofenceExitThresholdSeconds);
// Every enter and exit is only logged; route rules push to ntfy when it is set up.
const notificationSender = new LogNotificationSender(logger);
const routeRuleNotificationSender: NotificationSender = config.ntfy
  ? new NtfyNotificationSender(config.ntfy, logger)
  : notificationSender;
logger.info(
  config.ntfy
    ? `Route rule notifications push to ntfy at ${new URL(config.ntfy.url).origin}`
    : 'Route rule notifications are only logged; set NTFY_TOPIC to push them to ntfy',
);

function buildEventPublisher(repo: LocationRepository) {
  return new CompositeEventPublisher(
    [
      new RedisEventPublisher(redis),
      new DbEventPublisher(repo),
      new NotificationEventPublisher(notificationSender),
    ],
    logger,
  );
}

/** Works out each fix's moves between areas and checks the user's route rules. */
function buildAreaMoves(
  store: AreaStore,
  areaEvents: AreaEventRepository & Pick<LocationHistoryRepository, 'listLocations'>,
  areaRepo: AreaRepository,
  eventPublisher: EventPublisher,
): Deps['areaMoves'] {
  const routeRules = createRouteRuleRepository(store);
  return (userId, events) =>
    handleAreaMoves(userId, events, {
      areaEvents,
      locations: areaEvents,
      areaRepo,
      routeRules,
      eventPublisher,
      notificationSender: routeRuleNotificationSender,
      logger,
    });
}

let deps: Deps;
let areaRepo: SyncingAreaRepository;

if (config.postgresPassword !== undefined) {
  logger.info(
    `Using Postgres database at ${config.postgresHost}:${config.postgresPort}/${config.postgresDb}`,
  );
  const sql = new SQL({
    hostname: config.postgresHost,
    port: config.postgresPort,
    database: config.postgresDb,
    username: config.postgresUser,
    password: config.postgresPassword,
  });
  const repo = new PostgresLocationRepository(sql);
  await repo.migrate();
  // Reuses the connection above rather than opening a second pool.
  const store: AreaStore = { kind: 'postgres', sql };
  areaRepo = createAreaRepository(store, redis, logger);
  const eventPublisher = buildEventPublisher(repo);
  deps = {
    repo,
    userLock: repo,
    reconcile: (userId) =>
      replayAreaHistory(userId, {
        repo,
        areaRepo,
        thresholdSeconds: config.geofenceExitThresholdSeconds,
      }),
    replayState: repo.replayState,
    logger,
    decryptor,
    reverseGeocoder,
    geofence,
    eventPublisher,
    areaRepo,
    metrics,
    areaMoves: buildAreaMoves(store, repo, areaRepo, eventPublisher),
  };
} else {
  const db = new Database(config.dbPath, { create: true });
  runMigrations(db);
  const repo = new SqliteLocationRepository(db);
  const store: AreaStore = { kind: 'sqlite', db };
  areaRepo = createAreaRepository(store, redis, logger);
  const eventPublisher = buildEventPublisher(repo);
  deps = {
    repo,
    userLock: repo,
    reconcile: (userId) =>
      replayAreaHistory(userId, {
        repo,
        areaRepo,
        thresholdSeconds: config.geofenceExitThresholdSeconds,
      }),
    replayState: repo.replayState,
    logger,
    decryptor,
    reverseGeocoder,
    geofence,
    eventPublisher,
    areaRepo,
    metrics,
    areaMoves: buildAreaMoves(store, repo, areaRepo, eventPublisher),
  };
}

// Keeps the geofence index in step with the area store. Not fatal -- ingestion
// must keep accepting locations even when the projection cannot be rebuilt.
if (await waitForRedis(redis)) {
  await areaRepo.initialize().catch((error: unknown) => {
    logger.error(`Failed to initialize the area projection: ${error}`);
    areaRepo.initializeInBackground();
  });
} else {
  logger.warn('Redis not reachable at startup; geofencing is degraded until it returns');
  areaRepo.initializeInBackground();
}
// Heals any user whose index write failed, so geofencing recovers here too.
areaRepo.startRepairing();

const app = createHttpServer(deps);

app.listen(config.port, () => {
  logger.info(`HTTP server running on http://localhost:${config.port}`);
});
