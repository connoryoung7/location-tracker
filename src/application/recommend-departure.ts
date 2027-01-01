import type { AreaMove } from '@/domain/types.ts';

export const WEEKDAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'] as const;
export type Weekday = (typeof WEEKDAYS)[number];
const WINDOW_MINUTES = 30;
const MIN_SAMPLES = 5;

function median(sorted: number[]) {
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

function localDeparture(timeZone: string) {
  const format = new Intl.DateTimeFormat('en-US', {
    timeZone,
    weekday: 'short',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  return (tst: number) => {
    const parts = Object.fromEntries(
      format.formatToParts(tst * 1000).map((p) => [p.type, p.value]),
    );
    const minute = Number(parts.hour) * 60 + Number(parts.minute);
    return {
      weekday: parts.weekday as Weekday,
      start: Math.floor(minute / WINDOW_MINUTES) * WINDOW_MINUTES,
    };
  };
}

function windowKey(weekday: Weekday, start: number) {
  return weekday + '-' + start;
}

function departureWindows(trips: AreaMove[], local: ReturnType<typeof localDeparture>) {
  const samples = new Map<string, { weekday: Weekday; start: number; durations: number[] }>();
  for (const trip of trips) {
    const { weekday, start } = local(trip.leftAt);
    const key = windowKey(weekday, start);
    const bucket = samples.get(key) ?? { weekday, start, durations: [] };
    bucket.durations.push(trip.arrivedAt - trip.leftAt);
    samples.set(key, bucket);
  }
  const windows = new Map<string, ReturnType<typeof summarizeWindow>>();
  for (const [key, bucket] of samples) {
    if (bucket.durations.length >= MIN_SAMPLES) windows.set(key, summarizeWindow(bucket));
  }
  return windows;
}

function summarizeWindow({
  weekday,
  start,
  durations,
}: {
  weekday: Weekday;
  start: number;
  durations: number[];
}) {
  durations.sort((a, b) => a - b);
  const count = durations.length;
  return {
    weekday,
    start,
    count,
    minimumSeconds: durations[0]!,
    maximumSeconds: durations[count - 1]!,
    medianSeconds: median(durations),
    p90Seconds: count >= 20 ? durations[Math.ceil(0.9 * count) - 1]! : null,
  };
}

function clock(minute: number) {
  return (
    String(Math.floor(minute / 60)).padStart(2, '0') + ':' + String(minute % 60).padStart(2, '0')
  );
}

/** Input is one user's observed trips on one directed route. Pick the latest feasible whole minute. */
export function recommendDeparture(
  trips: AreaMove[],
  timeZone: string,
  weekday: Weekday,
  targetMinute: number,
) {
  const windows = departureWindows(trips, localDeparture(timeZone));
  let best: { minute: number; window: ReturnType<typeof summarizeWindow> } | undefined;
  const previousDay = WEEKDAYS[(WEEKDAYS.indexOf(weekday) + 6) % 7];
  let hasHistory = false;
  for (const window of windows.values()) {
    const dayOffset = window.weekday === weekday ? 0 : -1440;
    if (dayOffset && window.weekday !== previousDay) continue;
    const budget = Math.ceil((window.p90Seconds ?? window.medianSeconds) / 60);
    const start = window.start + dayOffset;
    const end = start + WINDOW_MINUTES - 1;
    if (end + budget < 0) continue;
    hasHistory = true;
    const minute = Math.min(end, targetMinute - budget);
    if (minute >= start && (!best || minute > best.minute)) best = { minute, window };
  }
  if (!best)
    return {
      recommendation: null,
      reason: hasHistory
        ? 'No supported departure window can meet this arrival.'
        : 'Not enough trips for this weekday and route.',
    };
  const { minute, window } = best;
  const interval = clock(window.start) + '–' + clock(window.start + WINDOW_MINUTES);
  const minutes = (s: number) => Number((s / 60).toFixed(1));
  const departureTime = clock((minute + 1440) % 1440);
  const basis = window.p90Seconds === null ? 'median' : '90th percentile';
  return {
    recommendation: { departAt: departureTime, departureWindow: interval, ...window, basis },
    explanation: `Leave ${window.weekday} at ${departureTime} for a ${weekday} ${clock(targetMinute)} arrival. On ${window.weekday}, ${window.count} trips leaving ${interval} took ${minutes(window.minimumSeconds)}–${minutes(window.maximumSeconds)} min (median ${minutes(window.medianSeconds)} min). This is the latest supported departure using the ${basis} of ${minutes(window.p90Seconds ?? window.medianSeconds)} min.`,
  };
}

/** Freeze the model at cutoff. Score only later departures in supported buckets. */
export function evaluateDepartures(trips: AreaMove[], timeZone: string, cutoff: number) {
  const local = localDeparture(timeZone);
  const training = trips.filter((t) => t.arrivedAt < cutoff);
  const windows = departureWindows(training, local);
  const errors: number[] = [];
  let heldOutTrips = 0;
  for (const trip of trips) {
    if (trip.leftAt < cutoff) continue;
    heldOutTrips++;
    const { weekday, start } = local(trip.leftAt);
    const window = windows.get(windowKey(weekday, start));
    if (window)
      errors.push(
        Math.abs((window.p90Seconds ?? window.medianSeconds) - (trip.arrivedAt - trip.leftAt)),
      );
  }
  return {
    cutoff,
    trainingTrips: training.length,
    heldOutTrips,
    scoredTrips: errors.length,
    medianAbsoluteErrorSeconds: errors.length ? median(errors.sort((a, b) => a - b)) : null,
  };
}
