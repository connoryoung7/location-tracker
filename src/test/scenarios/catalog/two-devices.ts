import type { Scenario } from '@/test/scenarios/scenario.ts';

/**
 * Two users meet at the same café at the same moment. Only P1 has saved it as
 * an area, so only P1 enters it: a user's areas never apply to anyone else.
 * P2 leaves home and comes back, which is not a move.
 */
export const twoDevices: Scenario = {
  name: 'two-devices',
  summary: 'Two users at identical coordinates; only the one with the area enters it',
  timeZone: 'America/Los_Angeles',
  date: '2026-06-10',
  seed: 7,
  places: [
    { name: 'Home A', at: { x: 0, y: 0 }, radius: 100 },
    { name: 'Home B', at: { x: 0, y: 2000 }, radius: 100 },
    { name: 'Café', at: { x: 2000, y: 1000 }, radius: 80 },
  ],
  devices: [
    {
      tid: 'P1',
      areas: ['Home A', 'Café'],
      timeline: [
        { kind: 'stay', place: 'Home A', from: '09:00', to: '09:40' },
        { kind: 'travel', route: ['Home A', 'Café'], from: '09:40', to: '10:00' },
        // No jitter: both devices report exactly the same coordinates here.
        { kind: 'stay', place: 'Café', from: '10:00', to: '11:00', jitter: 0 },
        { kind: 'travel', route: ['Café', 'Home A'], from: '11:00', to: '11:20' },
        { kind: 'stay', place: 'Home A', from: '11:20', to: '11:30' },
      ],
    },
    {
      tid: 'P2',
      areas: ['Home B'],
      timeline: [
        { kind: 'stay', place: 'Home B', from: '09:00', to: '09:45' },
        { kind: 'travel', route: ['Home B', 'Café'], from: '09:45', to: '10:00' },
        { kind: 'stay', place: 'Café', from: '10:00', to: '11:00', jitter: 0 },
        { kind: 'travel', route: ['Café', 'Home B'], from: '11:00', to: '11:15' },
        { kind: 'stay', place: 'Home B', from: '11:15', to: '11:30' },
      ],
    },
  ],
  expected: {
    areaEvents: [
      'P1 entered Home A 09:00',
      'P2 entered Home B 09:00',
      'P1 exited Home A 09:41',
      'P2 exited Home B 09:46',
      'P1 entered Café 10:00',
      'P1 exited Café 11:01',
      'P2 entered Home B 11:15',
      'P1 entered Home A 11:20',
    ],
    moves: ['P1 Home A → Café 09:41–10:00', 'P1 Café → Home A 11:01–11:20'],
  },
};
