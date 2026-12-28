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
 * `TrackedUserRepository` and the user lock with its replay state.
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
