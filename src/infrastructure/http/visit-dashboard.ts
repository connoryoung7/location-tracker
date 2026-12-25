import type { VisitRepository } from '@/domain/ports.ts';
import escapeHtml from 'escape-html';
import type { Express } from 'express';
import { addDays, isDateKey, zonedDateKey, zonedDayRange } from '@/application/zoned-day.ts';
import { parseTimeFrame, resolveTimeFrame } from '@/application/time-frame.ts';
import { summarizeTimeAtPlaces } from '@/application/summarize-time-at-places.ts';

export function registerVisitDashboard(
  app: Express,
  repo: VisitRepository | undefined,
  validUser: (id: unknown) => boolean,
  listAreas?: (userId: string) => Promise<{ id: string; name: string }[]>,
) {
  app.get(['/visit-dashboard', '/analytics/summary', '/visits'], async (req, res) => {
    const html = req.path === '/visit-dashboard';
    const q = req.query;
    const user = q.userId;
    const bad = () =>
      res
        .status(422)
        .send(
          html
            ? 'Choose a user, valid dates and a time zone.'
            : { error: 'Invalid user, window, time zone or cursor.' },
        );
    if (
      typeof user !== 'string' ||
      !validUser(user) ||
      Object.values(q).some((v) => typeof v !== 'string')
    ) {
      bad();
      return;
    }
    const tz = String(q.tz || 'UTC');
    try {
      new Intl.DateTimeFormat('en', { timeZone: tz });
    } catch {
      bad();
      return;
    }
    let from: number, to: number;
    const today = zonedDateKey(Date.now(), tz);
    if (html) {
      const monday = addDays(today, -((new Date(today + 'T12:00Z').getUTCDay() + 6) % 7));
      const frame = parseTimeFrame(
        q.range ? q : { range: 'custom', from: q.from ?? monday, to: q.to ?? addDays(monday, 6) },
      );
      if (!frame.ok) {
        bad();
        return;
      }
      const range = resolveTimeFrame(frame.frame, tz, Date.now());
      from = range.from ?? 0;
      to = range.to ?? zonedDayRange(today, tz).to;
    } else {
      from = Number(q.from);
      to = Number(q.to);
      if (
        !/^\d+$/.test(String(q.from)) ||
        !/^\d+$/.test(String(q.to)) ||
        from >= to ||
        to > 2147483648
      ) {
        bad();
        return;
      }
    }
    const cursor = Number(q.cursor ?? 0);
    if (!Number.isSafeInteger(cursor) || cursor < 0 || (q.day && !isDateKey(String(q.day)))) {
      bad();
      return;
    }
    if (!repo) {
      res.status(503).send('Visit history is unavailable.');
      return;
    }
    try {
      const result = await summarizeTimeAtPlaces(
        user,
        { from, to, timeZone: tz, areaId: q.areaId as string | undefined },
        repo,
      );
      const { visits, ...summary } = result;
      if (!html) {
        if (req.path === '/visits')
          res.json({
            ...summary,
            visits: visits.slice(cursor, cursor + 100),
            nextCursor: cursor + 100 < visits.length ? cursor + 100 : null,
          });
        else res.json(summary);
        return;
      }
      const savedAreas = (await listAreas?.(user)) ?? [];
      res.type('html').send(
        renderVisitDashboard(result, savedAreas, {
          user,
          from,
          to,
          tz,
          areaId: q.areaId as string | undefined,
          selectedDay: q.day as string | undefined,
          place: q.place as string | undefined,
        }),
      );
    } catch {
      res
        .status(503)
        .send(
          html
            ? 'Visit history could not be loaded. Try again.'
            : { error: 'Visit history is unavailable.' },
        );
    }
  });
}

