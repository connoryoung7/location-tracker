import type { Scenario } from '@/test/scenarios/scenario.ts';

/**
 * Three times out of Home and back (#73). A round trip counts when it lasts
 * longer than five minutes, or when a fix on the way is more than 100 m past
 * the edge even allowing for its accuracy:
 *
 * - A 20-minute walk around the block counts on time.
 * - A 4-minute drive 1 km down the road counts on distance: it is back
 *   3 minutes after the exit was confirmed, but a fix on the way is 560 m out.
 * - Stepping out to the street for 4 minutes, 50 m past the edge, counts as
 *   neither, so it is no trip. The geofence still sees an exit, so it splits
 *   the visit, as drift over the edge does (#79).
 */
export const roundTrips: Scenario = {
  name: 'round-trips',
  summary: 'Out of Home and back: a walk, a quick drive and a step outside',
  timeZone: 'America/Los_Angeles',
  date: '2026-06-10',
  seed: 7,
  places: [{ name: 'Home', at: { x: 0, y: 0 }, radius: 100 }],
  devices: [
    {
      tid: 'W1',
      areas: ['Home'],
      timeline: [
        { kind: 'stay', place: 'Home', from: '08:00', to: '08:30' },
        {
          kind: 'travel',
          route: ['Home', { x: 400, y: 0 }, { x: 400, y: 400 }, { x: 0, y: 400 }, 'Home'],
          from: '08:30',
          to: '08:50',
        },
        { kind: 'stay', place: 'Home', from: '08:50', to: '10:00' },
        { kind: 'travel', route: ['Home', { x: 1000, y: 0 }, 'Home'], from: '10:00', to: '10:04' },
        { kind: 'stay', place: 'Home', from: '10:04', to: '11:00' },
        { kind: 'stay', place: { x: 150, y: 0 }, from: '11:00', to: '11:04' },
        { kind: 'stay', place: 'Home', from: '11:04', to: '12:00' },
      ],
    },
  ],
  expected: {
    areaEvents: [
      'W1 entered Home 08:00',
      'W1 exited Home 08:31',
      'W1 entered Home 08:50',
      'W1 exited Home 10:01',
      'W1 entered Home 10:04',
      'W1 exited Home 11:01',
      'W1 entered Home 11:04',
    ],
    moves: ['W1 Home → Home 08:31–08:50', 'W1 Home → Home 10:01–10:04'],
    trips: ['W1 Home → Home 08:31–08:50 complete', 'W1 Home → Home 10:01–10:04 complete'],
    visits: [
      'W1 Home 08:00–08:31',
      'W1 Home 08:50–10:01',
      'W1 Home 10:04–11:01',
      'W1 Home 11:04– open',
    ],
  },
};
