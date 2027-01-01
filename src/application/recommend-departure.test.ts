import { expect, test } from 'bun:test';
import { evaluateDepartures, recommendDeparture } from '@/application/recommend-departure.ts';
import { observedRouteTrips } from '@/application/observed-route-trips.ts';
import type { AreaMove } from '@/domain/types.ts';
import type { GeofenceEvent } from '@/domain/events.ts';

const monday = Date.parse('2026-01-05T00:00:00-05:00') / 1000;
const zone = 'America/New_York';
function trip(week: number, minute: number, duration: number): AreaMove {
  const leftAt = monday + week * 7 * 86400 + minute * 60;
  return { fromAreaId: 'home', toAreaId: 'work', leftAt, arrivedAt: leftAt + duration * 60 };
}
test('rush hour misses the deadline while the prior window reaches it', () => {
  const history = Array.from({ length: 5 }, (_, week) => [
    trip(week, 475, 20),
    trip(week, 485, 50),
  ]).flat();
  expect(recommendDeparture(history, zone, 'Mon', 515).recommendation).toMatchObject({
    departureWindow: '07:30–08:00',
    departAt: '07:59',
    count: 5,
    medianSeconds: 1200,
    basis: 'median',
  });
  expect(recommendDeparture(history, zone, 'Tue', 515).recommendation).toBeNull();
  expect(recommendDeparture(history.slice(0, 8), zone, 'Mon', 515).recommendation).toBeNull();
  expect(recommendDeparture(history, zone, 'Mon', 450).recommendation).toBeNull();
});
test('held-out median absolute error uses only trips completed before cutoff', () => {
  const history = [18, 19, 20, 21, 22].map((d, i) => trip(i, 475, d));
  const cutoff = trip(5, 475, 0).leftAt;
  history.push(
    { ...trip(4, 475, 1), arrivedAt: cutoff },
    trip(5, 475, 23),
    trip(6, 475, 27),
    trip(6, 505, 15),
  );
  // Predictions 20 min; errors 3 and 7 min. The unseen 08:00 window is unscored.
  expect(evaluateDepartures(history, zone, cutoff)).toEqual({
    cutoff,
    trainingTrips: 5,
    heldOutTrips: 3,
    scoredTrips: 2,
    medianAbsoluteErrorSeconds: 300,
  });
});
test('twenty samples enable the p90 budget for recommendation and evaluation', () => {
  const history = Array.from({ length: 20 }, (_, i) => trip(0, 480 + i, i < 17 ? 10 : 30));
  expect(recommendDeparture(history, zone, 'Mon', 525).recommendation).toMatchObject({
    departAt: '08:15',
    basis: '90th percentile',
    p90Seconds: 1800,
  });
  const heldOut = trip(1, 485, 35);
  expect(
    evaluateDepartures([...history, heldOut], zone, heldOut.leftAt).medianAbsoluteErrorSeconds,
  ).toBe(300);
});
test('the history reader excludes sparse GPS coverage, event-only moves and reverse travel', async () => {
  const events: GeofenceEvent[] = [];
  const fixes: number[] = [];
  for (const start of [100, 2000, 4000]) {
    for (const [areaId, type, offset] of [
      ['home', 'area.entered', 0],
      ['home', 'area.exited', 10],
      ['work', 'area.entered', 610],
      ['work', 'area.exited', 620],
    ] as const)
      events.push({ userId: 'u', lat: 0, lon: 0, tst: start + offset, _type: type, areaId });
  }
  fixes.push(110, 410, 710, 2010, 2011, 2610);
  const trips = await observedRouteTrips(
    {
      async *streamAreaEvents() {
        for (const [id, event] of events.entries()) yield { ...event, id };
      },
      async *listLocations(tid, range) {
        for (const tst of fixes)
          if (tst >= range!.from! && tst <= range!.to!)
            yield { _type: 'location', tid, tst, lat: 0, lon: 0 };
      },
    },
    'u',
    { fromAreaId: 'home', toAreaId: 'work' },
  );
  expect(trips).toMatchObject([
    { fromAreaId: 'home', toAreaId: 'work', leftAt: 110, arrivedAt: 710 },
  ]);
});

test('the history reader finds a route from an area around the one the trip is named after', async () => {
  // Home inside the Neighbourhood: the trip leaves both, so either can start a route.
  const events: GeofenceEvent[] = (
    [
      ['neighbourhood', 'area.entered', 0],
      ['home', 'area.entered', 50],
      ['home', 'area.exited', 100],
      ['neighbourhood', 'area.exited', 110],
      ['work', 'area.entered', 710],
    ] as const
  ).map(([areaId, _type, tst]) => ({ userId: 'u', lat: 0, lon: 0, tst, _type, areaId }));
  const history = {
    async *streamAreaEvents() {
      for (const [id, event] of events.entries()) yield { ...event, id };
    },
    async *listLocations(tid: string, range?: { from?: number; to?: number }) {
      for (const tst of [110, 410, 710])
        if (tst >= range!.from! && tst <= range!.to!)
          yield { _type: 'location' as const, tid, tst, lat: 0, lon: 0 };
    },
  };

  expect(
    await observedRouteTrips(history, 'u', { fromAreaId: 'neighbourhood', toAreaId: 'work' }),
  ).toMatchObject([{ fromAreaId: 'home', toAreaId: 'work', leftAt: 110, arrivedAt: 710 }]);
  // Home itself was left at 100, not when the trip set off.
  expect(await observedRouteTrips(history, 'u', { fromAreaId: 'home', toAreaId: 'work' })).toEqual(
    [],
  );
});
test('an overnight window on the previous weekday can meet an early target', () => {
  const history = Array.from({ length: 5 }, (_, week) => trip(week, 23 * 60 + 48, 20));
  expect(recommendDeparture(history, zone, 'Tue', 10).recommendation).toMatchObject({
    weekday: 'Mon',
    departAt: '23:50',
  });
});
