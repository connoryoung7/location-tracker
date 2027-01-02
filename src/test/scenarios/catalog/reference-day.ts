import type { Scenario } from '@/test/scenarios/scenario.ts';

/**
 * The implementation plan's reference day: one device, a fix every minute
 * from 07:00 to 10:45, Home → Courts → Home.
 *
 * Exits wait out the 60 s cushion, so the first fix outside comes a minute
 * before each exit time below. Over [07:00, 10:45) that is 180 minutes at
 * places, 45 minutes travelling and two trips.
 */
export const referenceDay: Scenario = {
  name: 'reference-day',
  summary: 'Home → Courts → Home, with a repeated fix and one inaccurate fix at Courts',
  timeZone: 'America/Los_Angeles',
  // A Wednesday, months from a daylight-saving change.
  date: '2026-06-10',
  seed: 1,
  places: [
    { name: 'Home', at: { x: 0, y: 0 }, radius: 100 },
    { name: 'Courts', at: { x: 6000, y: 0 }, radius: 150 },
  ],
  devices: [
    {
      tid: 'R1',
      areas: ['Home', 'Courts'],
      timeline: [
        { kind: 'stay', place: 'Home', from: '07:00', to: '07:59' },
        { kind: 'travel', route: ['Home', 'Courts'], from: '07:59', to: '08:20' },
        { kind: 'stay', place: 'Courts', from: '08:20', to: '10:19' },
        // 400 m out with a 500 m accuracy: the next fix is back inside, so the
        // cushion keeps the visit open. (M3 ignores such fixes outright.)
        { kind: 'fix', time: '09:00', place: { x: 6400, y: 0 }, acc: 500 },
        { kind: 'travel', route: ['Courts', 'Home'], from: '10:19', to: '10:45' },
        { kind: 'stay', place: 'Home', from: '10:45', to: '10:46' },
      ],
      // The 08:20 fix arrives a second time a minute later, as an OwnTracks retry.
      delivery: [{ kind: 'duplicate', observedAt: '08:20' }],
    },
  ],
  expected: {
    areaEvents: [
      'R1 entered Home 07:00',
      'R1 exited Home 08:00',
      'R1 entered Courts 08:20',
      'R1 exited Courts 10:20',
      'R1 entered Home 10:45',
    ],
    moves: ['R1 Home → Courts 08:00–08:20', 'R1 Courts → Home 10:20–10:45'],
    trips: ['R1 Home → Courts 08:00–08:20 complete', 'R1 Courts → Home 10:20–10:45 complete'],
    // The repeated 08:20 fix and the 09:00 outlier leave one Courts visit.
    visits: ['R1 Home 07:00–08:00', 'R1 Courts 08:20–10:20', 'R1 Home 10:45– open'],
    // The plan's window: the 10:45 arrival is at its excluded end, so adds nothing.
    totals: {
      from: '07:00',
      to: '10:45',
      lines: [
        'R1 Courts 120 min, 1 arrival',
        'R1 Home 60 min, 1 arrival',
        'R1 total 180 min, 2 arrivals',
      ],
    },
  },
};

/** Uploads every quarter hour, in batches. Fixes still arrive in order, so nothing changes. */
export const referenceDayDelayed: Scenario = {
  ...referenceDay,
  name: 'reference-day-delayed',
  summary: 'The reference day uploaded in 15-minute batches: same events, same moves',
  devices: referenceDay.devices.map((device) => ({
    ...device,
    delivery: [
      ...quarterHourBatches('07:00', '11:00'),
      // A retry of the batch holding 08:20, after the batch has landed.
      { kind: 'duplicate', observedAt: '08:20' },
    ],
  })),
};

/** One delay rule per quarter hour in `[from, to)`, each delivered 30 s after its window. */
function quarterHourBatches(from: string, to: string) {
  const minutes = (time: string) => {
    const [hours, mins] = time.split(':').map(Number) as [number, number];
    return hours * 60 + mins;
  };
  const clock = (total: number) =>
    `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
  const batches = [];
  for (let start = minutes(from); start < minutes(to); start += 15) {
    batches.push({
      kind: 'delay' as const,
      from: clock(start),
      to: clock(start + 15),
      deliveredAt: `${clock(start + 15)}:30`,
    });
  }
  return batches;
}
