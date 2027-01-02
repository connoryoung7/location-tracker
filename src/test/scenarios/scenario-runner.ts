import type { RedisClient } from 'bun';
import { Database } from 'bun:sqlite';
import { handleAreaMoves } from '@/application/handle-area-moves.ts';
import { handlePayload, type Deps } from '@/application/handle-payload.ts';
import { replayAreaHistory } from '@/application/recompute-area-events.ts';
import { summarizeTimeAtPlaces } from '@/application/summarize-time-at-places.ts';
import { readAreaTrips } from '@/application/read-area-trips.ts';
import { zonedDayRange } from '@/application/zoned-day.ts';
import type { AreaMovedEvent, DomainEvent } from '@/domain/events.ts';
import type {
  EventPublisher,
  Geocoder,
  GeofenceEvaluator,
  Logger,
  MetricsCollector,
  NotificationSender,
  PayloadDecryptor,
} from '@/domain/ports.ts';
import { OwnTracksPayloadSchema } from '@/domain/schemas.ts';
import type { Area } from '@/domain/types.ts';
import { CompositeEventPublisher } from '@/infrastructure/events/composite.event-publisher.ts';
import { DbEventPublisher } from '@/infrastructure/events/db.event-publisher.ts';
import { RedisGeofenceEvaluator } from '@/infrastructure/geofence/redis.geofence-evaluator.ts';
import { runMigrations } from '@/infrastructure/persistence/migrate.ts';
import { RedisAreaProjection } from '@/repository/area-repository/redis.projection.ts';
import { SqliteAreaRepository } from '@/repository/area-repository/sqlite.repository.ts';
import { SqliteLocationRepository } from '@/repository/location-repository/sqlite.repository.ts';
import { SqliteRouteRuleRepository } from '@/repository/route-rule-repository/sqlite.repository.ts';
import { InMemoryGeofenceEvaluator } from '@/test/in-memory.geofence-evaluator.ts';
import { diffOutcome, type ScenarioDiff } from '@/test/scenarios/scenario-diff.ts';
import {
  buildScenarioDeliveries,
  formatScenarioTime,
  scenarioInstant,
  toCoordinates,
  type Scenario,
  type ScenarioBuildOptions,
  type ScenarioDelivery,
  type ScenarioOutcome,
} from '@/test/scenarios/scenario.ts';

/**
 * Which geofence evaluator ingestion uses: the live Lua script in Redis, or
 * the same rules in TypeScript (`ReplayGeofence`), which needs no services.
 */
export type ScenarioGeofence = { kind: 'replay' } | { kind: 'redis'; redis: RedisClient };

export type ScenarioRunnerOptions = {
  geofence: ScenarioGeofence;
  /** A SQLite file to keep the results in. Default: in memory. */
  dbPath?: string;
  /** The exit cushion, as `GEOFENCE_EXIT_THRESHOLD_SECONDS`. Default 60. */
  thresholdSeconds?: number;
  /**
   * Prepended to tracker IDs, so runs sharing a Redis never touch each other's
   * keys. Default: unique per run with Redis, none with replay.
   */
  tidPrefix?: string;
};

export type ScenarioRunResult = {
  scenario: string;
  seed: number;
  geofence: ScenarioGeofence['kind'];
  deliveries: number;
  actual: ScenarioOutcome;
  diff: ScenarioDiff;
  /** Errors ingestion logged. It swallows geofence failures, so they would otherwise go unseen. */
  errors: string[];
  isMatch: boolean;
};

const DEFAULT_THRESHOLD_SECONDS = 60;
/** Exits before enters, as a fix's events are applied. */
const SAME_SECOND_RANK = { 'area.exited': 0, 'area.entered': 1 } as const;