function renderVisitDashboard(
  summary: Awaited<ReturnType<typeof summarizeTimeAtPlaces>>,
  savedAreas: { id: string; name: string }[],
  {
    user,
    from,
    to,
    tz,
    areaId,
    selectedDay,
    place,
  }: {
    user: string;
    from: number;
    to: number;
    tz: string;
    areaId?: string;
    selectedDay?: string;
    place?: string;
  },
): string {
  const { visits } = summary;
  const first = zonedDateKey(from * 1000, tz),
    last = zonedDateKey((to - 1) * 1000, tz);
  const params = new URLSearchParams({ userId: user, from: first, to: last, tz });
  if (areaId) params.set('areaId', String(areaId));
  const link = (extra: Record<string, string>) =>
    escapeHtml('?' + new URLSearchParams({ ...Object.fromEntries(params), ...extra }));
  const stamp = (t: number | null) =>
    t === null
      ? '—'
      : escapeHtml(
          new Date(t * 1000).toLocaleString('en-US', { timeZone: tz, timeZoneName: 'short' }),
        );
  const duration = (n: number) =>
    [Math.floor(n / 3600) + 'h', Math.floor((n % 3600) / 60) + 'm', (n % 60) + 's'].join(' ');
  const day = selectedDay ? zonedDayRange(String(selectedDay), tz) : null;
  const rows = visits.filter(
    (v) =>
      (!place || place === v.areaId) &&
      (!day ||
        (v.start < day.to && (v.end > day.from || (v.start === v.end && v.start >= day.from)))),
  );
  const areaNames = new Map(visits.map((v) => [v.areaId, v.areaName]));
  for (const area of savedAreas) areaNames.set(area.id, area.name);
  if (areaId && !areaNames.has(String(areaId))) areaNames.set(String(areaId), String(areaId));
  const areaOptions = [...areaNames]
    .map(
      ([id, name]) =>
        `<option value="${escapeHtml(id)}" ${id === areaId ? 'selected' : ''}>${escapeHtml(name)}</option>`,
    )
    .join('');
  const hasDrillDown = Boolean(place || day);
  const max = Math.max(1, ...summary.days.map((d) => d.seconds));
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Visit dashboard</title><link rel="stylesheet" href="/vendor/pico/pico.conditional.min.css"><link rel="stylesheet" href="/static/visit-dashboard.css"><main class="pico visit-dashboard"><a href="/?${escapeHtml(new URLSearchParams({ userId: user, range: 'custom', from: first, to: last, tz }).toString())}">Map</a><h1>Visit dashboard</h1>
      <form><label>User<input name="userId" value="${escapeHtml(user)}" required></label><input type="hidden" name="tz" value="${escapeHtml(tz)}"><label>From<input type="date" name="from" value="${first}" required></label><label>Through<input type="date" name="to" value="${last}" required></label><label>Area<select name="areaId"><option value="">All areas</option>${areaOptions}</select></label><button>Apply filters</button></form>
      <p>Last observation: ${stamp(summary.lastUpdate)} · ${escapeHtml(tz)}</p>
      ${summary.coverage.earliest !== null && from < summary.coverage.earliest ? '<p>Partial history. Tracking began after this window started.</p>' : ''}
      <h2>Time at places</h2><p>${duration(summary.totalSeconds)}</p>
      <table><caption>Daily time at places</caption><tr><th>Day</th><th>Duration</th><th>Arrivals</th></tr>${summary.days.map((d) => `<tr><td><a href="${link({ day: d.date })}#visits">${d.date} <meter aria-hidden="true" max="${max}" value="${d.seconds}"></meter></a></td><td>${duration(d.seconds)}</td><td>${d.arrivals}</td></tr>`).join('')}</table>
      <table><caption>Places ranked by time</caption><tr><th>Place</th><th>Duration</th><th>Arrivals</th></tr>${summary.areas.map((a) => `<tr><td><a href="${link({ place: a.areaId })}#visits">${escapeHtml(a.name)}</a>${a.overlapping ? ' (overlapping)' : ''}</td><td>${duration(a.seconds)}</td><td>${a.arrivals}</td></tr>`).join('')}</table>
      <h2 id="visits">Visits</h2>${hasDrillDown ? `<a href="${link({})}">Back to all visits</a>` : ''}
      ${rows.length ? `<div class="table-scroll" tabindex="0" role="region" aria-label="Visit intervals"><table><tr><th>Area</th><th>Local start</th><th>Local end</th><th>Duration in selection</th><th>Quality</th></tr>${rows.map((v) => `<tr><td>${escapeHtml(v.areaName)}</td><td>${stamp(v.enteredAt)}</td><td>${stamp(v.exitedAt)}</td><td>${duration(Math.min(v.end, day?.to ?? to) - Math.max(v.start, day?.from ?? from))}</td><td>${[v.status, ...v.flags].join(', ')}</td></tr>`).join('')}</table></div>` : '<p>No visits in this selection.</p>'}</main></html>`;
}
