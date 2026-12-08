import { describe, expect, test } from 'bun:test';
import { DbEventPublisher } from '@/infrastructure/events/db.event-publisher.ts';
import { mockLocationRepository } from '@/test/mocks.ts';
import type { GeofenceEvent } from '@/domain/events.ts';

describe('DbEventPublisher', () => {
  test('stores enter and exit events', async () => {
    const repo = mockLocationRepository();
    const event: GeofenceEvent = {
      _type: 'area.entered',
      userId: 'AB',
      areaId: 'home',
      lat: 1,
      lon: 2,
      tst: 3,
    };

    await new DbEventPublisher(repo).publish(event);

    expect(repo.saveAreaEvent).toHaveBeenCalledWith(event);
  });

  test('does not store area.moved events: moves are worked out from the stored ones', async () => {
    const repo = mockLocationRepository();

    await new DbEventPublisher(repo).publish({
      _type: 'area.moved',
      userId: 'AB',
      fromAreaId: 'home',
      toAreaId: 'work',
      leftAt: 1,
      arrivedAt: 2,
    });

    expect(repo.saveAreaEvent).not.toHaveBeenCalled();
  });
});
