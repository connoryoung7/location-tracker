import type { Scenario } from '@/test/scenarios/scenario.ts';

/**
 * A working day: Home → Work → Gym → Home. Fixes come every 5 minutes while
 * still and every minute on the move, as OwnTracks' significant-changes mode
 * roughly does.
 */
export const commute: Scenario = {
  name: 'commute',
  summary: 'A working day, Home → Work → Gym → Home, sparse fixes while still',
  timeZone: 'America/Los_Angeles',
  date: '2026-06-10',
  seed: 2,
  places: [
    { name: 'Home', at: { x: 0, y: 0 }, radius: 100 },
    { name: 'Work', at: { x: 4000, y: 3000 }, radius: 150 },
    { name: 'Gym', at: { x: 1500, y: 2500 }, radius: 80 },
  ],
  devices: [
    {
      tid: 'C1',
      areas: ['Home', 'Work', 'Gym'],
      timeline: [
        { kind: 'stay', place: 'Home', from: '06:00', to: '08:00', every: 300, jitter: 15 },
        { kind: 'travel', route: ['Home', 'Work'], from: '08:00', to: '08:30' },
        { kind: 'stay', place: 'Work', from: '08:30', to: '17:30', every: 300, jitter: 15 },
        { kind: 'travel', route: ['Work', 'Gym'], from: '17:30', to: '17:50' },
        { kind: 'stay', place: 'Gym', from: '17:50', to: '19:00', every: 300 },
        { kind: 'travel', route: ['Gym', 'Home'], from: '19:00', to: '19:20' },
        { kind: 'stay', place: 'Home', from: '19:20', to: '23:00', every: 300, jitter: 15 },
      ],
    },
  ],
  expected: {
    areaEvents: [
      'C1 entered Home 06:00',
      'C1 exited Home 08:01',
      'C1 entered Work 08:30',
      'C1 exited Work 17:31',
      'C1 entered Gym 17:50',
      'C1 exited Gym 19:01',
      'C1 entered Home 19:20',
    ],
    moves: ['C1 Home → Work 08:01–08:30', 'C1 Work → Gym 17:31–17:50', 'C1 Gym → Home 19:01–19:20'],
    trips: [
      'C1 Home → Work 08:01–08:30 complete',
      'C1 Work → Gym 17:31–17:50 complete',
      'C1 Gym → Home 19:01–19:20 complete',
    ],
    visits: [
      'C1 Home 06:00–08:01',
      'C1 Work 08:30–17:31',
      'C1 Gym 17:50–19:01',
      'C1 Home 19:20– open',
    ],
  },
};
