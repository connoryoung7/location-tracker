import type { Scenario } from '@/test/scenarios/scenario.ts';

/**
 * A court inside its club, and a café overlapping the bookshop next door.
 *
 * - Going from the court back out to its club is not a move: the club was
 *   entered first, so the user is simply back in it.
 * - The club's stay is named after the court, its smallest area. Live, the
 *   move in is published on reaching the club, so it names the club; the
 *   Trips view, worked out afterwards, names the court.
 * - Walking from the café through the overlap into the bookshop is a move,
 *   handed over: the bookshop is entered before the café's exit is
 *   confirmed, so the move's departure is capped at the arrival.
 */
export const nestedAreas: Scenario = {
  name: 'nested-areas',
  summary: 'A court inside a club, and two overlapping shops',
  timeZone: 'America/Los_Angeles',
  date: '2026-06-10',
  seed: 6,
  places: [
    { name: 'Home', at: { x: 0, y: 0 }, radius: 100 },
    { name: 'Club', at: { x: 3000, y: 0 }, radius: 300 },
    { name: 'Court', at: { x: 3150, y: 0 }, radius: 60 },
    { name: 'Café', at: { x: 3000, y: 1000 }, radius: 80 },
    { name: 'Bookshop', at: { x: 3100, y: 1000 }, radius: 80 },
  ],
  devices: [
    {
      tid: 'N1',
      areas: ['Home', 'Club', 'Court', 'Café', 'Bookshop'],
      timeline: [
        { kind: 'stay', place: 'Home', from: '09:00', to: '09:30' },
        { kind: 'travel', route: ['Home', 'Club'], from: '09:30', to: '09:50' },
        // Inside the club, 250 m from the court.
        { kind: 'stay', place: { x: 2900, y: 0 }, from: '09:50', to: '10:00' },
        { kind: 'stay', place: 'Court', from: '10:00', to: '11:00' },
        { kind: 'stay', place: { x: 2900, y: 0 }, from: '11:00', to: '11:10' },
        { kind: 'travel', route: ['Club', 'Café'], from: '11:10', to: '11:25' },
        { kind: 'stay', place: 'Café', from: '11:25', to: '11:40', jitter: 5 },
        // Where the two shops overlap: 50 m from each centre.
        { kind: 'stay', place: { x: 3050, y: 1000 }, from: '11:40', to: '11:45', jitter: 5 },
        { kind: 'stay', place: 'Bookshop', from: '11:45', to: '12:15', jitter: 5 },
        // North first, clear of the café.
        {
          kind: 'travel',
          route: ['Bookshop', { x: 3100, y: 1300 }, { x: 0, y: 300 }, 'Home'],
          from: '12:15',
          to: '12:45',
        },
        { kind: 'stay', place: 'Home', from: '12:45', to: '13:00' },
      ],
    },
  ],
  expected: {
    areaEvents: [
      'N1 entered Home 09:00',
      'N1 exited Home 09:31',
      'N1 entered Club 09:50',
      'N1 entered Court 10:00',
      'N1 exited Court 11:01',
      'N1 exited Club 11:11',
      'N1 entered Café 11:25',
      'N1 entered Bookshop 11:40',
      'N1 exited Café 11:46',
      'N1 exited Bookshop 12:16',
      'N1 entered Home 12:45',
    ],
    moves: [
      'N1 Home → Club 09:31–09:50',
      'N1 Court → Café 11:11–11:25',
      'N1 Café → Bookshop 11:40–11:40',
      'N1 Bookshop → Home 12:16–12:45',
    ],
    trips: [
      'N1 Home → Court 09:31–09:50 complete',
      'N1 Court → Café 11:11–11:25 complete',
      'N1 Café → Bookshop 11:40–11:40 complete',
      'N1 Bookshop → Home 12:16–12:45 complete',
    ],
    visits: [
      'N1 Home 09:00–09:31',
      'N1 Club 09:50–11:11',
      'N1 Court 10:00–11:01',
      'N1 Café 11:25–11:46',
      'N1 Bookshop 11:40–12:16',
      'N1 Home 12:45– open',
    ],
    // Overlapping time counts once in the total: 244 minutes of visits, 177 at places.
    // The open Home visit runs to the last fix, 12:59.
    totals: {
      from: '09:00',
      to: '13:00',
      lines: [
        'N1 Club 81 min, 1 arrival (overlapping)',
        'N1 Court 61 min, 1 arrival (overlapping)',
        'N1 Home 45 min, 2 arrivals',
        'N1 Bookshop 36 min, 1 arrival (overlapping)',
        'N1 Café 21 min, 1 arrival (overlapping)',
        'N1 total 177 min, 6 arrivals',
      ],
    },
  },
};
