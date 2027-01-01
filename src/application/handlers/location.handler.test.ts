import { test, expect, describe, mock } from 'bun:test';
import { handleLocation } from '@/application/handlers/location.handler.ts';
import {
  mockEventPublisher,
  mockGeocoder,
  mockGeofenceEvaluator,
  mockLocationRepository,
  mockLogger,
} from '@/test/mocks.ts';
import { buildLocationPayload } from '@/test/factories.ts';
import { LateLocationError, type GeofenceEvent } from '@/domain/events.ts';

describe('handleLocation', () => {
  test('publishes every event returned by the geofence evaluator', async () => {
    const events: GeofenceEvent[] = [
      {
        _type: 'area.entered',
        userId: 'AB',
        areaId: 'area-1',
        areaName: 'Home',
        lat: 42.3601,
        lon: -71.0589,
        tst: 1700000000,
      },
      {
        _type: 'area.exited',
        userId: 'AB',
        areaId: 'area-2',
        lat: 42.3601,
        lon: -71.0589,
        tst: 1700000000,
      },
    ];

    const repo = mockLocationRepository();
    const geofence = mockGeofenceEvaluator();
    geofence.evaluate.mockResolvedValue(events);
    const eventPublisher = mockEventPublisher();

    await handleLocation(buildLocationPayload(), {
      repo,
      logger: mockLogger(),
      reverseGeocoder: mockGeocoder(),
      geofence,
      eventPublisher,
    });

    expect(eventPublisher.publish).toHaveBeenCalledTimes(2);
    expect(eventPublisher.publish).toHaveBeenNthCalledWith(1, events[0]);
    expect(eventPublisher.publish).toHaveBeenNthCalledWith(2, events[1]);
  });

  test('saves the location even when geofence evaluation throws', async () => {
    const repo = mockLocationRepository();
    const geofence = mockGeofenceEvaluator();
    geofence.evaluate.mockRejectedValue(new Error('redis down'));
    const eventPublisher = mockEventPublisher();
    const logger = mockLogger();

    await handleLocation(buildLocationPayload(), {
      repo,
      logger,
      reverseGeocoder: mockGeocoder(),
      geofence,
      eventPublisher,
    });

    expect(repo.saveLocation).toHaveBeenCalledTimes(1);
    expect(eventPublisher.publish).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalled();
  });

  test('a repeated fix is acknowledged without being evaluated again', async () => {
    const repo = mockLocationRepository();
    repo.saveLocation.mockResolvedValue(false);
    const geofence = mockGeofenceEvaluator();
    const eventPublisher = mockEventPublisher();
    const areaMoves = mock(async () => {});

    await handleLocation(buildLocationPayload(), {
      repo,
      logger: mockLogger(),
      reverseGeocoder: mockGeocoder(),
      geofence,
      eventPublisher,
      areaMoves,
    });

    expect(repo.saveLocation).toHaveBeenCalledTimes(1);
    expect(geofence.evaluate).not.toHaveBeenCalled();
    expect(eventPublisher.publish).not.toHaveBeenCalled();
    expect(areaMoves).not.toHaveBeenCalled();
  });

  test('a repeated fix is evaluated only when the replay it follows ended before it', async () => {
    const evaluatedAfterReplayEndingAt = async (lastEvaluatedAt: number) => {
      const repo = mockLocationRepository();
      repo.saveLocation.mockResolvedValue(false);
      const geofence = { ...mockGeofenceEvaluator(), restoreState: mock(async () => {}) };
      await handleLocation(buildLocationPayload({ tst: 100 }), {
        repo,
        logger: mockLogger(),
        reverseGeocoder: mockGeocoder(),
        geofence,
        eventPublisher: mockEventPublisher(),
        replayState: {
          readReplayState: async () => ({ lastEvaluatedAt, inside: [], pending: [] }),
          clearReplayState: async () => {},
        },
      });
      expect(geofence.restoreState).toHaveBeenCalledTimes(1);
      return geofence.evaluate.mock.calls.length > 0;
    };

    // The replay already covered the fix: nothing new to evaluate.
    expect(await evaluatedAfterReplayEndingAt(100)).toBe(false);
    // The replay stopped short of it, so the stored copy was never evaluated.
    expect(await evaluatedAfterReplayEndingAt(99)).toBe(true);
  });

  test('a late fix reconciles the history instead, publishing and notifying nothing', async () => {
    const geofence = mockGeofenceEvaluator();
    geofence.evaluate.mockRejectedValue(new LateLocationError());
    const eventPublisher = mockEventPublisher();
    const logger = mockLogger();
    const reconcile = mock(async () => {});
    const areaMoves = mock(async () => {});

    await handleLocation(buildLocationPayload({ tid: 'AB' }), {
      repo: mockLocationRepository(),
      logger,
      reverseGeocoder: mockGeocoder(),
      geofence,
      eventPublisher,
      reconcile,
      areaMoves,
    });

    expect(reconcile).toHaveBeenCalledWith('AB');
    expect(eventPublisher.publish).not.toHaveBeenCalled();
    // Moves drive route rules, so no rule can fire for a reconciled fix.
    expect(areaMoves).not.toHaveBeenCalled();
    expect(logger.error).not.toHaveBeenCalled();
  });

  test('evaluates geofence with the payload tid, lon, lat, and tst', async () => {
    const geofence = mockGeofenceEvaluator();

    await handleLocation(buildLocationPayload({ tid: 'AB', lat: 1, lon: 2, tst: 3 }), {
      repo: mockLocationRepository(),
      logger: mockLogger(),
      reverseGeocoder: mockGeocoder(),
      geofence,
      eventPublisher: mockEventPublisher(),
    });

    expect(geofence.evaluate).toHaveBeenCalledWith('AB', 2, 1, 3);
  });

  test('checks moves after publishing, inside the lock, only for a fix with events', async () => {
    const event: GeofenceEvent = {
      _type: 'area.entered',
      userId: 'AB',
      areaId: 'area-1',
      lat: 1,
      lon: 2,
      tst: 3,
    };
    const geofence = mockGeofenceEvaluator();
    const eventPublisher = mockEventPublisher();
    const calls: string[] = [];
    eventPublisher.publish.mockImplementation(async () => {
      calls.push('publish');
    });
    const areaMoves = mock(async (_userId: string, _events: GeofenceEvent[]) => {
      calls.push('moves');
    });
    let isLocked = false;
    const userLock = {
      withUserLock: async <T>(_userId: string, work: () => Promise<T>) => {
        isLocked = true;
        try {
          return await work();
        } finally {
          isLocked = false;
        }
      },
    };
    const deps = {
      repo: mockLocationRepository(),
      logger: mockLogger(),
      reverseGeocoder: mockGeocoder(),
      geofence,
      eventPublisher,
      userLock,
      areaMoves: mock(async (userId: string, events: GeofenceEvent[]) => {
        expect(isLocked).toBe(true);
        await areaMoves(userId, events);
      }),
    };

    await handleLocation(buildLocationPayload({ tid: 'AB' }), deps);
    expect(deps.areaMoves).not.toHaveBeenCalled();

    geofence.evaluate.mockResolvedValue([event]);
    await handleLocation(buildLocationPayload({ tid: 'AB' }), deps);
    expect(areaMoves).toHaveBeenCalledWith('AB', [event]);
    expect(calls).toEqual(['publish', 'moves']);
  });

  test('a failed move check is logged and never fails the location', async () => {
    const geofence = mockGeofenceEvaluator();
    geofence.evaluate.mockResolvedValue([
      { _type: 'area.exited', userId: 'AB', areaId: 'area-1', lat: 1, lon: 2, tst: 3 },
    ]);
    const logger = mockLogger();

    await handleLocation(buildLocationPayload(), {
      repo: mockLocationRepository(),
      logger,
      reverseGeocoder: mockGeocoder(),
      geofence,
      eventPublisher: mockEventPublisher(),
      areaMoves: async () => {
        throw new Error('store down');
      },
    });

    expect(logger.error).toHaveBeenCalledWith(
      'Checking moves and route rules failed: Error: store down',
    );
  });
});

test('a failed geofence lock or restoration never discards a live location', async () => {
  const repo = mockLocationRepository();
  const deps = {
    repo,
    logger: mockLogger(),
    reverseGeocoder: mockGeocoder(),
    geofence: mockGeofenceEvaluator(),
    eventPublisher: mockEventPublisher(),
  };
  await handleLocation(buildLocationPayload(), {
    ...deps,
    userLock: {
      withUserLock: async () => {
        throw new Error('busy');
      },
    },
  });
  expect(repo.saveLocation).toHaveBeenCalledTimes(1);
  await handleLocation(buildLocationPayload(), {
    ...deps,
    replayState: {
      readReplayState: async () => ({ inside: [], pending: [] }),
      clearReplayState: async () => {},
    },
    geofence: {
      ...deps.geofence,
      restoreState: async () => {
        throw new Error('Redis down');
      },
    },
  });
  expect(repo.saveLocation).toHaveBeenCalledTimes(2);
});
