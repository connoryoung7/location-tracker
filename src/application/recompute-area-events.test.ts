import { handleLocation } from '@/application/handlers/location.handler.ts';
import { expect, test } from 'bun:test';
import type { GeofenceEvent } from '@/domain/events.ts';
import { RedisClient } from 'bun';
import { Database } from 'bun:sqlite';
import { ReplayGeofence } from '@/application/replay-geofence.ts';
import { recomputeAreaEvents, replayAreaHistory } from '@/application/recompute-area-events.ts';
import { runMigrations } from '@/infrastructure/persistence/migrate.ts';
import { SqliteLocationRepository } from '@/repository/location-repository/sqlite.repository.ts';
import { RedisGeofenceEvaluator } from '@/infrastructure/geofence/redis.geofence-evaluator.ts';
import { RedisAreaProjection } from '@/repository/area-repository/redis.projection.ts';
import {
  mockGeocoder,
  mockAreaRepository,
  mockLogger,
  mockMetricsCollector,
} from '@/test/mocks.ts';
import { redisTestUrl } from '@/test/services.ts';

test.skipIf(!redisTestUrl)(
  'recompute is repeatable, preserves pending exits and isolates other users',
  async () => {
    const redis = new RedisClient(redisTestUrl!);
    const db = new Database(':memory:');
    runMigrations(db);
    const repo = new SqliteLocationRepository(db);
    const userId = crypto.randomUUID();
    const area = { id: 'home', userId, name: 'Home', lat: 0, lon: 0, radius: 100 };
    const areaRepo = mockAreaRepository();
    areaRepo.listAreas.mockResolvedValue([area]);
    const projection = new RedisAreaProjection(redis);
    try {
      await projection.applyArea(area);
      for (const [tst, lon] of [
        [1, 0],
        [10, 1],
      ])
        repo.saveLocation({ _type: 'location', tid: userId, lat: 0, lon: lon!, tst: tst! });
      repo.saveAreaEvent({
        _type: 'area.entered',
        userId: 'other',
        areaId: 'x',
        lat: 0,
        lon: 0,
        tst: 1,
      });
      const evaluator = new RedisGeofenceEvaluator(redis, 30);
      const replay = new ReplayGeofence([area], 30);
      for (const [tst, lon] of [
        [1, 0],
        [10, 1],
        [39, 1],
        [40, 1],
        [50, 0],
        [60, 1],
        [70, 0],
      ]) {
        const point = { _type: 'location' as const, tid: userId, lat: 0, lon: lon!, tst: tst! };
        expect(await evaluator.evaluate(userId, point.lon, point.lat, point.tst)).toEqual(
          replay.evaluate(point),
        );
      }
      const deps = {
        userLock: repo,
        repo,
        areaRepo,
        thresholdSeconds: 30,
        logger: mockLogger(),
        metrics: mockMetricsCollector(),
      };
      expect(await recomputeAreaEvents(userId, deps)).toMatchObject({
        locations: 2,
        before: 0,
        after: 1,
      });
      expect(await recomputeAreaEvents(userId, deps)).toMatchObject({ before: 1, after: 1 });
      expect(db.query('SELECT * FROM area_events').all()).toHaveLength(2);
      const live = new RedisGeofenceEvaluator(redis, 30);
      const state = await repo.replayState.readReplayState(userId);
      await live.restoreState(userId, state!);
      expect(await live.evaluate(userId, 1, 0, 39)).toEqual([]);
      expect((await live.evaluate(userId, 1, 0, 40))[0]?._type).toBe('area.exited');
    } finally {
      await projection.removeArea(userId, area.id);
      redis.close();
      db.close();
    }
  },
);

test.skipIf(!redisTestUrl)(
  'replay matches Lua across overlapping areas and simultaneous enters/exits',
  async () => {
    const redis = new RedisClient(redisTestUrl!);
    const userId = crypto.randomUUID();
    const areas = [0, 0.001, 0.01].map((lon, i) => ({
      id: String(i),
      userId,
      name: String(i),
      lat: 0,
      lon,
      radius: 150,
    }));
    const projection = new RedisAreaProjection(redis);
    try {
      for (const area of areas) await projection.applyArea(area);
      const lua = new RedisGeofenceEvaluator(redis, 30);
      const replay = new ReplayGeofence(areas, 30);
      const sort = (events: GeofenceEvent[]) =>
        events.sort((a, b) => `${a._type}:${a.areaId}`.localeCompare(`${b._type}:${b.areaId}`));
      for (const [tst, lon] of [
        [1, 0],
        [10, 0.01],
        [40, 0.01],
        [50, 0],
        [80, 0],
      ]) {
        expect(sort(await lua.evaluate(userId, lon!, 0, tst!))).toEqual(
          sort(replay.evaluate({ _type: 'location', tid: userId, lat: 0, lon: lon!, tst: tst! })),
        );
      }
    } finally {
      for (const area of areas) await projection.removeArea(userId, area.id);
      redis.close();
    }
  },
);

test.skipIf(!redisTestUrl)(
  'shuffled and redelivered reference fixes converge to ordered replay',
  async () => {
    const redis = new RedisClient(redisTestUrl!);
    const db = new Database(':memory:');
    runMigrations(db);
    const repo = new SqliteLocationRepository(db);
    const projection = new RedisAreaProjection(redis);
    const geofence = new RedisGeofenceEvaluator(redis, 0);
    try {
      for (let seed = 1; seed <= 20; seed++) {
        const userId = crypto.randomUUID();
        const areas = ['Home', 'Courts'].map((name, i) => ({
          id: name,
          name,
          userId,
          lat: 0,
          lon: i,
          radius: 100,
        }));
        const areaRepo = mockAreaRepository();
        areaRepo.listAreas.mockResolvedValue(areas);
        for (const area of areas) await projection.applyArea(area);
        const fixes = [
          [420, 0],
          [479, 2],
          [480, 2],
          [500, 1],
          [501, 1],
          [619, 2],
          [620, 2],
          [645, 0],
        ].map(([minute, lon]) => ({
          _type: 'location' as const,
          tid: userId,
          lat: 0,
          lon: lon!,
          tst: minute! * 60,
        }));
        const replay = new ReplayGeofence(areas, 0);
        const expected = fixes.flatMap((f) => replay.evaluate(f)).reverse();
        const delivery = [...fixes, ...fixes];
        let random = seed;
        for (let i = delivery.length - 1; i > 0; i--) {
          random = (Math.imul(random, 1664525) + 1013904223) >>> 0;
          const j = random % (i + 1);
          [delivery[i], delivery[j]] = [delivery[j]!, delivery[i]!];
        }
        for (const fix of delivery)
          await handleLocation(fix, {
            repo,
            userLock: repo,
            replayState: repo.replayState,
            geofence,
            logger: mockLogger(),
            reverseGeocoder: mockGeocoder(),
            eventPublisher: {
              publish: async (event) => {
                if (event._type === 'area.entered' || event._type === 'area.exited')
                  repo.saveAreaEvent(event);
              },
            },
            reconcile: (id) => replayAreaHistory(id, { repo, areaRepo, thresholdSeconds: 0 }),
          });
        expect(await repo.listAreaEvents(userId)).toEqual(expected);
        expect(await Array.fromAsync(repo.listLocations(userId))).toHaveLength(fixes.length);
      }
    } finally {
      db.close();
      redis.close();
    }
  },
);