/** Runs one scenario through ingestion and compares the outcome with its expectation. */
export async function runScenario(
  scenario: Scenario,
  options: ScenarioRunnerOptions & ScenarioBuildOptions,
): Promise<ScenarioRunResult> {
  const runner = await ScenarioRunner.open(options);
  try {
    await runner.addScenario(scenario);
    const deliveries = buildScenarioDeliveries(scenario, {
      ...options,
      tidPrefix: runner.tidPrefix,
    });
    await runner.deliver(deliveries);
    const actual = await runner.outcome(scenario, options.date ?? scenario.date);
    const diff = diffOutcome(scenario.expected, actual);
    return {
      scenario: scenario.name,
      seed: options.seed ?? scenario.seed,
      geofence: options.geofence.kind,
      deliveries: deliveries.length,
      actual,
      diff,
      errors: runner.errors,
      isMatch: diff.length === 0 && runner.errors.length === 0,
    };
  } finally {
    await runner.close();
  }
}

/**
 * Ingestion wired the way `src/entrypoints/http.ts` wires it, against an
 * isolated SQLite database: `handlePayload`, the geofence, the database event
 * sink and moves between areas with route rules. Reverse geocoding,
 * notifications and Redis Pub/Sub are left out, so nothing leaves the process.
 *
 * Several scenarios can be fed through one runner, as `just demo` does; add
 * all their areas before the first delivery.
 */
export class ScenarioRunner {
  readonly errors: string[] = [];
  private moves: AreaMovedEvent[] = [];
  private areas = new Map<string, { area: Area; device: string }>();
  private deps: Deps;

  private constructor(
    private db: Database,
    private locations: SqliteLocationRepository,
    private areaRepo: SqliteAreaRepository,
    private geofence: ScenarioGeofence,
    readonly tidPrefix: string,
    thresholdSeconds: number,
  ) {
    const logger = recordingLogger(this.errors);
    const evaluator: GeofenceEvaluator =
      geofence.kind === 'redis'
        ? new RedisGeofenceEvaluator(geofence.redis, thresholdSeconds)
        : new InMemoryGeofenceEvaluator(areaRepo, thresholdSeconds);
    const capture: EventPublisher = {
      publish: (event: DomainEvent) => {
        if (event._type === 'area.moved') this.moves.push(event);
      },
    };
    const eventPublisher = new CompositeEventPublisher(
      [new DbEventPublisher(locations), capture],
      logger,
    );
    const routeRules = new SqliteRouteRuleRepository(db);
    this.deps = {
      repo: locations,
      userLock: locations,
      replayState: locations.replayState,
      logger,
      decryptor: unusedDecryptor,
      reverseGeocoder: offlineGeocoder,
      geofence: evaluator,
      eventPublisher,
      areaRepo,
      metrics: silentMetrics,
      // A late fix replays the user's stored history in order, without publishing.
      reconcile: (userId) =>
        replayAreaHistory(userId, { repo: locations, areaRepo, thresholdSeconds }),
      areaMoves: (userId, events) =>
        handleAreaMoves(userId, events, {
          areaEvents: locations,
          locations,
          areaRepo,
          routeRules,
          eventPublisher,
          notificationSender: silentNotifications,
          logger,
        }),
    };
  }

  static async open(options: ScenarioRunnerOptions): Promise<ScenarioRunner> {
    const db = new Database(options.dbPath ?? ':memory:', { create: true });
    runMigrations(db);
    const tidPrefix =
      options.tidPrefix ??
      (options.geofence.kind === 'redis' ? `sim-${crypto.randomUUID().slice(0, 8)}-` : '');
    if (options.geofence.kind === 'redis' && !tidPrefix) {
      // Cleanup removes every key for this run's users; unprefixed, they could be real ones.
      throw new Error('A run against Redis needs a tracker ID prefix');
    }
    return new ScenarioRunner(
      db,
      new SqliteLocationRepository(db),
      new SqliteAreaRepository(db),
      options.geofence,
      tidPrefix,
      options.thresholdSeconds ?? DEFAULT_THRESHOLD_SECONDS,
    );
  }

