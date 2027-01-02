import type { Scenario } from '@/test/scenarios/scenario.ts';

/**
 * Three trips whose fixes don't show the whole way (#74), so none has a
 * distance, and none is a straight-line guess:
 *
 * - Home → Work loses signal for 10 minutes on the way: `incomplete`, with a
 *   gap. The move still counts, and its time is still known from the events.
 * - Work → Shop has one fix 50 km off the route, a minute after the one
 *   before: a jump no one could make, so the route breaks there.
 * - Leaving the Shop, the phone goes quiet for the rest of the day: a trip
 *   still under way, with no destination.
 */
export const brokenRoutes: Scenario = {
  name: 'broken-routes',
  summary: 'Lost signal, a wild fix and a phone gone quiet: incomplete trips, no guessed distance',
  timeZone: 'America/Los_Angeles',
  date: '2026-06-10',
  seed: 8,
  places: [
    { name: 'Home', at: { x: 0, y: 0 }, radius: 100 },
    { name: 'Work', at: { x: 4000, y: 0 }, radius: 150 },
    { name: 'Shop', at: { x: 4000, y: 3000 }, radius: 100 },
  ],
  devices: [
    {
      tid: 'B1',
      areas: ['Home', 'Work', 'Shop'],
      timeline: [
        { kind: 'stay', place: 'Home', from: '07:30', to: '08:00' },
        { kind: 'travel', route: ['Home', 'Work'], from: '08:00', to: '08:30' },
        { kind: 'outage', from: '08:10', to: '08:20' },
        { kind: 'stay', place: 'Work', from: '08:30', to: '12:00' },
        { kind: 'travel', route: ['Work', 'Shop'], from: '12:00', to: '12:20' },
        { kind: 'fix', time: '12:10', place: { x: 54000, y: 0 } },
        { kind: 'stay', place: 'Shop', from: '12:20', to: '12:40' },
        { kind: 'travel', route: ['Shop', { x: 4000, y: 6000 }], from: '12:40', to: '13:00' },
        { kind: 'outage', from: '12:45', to: '13:00' },
      ],
    },
  ],
  expected: {
    areaEvents: [
      'B1 entered Home 07:30',
      'B1 exited Home 08:01',
      'B1 entered Work 08:30',
      'B1 exited Work 12:01',
      'B1 entered Shop 12:20',
      'B1 exited Shop 12:41',
    ],
    moves: ['B1 Home → Work 08:01–08:30', 'B1 Work → Shop 12:01–12:20'],
    trips: [
      'B1 Home → Work 08:01–08:30 incomplete (gap)',
      'B1 Work → Shop 12:01–12:20 incomplete (jump)',
      'B1 Shop → ? 12:41– incomplete (missing-destination)',
    ],
    visits: ['B1 Home 07:30–08:01', 'B1 Work 08:30–12:01', 'B1 Shop 12:20–12:41'],
  },
};
