import type { VisitRepository } from '@/domain/ports.ts';
import type { GeofenceEvent } from '@/domain/events.ts';
import type { AreaVisit } from '@/domain/types.ts';
import { zonedDateKey, zonedDayRange } from '@/application/zoned-day.ts';

type Event = GeofenceEvent & { id: number };
export type VisitWindow = { from: number; to: number; timeZone: string; areaId?: string };
// Replay the prefix with one pending entry per area. Read beyond the window
// only until its remaining visits have known ends or the history runs out.
export async function* pairVisits(
  events: AsyncIterable<Event>,
  window: VisitWindow,
): AsyncGenerator<AreaVisit> {
  const open = new Map<string, Event>();
  for await (const event of events) {
    if (event.tst >= window.to && !open.size) break;
    if (window.areaId && event.areaId !== window.areaId) continue;
    const entry = open.get(event.areaId);
    if (event._type === 'area.entered') {
      if (!entry && event.tst < window.to) open.set(event.areaId, event);
      continue;
    }
    open.delete(event.areaId);
    if (event.tst < window.from || (!entry && event.tst >= window.to)) continue;
    if (entry && event.tst === window.from && entry.tst < window.from) continue;
    yield {
      userId: event.userId,
      areaId: event.areaId,
      areaName: event.areaName ?? entry?.areaName ?? event.areaId,
      enteredAt: entry?.tst ?? null,
      exitedAt: event.tst,
      status: entry ? 'closed' : 'diagnostic',
      entryEventId: entry?.id ?? null,
      exitEventId: event.id,
      flags: entry ? [] : ['unmatched-exit'],
    };
  }
  for (const entry of open.values())
    yield {
      userId: entry.userId,
      areaId: entry.areaId,
      areaName: entry.areaName ?? entry.areaId,
      enteredAt: entry.tst,
      exitedAt: null,
      status: 'open',
      entryEventId: entry.id,
      exitEventId: null,
      flags: ['provisional'],
    };
}

export async function summarizeTimeAtPlaces(
  userId: string,
  window: VisitWindow,
  repo: VisitRepository,
) {
  const coverage = await repo.observationCoverage(userId, window.from, window.to);
  const visits = [];
  for await (const visit of pairVisits(repo.streamAreaEvents(userId), window)) {
    const start = Math.max(window.from, (visit.enteredAt ?? visit.exitedAt)!);
    const end = Math.min(
      window.to,
      visit.exitedAt ?? Math.max(visit.enteredAt!, coverage.latest ?? 0),
    );
    if (end < start) continue;
    if (visit.status === 'open' && end < window.to) visit.flags.push('stale-open');
    if ((visit.enteredAt ?? start) < start || (visit.exitedAt ?? coverage.latest ?? end) > end)
      visit.flags.push('clipped');
    visits.push({ ...visit, start, end, seconds: end - start });
  }
  visits.sort(
    (a, b) =>
      a.start - b.start || (a.entryEventId ?? a.exitEventId)! - (b.entryEventId ?? b.exitEventId)!,
  );
  const areas = new Map<
    string,
    { areaId: string; name: string; seconds: number; arrivals: number; overlapping: boolean }
  >();
  const days = new Map<string, { date: string; seconds: number; arrivals: number }>();
  const dayFor = (date: string) => {
    let day = days.get(date);
    if (!day) {
      day = { date, seconds: 0, arrivals: 0 };
      days.set(date, day);
    }
    return day;
  };
  let totalSeconds = 0;
  let unionEnd = window.from;
  let longest: (typeof visits)[number] | undefined;
  const midnights = new Map<string, number>();
  for (const visit of visits) {
    if (visit.status === 'diagnostic') continue;
    const area = areas.get(visit.areaId) ?? {
      areaId: visit.areaId,
      name: visit.areaName,
      seconds: 0,
      arrivals: 0,
      overlapping: false,
    };
    areas.set(visit.areaId, area);
    area.seconds += visit.seconds;
    if (visit.enteredAt! >= window.from) {
      area.arrivals++;
      dayFor(zonedDateKey(visit.start * 1000, window.timeZone)).arrivals++;
    }
    if (longest && longest.end > visit.start && visit.seconds > 0) {
      for (const row of [longest, visit]) {
        if (!row.flags.includes('overlapping')) row.flags.push('overlapping');
        areas.get(row.areaId)!.overlapping = true;
      }
    }
    if (!longest || longest.end < visit.end) longest = visit;
    for (let t = Math.max(visit.start, unionEnd); t < visit.end; ) {
      const date = zonedDateKey(t * 1000, window.timeZone);
      const midnight = midnights.get(date) ?? zonedDayRange(date, window.timeZone).to;
      midnights.set(date, midnight);
      const end = Math.min(midnight, visit.end);
      dayFor(date).seconds += end - t;
      totalSeconds += end - t;
      t = end;
    }
    unionEnd = Math.max(unionEnd, visit.end);
  }
  return {
    units: 'seconds',
    calculationRevision: 1,
    coverage,
    lastReliableObservation: coverage.latest,
    lastUpdate: coverage.latest,
    totalSeconds,
    areas: [...areas.values()].sort((a, b) => b.seconds - a.seconds),
    days: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)),
    visits,
  };
}