  /** Saves each device's areas, in the store and, with Redis, in the geofence index. */
  async addScenario(scenario: Scenario): Promise<void> {
    for (const device of scenario.devices) {
      for (const name of device.areas) {
        const place = scenario.places.find((candidate) => candidate.name === name);
        if (!place) throw new Error(`${scenario.name}: ${device.tid} has no place called ${name}`);
        const area: Area = {
          id: `${this.tidPrefix}${device.tid}-${slug(name)}`,
          userId: `${this.tidPrefix}${device.tid}`,
          name,
          ...toCoordinates(place.at),
          radius: place.radius,
        };
        await this.areaRepo.addArea(area);
        if (this.geofence.kind === 'redis') {
          await new RedisAreaProjection(this.geofence.redis).applyArea(area);
        }
        this.areas.set(area.id, { area, device: device.tid });
      }
    }
  }

  /** Hands each payload to ingestion, in delivery order, as `POST /pub` would. */
  async deliver(deliveries: ScenarioDelivery[]): Promise<void> {
    for (const { payload } of deliveries) {
      await handlePayload(OwnTracksPayloadSchema.parse(payload), this.deps);
    }
  }

  /** What ingestion stored and published, rendered for comparison. */
  async outcome(scenario: Scenario, date: string): Promise<ScenarioOutcome> {
    const { timeZone } = scenario;
    const deviceOrder = scenario.devices.map(({ tid }) => tid);
    const placeName = (areaId: string) => this.areas.get(areaId)?.area.name ?? areaId;
    const at = (tst: number) => formatScenarioTime(tst, date, timeZone);

    const events = [];
    const storedFixes: Record<string, number> = {};
    for (const tid of deviceOrder) {
      const userId = `${this.tidPrefix}${tid}`;
      const stored = await this.locations.listAreaEvents(userId, {
        limit: Number.MAX_SAFE_INTEGER,
      });
      events.push(...stored.map((event) => ({ tid, event })));
      let count = 0;
      for await (const _ of this.locations.listLocations(userId)) count += 1;
      storedFixes[tid] = count;
    }
    // Same-second events are listed exits first, then by place, so the order
    // doesn't depend on which evaluator emitted them.
    events.sort(
      (a, b) =>
        a.event.tst - b.event.tst ||
        deviceOrder.indexOf(a.tid) - deviceOrder.indexOf(b.tid) ||
        SAME_SECOND_RANK[a.event._type] - SAME_SECOND_RANK[b.event._type] ||
        placeName(a.event.areaId).localeCompare(placeName(b.event.areaId)),
    );
    const verb = { 'area.entered': 'entered', 'area.exited': 'exited' } as const;
    const trips: string[] = [];
    const visits: string[] = [];
    const totals: string[] = [];
    const expectedTotals = scenario.expected.totals;
    for (const tid of deviceOrder) {
      const userId = `${this.tidPrefix}${tid}`;
      const day = { ...zonedDayRange(date, timeZone), timeZone };
      // As the moves panel reads them: by arrival, with one still under way last.
      const dayTrips = await readAreaTrips(
        this.locations,
        userId,
        await this.areaRepo.listAreas(userId),
        { from: day.from, to: day.to, by: 'endedAt' },
      );
      for (const trip of dayTrips) {
        const to = trip.destination ? placeName(trip.destination.areaId) : '?';
        const arrived = trip.endedAt === null ? '' : at(trip.endedAt);
        const reasons = trip.reasons.length > 0 ? ` (${trip.reasons.join(', ')})` : '';
        trips.push(
          `${tid} ${placeName(trip.origin.areaId)} → ${to} ${at(trip.startedAt)}–${arrived} ${trip.status}${reasons}`,
        );
      }
      for (const visit of (await summarizeTimeAtPlaces(userId, day, this.locations)).visits) {
        const name = placeName(visit.areaId);
        if (visit.status === 'open') visits.push(`${tid} ${name} ${at(visit.enteredAt!)}– open`);
        else if (visit.status === 'diagnostic')
          visits.push(`${tid} ${name} –${at(visit.exitedAt!)} unmatched exit`);
        else visits.push(`${tid} ${name} ${at(visit.enteredAt!)}–${at(visit.exitedAt!)}`);
      }
      if (!expectedTotals) continue;
      const window = {
        from: scenarioInstant(date, expectedTotals.from, timeZone),
        to: scenarioInstant(date, expectedTotals.to, timeZone),
        timeZone,
      };
      const report = await summarizeTimeAtPlaces(userId, window, this.locations);
      for (const area of report.areas) {
        const overlapping = area.overlapping ? ' (overlapping)' : '';
        totals.push(
          `${tid} ${placeName(area.areaId)} ${minutes(area.seconds)}, ${arrivals(area.arrivals)}${overlapping}`,
        );
      }
      const arrived = report.days.reduce((sum, { arrivals: count }) => sum + count, 0);
      totals.push(`${tid} total ${minutes(report.totalSeconds)}, ${arrivals(arrived)}`);
    }
    return {
      areaEvents: events.map(
        ({ tid, event }) =>
          `${tid} ${verb[event._type]} ${placeName(event.areaId)} ${at(event.tst)}`,
      ),
      moves: this.moves.map(
        (move) =>
          `${move.userId.slice(this.tidPrefix.length)} ${placeName(move.fromAreaId)} → ${placeName(move.toAreaId)} ${at(move.leftAt)}–${at(move.arrivedAt)}`,
      ),
      trips,
      storedFixes,
      visits,
      totals,
    };
  }

