import type { Scenario } from '@/test/scenarios/scenario.ts';

/**
 * An evening at home, sitting 4 m inside the edge of the Home circle while
 * GPS wanders up to 12 m. Whenever two fixes in a row land outside, today's
 * geofence exits and re-enters Home. A boundary margin (hysteresis) would
 * keep it one visit.
 */
export const boundaryDrift: Scenario = {
  name: 'boundary-drift',
  summary: 'Jitter across the edge of Home: churn instead of one visit',
  timeZone: 'America/Los_Angeles',
  date: '2026-06-10',
  seed: 5,
  places: [{ name: 'Home', at: { x: 0, y: 0 }, radius: 100 }],
  devices: [
    {
      tid: 'B1',
      areas: ['Home'],
      timeline: [
        { kind: 'stay', place: 'Home', from: '20:00', to: '20:30' },
        { kind: 'stay', place: { x: 96, y: 0 }, from: '20:30', to: '22:00', jitter: 12 },
        { kind: 'stay', place: 'Home', from: '22:00', to: '22:30' },
      ],
    },
  ],
  // The exits the drift causes come back within 2 minutes and a few metres of the
  // edge, so they are no round trips even now.
  expected: {
    areaEvents: ['B1 entered Home 20:00'],
    moves: [],
    trips: [],
    visits: ['B1 Home 20:00– open'],
  },
  knownIssue: { issue: 79, summary: 'no boundary margin, so drift across the edge is an exit' },
};
