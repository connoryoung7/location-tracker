import type { Scenario } from '@/test/scenarios/scenario.ts';

/**
 * OwnTracks resends a fix whose request failed or timed out. A repeat is the
 * same fix (`locations_identity`: tracker, time and position), so it is
 * stored once and changes no events: 90 fixes observed, 94 delivered, 90 kept.
 */
export const retries: Scenario = {
  name: 'retries',
  summary: 'Four fixes delivered twice: each stored once, events unchanged',
  timeZone: 'America/Los_Angeles',
  date: '2026-06-10',
  seed: 3,
  places: [
    { name: 'Home', at: { x: 0, y: 0 }, radius: 100 },
    { name: 'Shop', at: { x: 2000, y: 0 }, radius: 80 },
  ],
  devices: [
    {
      tid: 'T1',
      areas: ['Home', 'Shop'],
      timeline: [
        { kind: 'stay', place: 'Home', from: '09:00', to: '09:30' },
        { kind: 'travel', route: ['Home', 'Shop'], from: '09:30', to: '09:40' },
        { kind: 'stay', place: 'Shop', from: '09:40', to: '10:00' },
        { kind: 'travel', route: ['Shop', 'Home'], from: '10:00', to: '10:10' },
        { kind: 'stay', place: 'Home', from: '10:10', to: '10:30' },
      ],
      delivery: [
        { kind: 'duplicate', observedAt: '09:10', after: 30 },
        { kind: 'duplicate', observedAt: '09:40', after: 5 },
        // These two arrive after a newer fix, so they are late as well as repeated.
        { kind: 'duplicate', observedAt: '09:45', after: 120 },
        { kind: 'duplicate', observedAt: '10:10', after: 60 },
      ],
    },
  ],
  expected: {
    areaEvents: [
      'T1 entered Home 09:00',
      'T1 exited Home 09:31',
      'T1 entered Shop 09:40',
      'T1 exited Shop 10:01',
      'T1 entered Home 10:10',
    ],
    moves: ['T1 Home → Shop 09:31–09:40', 'T1 Shop → Home 10:01–10:10'],
    trips: ['T1 Home → Shop 09:31–09:40 complete', 'T1 Shop → Home 10:01–10:10 complete'],
    visits: ['T1 Home 09:00–09:31', 'T1 Shop 09:40–10:01', 'T1 Home 10:10– open'],
    // 30 + 10 + 20 + 10 + 20 observed; each stored once.
    storedFixes: { T1: 90 },
  },
};