  /** Closes the database and, with Redis, removes every key this run wrote. */
  async close(): Promise<void> {
    if (this.geofence.kind === 'redis') {
      const projection = new RedisAreaProjection(this.geofence.redis);
      const userIds = new Set([...this.areas.values()].map(({ area }) => area.userId));
      for (const userId of userIds) {
        await projection.replaceUserAreas(userId, []);
        // Every per-user key ends in `:{userId}`; the prefix makes these this run's alone.
        for (const key of await this.scanKeys(`*:${userId}`)) await this.geofence.redis.del(key);
      }
    }
    this.db.close();
  }

  private async scanKeys(pattern: string): Promise<string[]> {
    if (this.geofence.kind !== 'redis') return [];
    const keys: string[] = [];
    let cursor = '0';
    do {
      const [next, batch] = (await this.geofence.redis.send('SCAN', [
        cursor,
        'MATCH',
        pattern,
        'COUNT',
        '500',
      ])) as [string, string[]];
      keys.push(...batch);
      cursor = next;
    } while (cursor !== '0');
    return keys;
  }
}

/** `60 min`, or `60 min 30 s` when not whole minutes, so a stray second shows. */
function minutes(seconds: number): string {
  const whole = Math.floor(seconds / 60);
  return seconds % 60 ? `${whole} min ${seconds % 60} s` : `${whole} min`;
}

function arrivals(count: number): string {
  return `${count} arrival${count === 1 ? '' : 's'}`;
}

function slug(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
}

/** Keeps errors and warnings, drops the per-fix info lines. */
function recordingLogger(errors: string[]): Logger {
  const record = (message: string, data?: unknown) =>
    errors.push(data === undefined ? message : `${message} ${String(data)}`);
  return { info: () => {}, warn: record, error: record };
}

const offlineGeocoder: Geocoder = {
  reverseGeocode: async (lat, lon) => ({ lat, lon }),
};

const unusedDecryptor: PayloadDecryptor = {
  encrypt: () => {
    throw new Error('Scenarios send no encrypted payloads');
  },
  decrypt: () => {
    throw new Error('Scenarios send no encrypted payloads');
  },
};

const silentMetrics: MetricsCollector = {
  recordRequest: () => {},
  getMetricsText: async () => '',
};

const silentNotifications: NotificationSender = { sendNotification: async () => {} };
