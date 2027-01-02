import type { Scenario } from '@/test/scenarios/scenario.ts';

/**
 * The phone loses signal as it leaves Home and gets it back at Work. Its
 * newest fix (08:30) arrives first, then the 30 queued on the way.
 *
 * In order, those fixes mean: left Home at 08:01, reached Work at 08:25. The
 * first queued fix is older than one already evaluated, so ingestion replays
 * the user's stored history in order instead (`replayAreaHistory`), and the
 * stored events come out as if nothing had been late.
 *
 * Replay replaces events without publishing them, so the move to Work is
 * never notified: `moves` is empty by design (`docs/data-model.md`).
 */
export const offlineSync: Scenario = {
  name: 'offline-sync',
  summary: 'A queued batch arrives after a newer fix: replayed in order, nothing published',
  timeZone: 'America/Los_Angeles',
  date: '2026-06-10',
  seed: 4,
  places: [
    { name: 'Home', at: { x: 0, y: 0 }, radius: 100 },
    { name: 'Work', at: { x: 3000, y: 0 }, radius: 150 },
  ],
  devices: [
    {
      tid: 'O1',
      areas: ['Home', 'Work'],
      timeline: [
        { kind: 'stay', place: 'Home', from: '07:30', to: '08:00' },
        { kind: 'travel', route: ['Home', 'Work'], from: '08:00', to: '08:25' },
        { kind: 'stay', place: 'Work', from: '08:25', to: '09:00' },
      ],
      delivery: [{ kind: 'delay', from: '08:00', to: '08:30', deliveredAt: '08:30:30' }],
    },
  ],
  expected: {
    areaEvents: ['O1 entered Home 07:30', 'O1 exited Home 08:01', 'O1 entered Work 08:25'],
    moves: [],
    // Not notified, but the Trips view still lists it, worked out from history.
    trips: ['O1 Home → Work 08:01–08:25 complete'],
    visits: ['O1 Home 07:30–08:01', 'O1 Work 08:25– open'],
  },
};
