import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import type { GeofenceEvent } from '@/domain/events.ts';
import type { LocationPayload } from '@/domain/types.ts';
import type { RepositoryBackend, RepositoryBackendOpener } from '@/test/repository-backends.ts';
import {
  buildAddress,
  buildArea,
  buildLocationPayload,
  buildTransitionPayload,
  buildWaypointPayload,
} from '@/test/factories.ts';

const event: GeofenceEvent = {
  _type: 'area.entered',
  userId: 'u',
  areaId: 'a',
  lat: 1.5,
  lon: 2.5,
  tst: 10,
};

async function collect(points: AsyncIterable<LocationPayload>): Promise<LocationPayload[]> {
  const collected: LocationPayload[] = [];
  for await (const point of points) collected.push(point);
  return collected;
}

/**
 * What the location repositories must do, whichever store they write to:
 * `LocationRepository`, `LocationHistoryRepository`, `AreaEventRepository`,
 * `TrackedUserRepository`, `VisitRepository` and the user lock with its
 * replay state.
 */
export function describeLocationRepositoryContract(
  name: string,
  open: RepositoryBackendOpener,
): void {
  describe(`${name} location repository contract`, () => {
    let backend: RepositoryBackend;

    beforeAll(async () => {
      backend = await open();
    });
    beforeEach(async () => {
      await backend.reset();
    });
    afterAll(async () => {
      await backend.close();
    });

    describe('LocationRepository', () => {
      test('stores every payload type and answers its health check', async () => {
        await backend.locations.saveLocation(buildLocationPayload());
        await backend.locations.saveTransition(buildTransitionPayload({ tid: 'AB' }));
        await backend.locations.saveWaypoint(buildWaypointPayload());
        await backend.locations.saveAddress(42.3601, -71.0589, buildAddress());
        await backend.locations.saveAreaEvent(event);

        await backend.locations.healthCheck();
        expect(await collect(backend.locations.listLocations('AB'))).toHaveLength(1);
        expect(await backend.locations.listAreaEvents('u')).toEqual([event]);
      });
    });

    describe('fix identity', () => {
      const fix = { _type: 'location' as const, tid: 'AB', tst: 100, lat: 1, lon: 2 };

      test('a fix is stored once per tracker, time and position, and a repeat says so', async () => {
        expect(await backend.locations.saveLocation(fix)).toBe(true);
        expect(await backend.locations.saveLocation({ ...fix, acc: 5 })).toBe(false);
        // Another position in the same second is another fix.
        expect(await backend.locations.saveLocation({ ...fix, lat: 1.5 })).toBe(true);
        expect(await backend.locations.saveLocation({ ...fix, tid: 'CD' })).toBe(true);

        expect((await collect(backend.locations.listLocations('AB'))).map((p) => p.lat)).toEqual([
          1, 1.5,
        ]);
      });

      test('an area event is stored once per user, area, type and time', async () => {
        await backend.locations.saveAreaEvent(event);
        await backend.locations.saveAreaEvent({ ...event, lat: 9, areaName: 'Home' });
        await backend.locations.saveAreaEvent({ ...event, _type: 'area.exited' });
        await backend.locations.saveAreaEvent({ ...event, areaId: 'b' });

        expect(await backend.locations.listAreaEvents('u')).toHaveLength(3);
      });
    });

    describe('LocationHistoryRepository', () => {
      test('history carries GPS accuracy only when the device reported it', async () => {
        await backend.locations.saveLocation({
          _type: 'location',
          tid: 'u',
          tst: 1,
          lat: 0,
          lon: 0,
          acc: 12,
        });
        await backend.locations.saveLocation({
          _type: 'location',
          tid: 'u',
          tst: 2,
          lat: 0,
          lon: 0,
        });

        expect(await collect(backend.locations.listLocations('u'))).toEqual([
          { _type: 'location', tid: 'u', tst: 1, lat: 0, lon: 0, acc: 12 },
          { _type: 'location', tid: 'u', tst: 2, lat: 0, lon: 0 },
        ]);
      });

      test('history is in time order, ties in arrival order, for one user and an inclusive range', async () => {
        for (const [tid, tst, lon] of [
          ['u', 20, 1],
          ['u', 10, 2],
          ['u', 10, 3],
          ['u', 5, 4],
          ['v', 10, 5],
        ] as const) {
          await backend.locations.saveLocation({ _type: 'location', tid, tst, lon, lat: 0 });
        }
        const lons = async (range?: { from?: number; to?: number }) =>
          (await collect(backend.locations.listLocations('u', range))).map(({ lon }) => lon);

        expect(await lons()).toEqual([4, 2, 3, 1]);
        expect(await lons({ to: 10 })).toEqual([4, 2, 3]);
        expect(await lons({ from: 10 })).toEqual([2, 3, 1]);
        expect(await lons({ from: 10, to: 10 })).toEqual([2, 3]);
        expect(await collect(backend.locations.listLocations('nobody'))).toEqual([]);
      });

      test('history longer than one batch comes whole, in order, from a range that starts part-way', async () => {
        // Three fixes a second for 1,000 seconds, so batches end mid-second.
        const count = 3_000;
        for (let index = 0; index < count; index += 1) {
          await backend.locations.saveLocation({
            _type: 'location',
            tid: 'u',
            tst: 1 + Math.floor(index / 3),
            lat: 0,
            lon: index,
          });
        }
        const lons = async (range?: { from?: number; to?: number }) =>
          (await collect(backend.locations.listLocations('u', range))).map(({ lon }) => lon);

        expect(await lons()).toEqual(Array.from({ length: count }, (_, index) => index));
        expect(await lons({ from: 101, to: 900 })).toEqual(
          Array.from({ length: (900 - 101 + 1) * 3 }, (_, index) => 300 + index),
        );
      });

      test('a read stopped part-way leaves the next one whole', async () => {
        for (const tst of [1, 2, 3]) {
          await backend.locations.saveLocation({
            _type: 'location',
            tid: 'u',
            tst,
            lat: 0,
            lon: 0,
          });
        }
        // As a reader does when the first fix already answers its question.
        for await (const _ of backend.locations.listLocations('u')) break;

        expect((await collect(backend.locations.listLocations('u'))).map(({ tst }) => tst)).toEqual(
          [1, 2, 3],
        );
      });

      test("replacing events swaps one user's events, reports how many it removed, and is atomic", async () => {
        await backend.locations.saveAreaEvent({ ...event, userId: 'v' });

        expect(await backend.locations.replaceAreaEvents('u', [event])).toBe(0);
        expect(await backend.locations.replaceAreaEvents('u', [event])).toBe(1);
        // An event for another user fails the whole replacement.
        await expect(
          backend.locations.replaceAreaEvents('u', [
            { ...event, tst: 20 },
            { ...event, userId: 'v' },
          ]),
        ).rejects.toThrow();

        expect(await backend.locations.listAreaEvents('u')).toEqual([event]);
        expect(await backend.locations.listAreaEvents('v')).toEqual([{ ...event, userId: 'v' }]);
      });
    });

    describe('AreaEventRepository', () => {
      test("lists one user's area events newest first, up to the limit", async () => {
        await backend.locations.saveAreaEvent(event);
        await backend.locations.saveAreaEvent({
          ...event,
          _type: 'area.exited',
          areaName: 'Home',
          tst: 30,
        });
        await backend.locations.saveAreaEvent({ ...event, tst: 20 });
        await backend.locations.saveAreaEvent({ ...event, userId: 'v', tst: 40 });

        expect(await backend.locations.listAreaEvents('u', { limit: 2 })).toEqual([
          { ...event, _type: 'area.exited', areaName: 'Home', tst: 30 },
          { ...event, tst: 20 },
        ]);
        expect(await backend.locations.listAreaEvents('u')).toHaveLength(3);
        expect(await backend.locations.listAreaEvents('nobody')).toEqual([]);
        // Strictly before: the event at 20 itself is left out.
        expect(await backend.locations.listAreaEvents('u', { before: 20 })).toEqual([event]);
      });
    });

    describe('VisitRepository', () => {
      const saveEvent = (tst: number, overrides: Partial<GeofenceEvent> = {}) =>
        backend.locations.saveAreaEvent({ ...event, tst, ...overrides });
      const streamed = async (userId: string, from?: number, to?: number) => {
        const events = [];
        for await (const streamedEvent of backend.locations.streamAreaEvents(userId, from, to))
          events.push(streamedEvent);
        return events;
      };

      test("streams one user's area events in [from, to), by time and then arrival, with their IDs", async () => {
        await saveEvent(30);
        await saveEvent(10, { areaId: 'b' });
        await saveEvent(10);
        await saveEvent(20, { _type: 'area.exited' });
        await saveEvent(15, { userId: 'v' });

        const all = await streamed('u');
        expect(all.map(({ tst, areaId }) => `${tst}${areaId}`)).toEqual([
          '10b',
          '10a',
          '20a',
          '30a',
        ]);
        expect(new Set(all.map(({ id }) => id)).size).toBe(4);
        expect(all[0]).toMatchObject({ ...event, areaId: 'b', id: expect.any(Number) });
        // From is inclusive, to exclusive.
        expect((await streamed('u', 10, 30)).map(({ tst }) => tst)).toEqual([10, 10, 20]);
        expect(await streamed('u', 31)).toEqual([]);
        expect(await streamed('nobody')).toEqual([]);
      });

      test('streams more events than one page holds without losing or repeating any', async () => {
        const count = 1200;
        await backend.locations.withUserLock('u', async () => {
          await backend.locations.replaceAreaEvents(
            'u',
            Array.from({ length: count }, (_, i) => ({
              ...event,
              tst: 1 + Math.floor(i / 2),
              areaId: `a${i % 2}`,
            })),
            { inside: [], pending: [] },
          );
        });

        const all = await streamed('u');
        expect(all).toHaveLength(count);
        expect(new Set(all.map(({ id }) => id)).size).toBe(count);
        expect(all.map(({ tst }) => tst)).toEqual(
          all.map(({ tst }) => tst).toSorted((a, b) => a - b),
        );
      });

      test('coverage gives the first and last fix overall and within [from, to)', async () => {
        for (const tst of [5, 20, 30, 50]) {
          await backend.locations.saveLocation({
            _type: 'location',
            tid: 'AB',
            tst,
            lat: 0,
            lon: 0,
          });
        }
        await backend.locations.saveLocation({
          _type: 'location',
          tid: 'CD',
          tst: 1,
          lat: 0,
          lon: 0,
        });

        expect(await backend.locations.observationCoverage('AB', 20, 50)).toEqual({
          earliest: 5,
          latest: 50,
          first: 20,
          last: 30,
        });
        expect(await backend.locations.observationCoverage('AB', 31, 50)).toEqual({
          earliest: 5,
          latest: 50,
          first: null,
          last: null,
        });
        expect(await backend.locations.observationCoverage('nobody', 0, 100)).toEqual({
          earliest: null,
          latest: null,
          first: null,
          last: null,
        });
      });
    });

    describe('UserLock and replay state', () => {
      const state = { inside: ['a'], pending: [['a', 10] as [string, number]] };

      test('replay state rolls back with the events when the work fails, and commits with them otherwise', async () => {
        await backend.locations.saveAreaEvent(event);

        await expect(
          backend.locations.withUserLock('u', async () => {
            await backend.locations.replaceAreaEvents('u', [{ ...event, tst: 20 }], state);
            throw new Error('interrupted');
          }),
        ).rejects.toThrow('interrupted');
        expect(await backend.locations.listAreaEvents('u')).toEqual([event]);
        expect(await backend.locations.replayState.readReplayState('u')).toBeUndefined();

        await backend.locations.withUserLock('u', async () => {
          await backend.locations.replaceAreaEvents('u', [{ ...event, tst: 20 }], state);
        });
        expect(await backend.locations.listAreaEvents('u')).toEqual([{ ...event, tst: 20 }]);
        expect(await backend.locations.replayState.readReplayState('u')).toEqual(state);

        await backend.locations.replayState.clearReplayState('u');
        expect(await backend.locations.replayState.readReplayState('u')).toBeUndefined();
      });

      test('the lock returns what its work returns', async () => {
        expect(await backend.locations.withUserLock('u', async () => 42)).toBe(42);
      });
    });

    describe('TrackedUserRepository', () => {
      test('user options include trackers without areas and area owners without locations, once each', async () => {
        expect(await backend.locations.listUserIds()).toEqual([]);

        await backend.locations.saveLocation({
          _type: 'location',
          tid: 'AB',
          tst: 1,
          lat: 0,
          lon: 0,
        });
        await backend.locations.saveLocation({
          _type: 'location',
          tid: 'AB',
          tst: 2,
          lat: 0,
          lon: 0,
        });
        await backend.areas.addArea(buildArea({ id: 'a', userId: 'CD' }));

        expect(await backend.locations.listUserIds()).toEqual(['AB', 'CD']);
      });
    });
  });
}
