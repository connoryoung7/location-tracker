import type { VisitRepository } from '@/domain/ports.ts';
import escape from 'escape-html';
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
      const first = zonedDateKey(from * 1000, tz),
        last = zonedDateKey((to - 1) * 1000, tz);
      const params = new URLSearchParams({ userId: user, from: first, to: last, tz });
      if (q.areaId) params.set('areaId', String(q.areaId));
      const link = (extra: Record<string, string>) =>
        escape('?' + new URLSearchParams({ ...Object.fromEntries(params), ...extra }));
      const stamp = (t: number | null) =>
        t === null
          ? '—'
          : escape(
              new Date(t * 1000).toLocaleString('en-US', { timeZone: tz, timeZoneName: 'short' }),
            );
      const duration = (n: number) =>
        [Math.floor(n / 3600) + 'h', Math.floor((n % 3600) / 60) + 'm', (n % 60) + 's'].join(' ');
      const day = q.day ? zonedDayRange(String(q.day), tz) : null;
      const rows = visits.filter(
        (v) =>
          (!q.place || q.place === v.areaId) &&
          (!day ||
            (v.start < day.to && (v.end > day.from || (v.start === v.end && v.start >= day.from)))),
      );
      const areaNames = new Map(visits.map((v) => [v.areaId, v.areaName]));
      for (const area of (await listAreas?.(user)) ?? []) areaNames.set(area.id, area.name);
      if (q.areaId && !areaNames.has(String(q.areaId)))
        areaNames.set(String(q.areaId), String(q.areaId));
      const max = Math.max(1, ...summary.days.map((d) => d.seconds));
      res.type('html')
        .send(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Visit dashboard</title><link rel="stylesheet" href="/vendor/pico/pico.conditional.min.css"><link rel="stylesheet" href="/static/visit-dashboard.css"><main class="pico visit-dashboard"><a href="/?${escape(new URLSearchParams({ userId: user, range: 'custom', from: first, to: last, tz }).toString())}">Map</a><h1>Visit dashboard</h1>
      <form><label>User<input name="userId" value="${escape(user)}" required></label><input type="hidden" name="tz" value="${escape(tz)}"><label>From<input type="date" name="from" value="${first}" required></label><label>Through<input type="date" name="to" value="${last}" required></label><label>Area<select name="areaId"><option value="">All areas</option>${[...areaNames].map(([id, name]) => `<option value="${escape(id)}" ${id === q.areaId ? 'selected' : ''}>${escape(name)}</option>`).join('')}</select></label><button>Apply filters</button></form>
      <p>Last observation: ${stamp(summary.lastUpdate)} · ${escape(tz)}</p>
      ${summary.coverage.earliest !== null && from < summary.coverage.earliest ? '<p>Partial history. Tracking began after this window started.</p>' : ''}
      <h2>Time at places</h2><p>${duration(summary.totalSeconds)}</p>
      <table><caption>Daily time at places</caption><tr><th>Day</th><th>Duration</th><th>Arrivals</th></tr>${summary.days.map((d) => `<tr><td><a href="${link({ day: d.date })}#visits">${d.date} <meter aria-hidden="true" max="${max}" value="${d.seconds}"></meter></a></td><td>${duration(d.seconds)}</td><td>${d.arrivals}</td></tr>`).join('')}</table>
      <table><caption>Places ranked by time</caption><tr><th>Place</th><th>Duration</th><th>Arrivals</th></tr>${summary.areas.map((a) => `<tr><td><a href="${link({ place: a.areaId })}#visits">${escape(a.name)}</a>${a.overlapping ? ' (overlapping)' : ''}</td><td>${duration(a.seconds)}</td><td>${a.arrivals}</td></tr>`).join('')}</table>
      <h2 id="visits">Visits</h2>${q.place || day ? `<a href="${link({})}">Back to all visits</a>` : ''}
      ${rows.length ? `<div class="table-scroll" tabindex="0" role="region" aria-label="Visit intervals"><table><tr><th>Area</th><th>Local start</th><th>Local end</th><th>Duration in selection</th><th>Quality</th></tr>${rows.map((v) => `<tr><td>${escape(v.areaName)}</td><td>${stamp(v.enteredAt)}</td><td>${stamp(v.exitedAt)}</td><td>${duration(Math.min(v.end, day?.to ?? to) - Math.max(v.start, day?.from ?? from))}</td><td>${[v.status, ...v.flags].join(', ')}</td></tr>`).join('')}</table></div>` : '<p>No visits in this selection.</p>'}</main></html>`);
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
