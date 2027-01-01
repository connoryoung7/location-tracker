import { expect, test } from 'bun:test';
import { Database } from 'bun:sqlite';
import { SQL } from 'bun';
import { Window } from 'happy-dom';
import express from 'express';
import { PostgresLocationRepository } from '@/repository/location-repository/postgres.repository.ts';
import { SqliteLocationRepository } from '@/repository/location-repository/sqlite.repository.ts';
import { runMigrations } from '@/infrastructure/persistence/migrate.ts';
import { summarizeTimeAtPlaces } from '@/application/summarize-time-at-places.ts';
import { addDays, zonedDateKey, zonedDayRange } from '@/application/zoned-day.ts';
import { registerVisitDashboard } from '@/infrastructure/http/visit-dashboard.ts';
import { postgresTestUrl } from '@/test/services.ts';

function sqlite() {
  const db = new Database(':memory:');
  runMigrations(db);
  return { repo: new SqliteLocationRepository(db), close: () => db.close() };
}
type Store = SqliteLocationRepository | PostgresLocationRepository;
async function referenceDay(repo: Store, user: string) {
  for (const [minute, area, entered] of [
    [420, 'Home', true],
    [480, 'Home', false],
    [500, 'Courts', true],
    [501, 'Courts', true],
    [620, 'Courts', false],
    [645, 'Home', true],
  ] as const) {
    await repo.saveLocation({ _type: 'location', tid: user, lat: 0, lon: 0, tst: minute * 60 });
    await repo.saveAreaEvent({
      _type: entered ? 'area.entered' : 'area.exited',
      userId: user,
      areaId: area,
      lat: 0,
      lon: 0,
      tst: minute * 60,
    });
  }
}
async function contract(repo: Store) {
  const user = crypto.randomUUID();
  await referenceDay(repo, user);
  const range = { from: 420 * 60, to: 645 * 60, timeZone: 'UTC' };
  const report = await summarizeTimeAtPlaces(user, range, repo);
  expect(report.totalSeconds).toBe(180 * 60);
  expect(report.areas.map((a) => [a.areaId, a.seconds, a.arrivals])).toEqual([
    ['Courts', 7200, 1],
    ['Home', 3600, 1],
  ]);
  expect(
    (await Array.fromAsync(repo.streamAreaEvents(user, 500 * 60, 620 * 60))).map((e) => e.tst),
  ).toEqual([500 * 60, 501 * 60]);
  const clipped = await summarizeTimeAtPlaces(
    user,
    { ...range, from: 510 * 60, to: 520 * 60 },
    repo,
  );
  expect(clipped.visits[0]).toMatchObject({
    enteredAt: 500 * 60,
    exitedAt: 620 * 60,
    seconds: 600,
    flags: ['clipped'],
  });
  const open = await summarizeTimeAtPlaces(user, { ...range, to: 700 * 60 }, repo);
  expect(open.visits.at(-1)).toMatchObject({
    status: 'open',
    seconds: 0,
    flags: ['provisional', 'stale-open'],
  });
}
test('SQLite visit query contract', async () => {
  const store = sqlite();
  try {
    await contract(store.repo);
  } finally {
    store.close();
  }
});
test.skipIf(!postgresTestUrl)('Postgres visit query contract', async () => {
  const repo = new PostgresLocationRepository(new SQL(postgresTestUrl!));
  try {
    await repo.migrate();
    await contract(repo);
  } finally {
    await repo.close();
  }
});
test('local days split midnight and include DST gaps and folds; nested areas count once', async () => {
  const { repo, close } = sqlite();
  try {
    for (const [date, hours] of [
      ['2026-03-08', 23],
      ['2026-11-01', 25],
    ] as const) {
      const timeZone = 'America/New_York';
      const day = zonedDayRange(date, timeZone);
      for (const [id, start, end] of [
        ['club', day.from - 600, day.to],
        ['court', day.from, day.from + 1200],
      ] as const) {
        for (const [tst, type] of [
          [start, 'area.entered'],
          [end, 'area.exited'],
        ] as const)
          repo.saveAreaEvent({ _type: type, userId: date, areaId: id, tst, lat: 0, lon: 0 });
      }
      repo.saveAreaEvent({
        _type: 'area.exited',
        userId: date,
        areaId: 'unknown',
        tst: day.from,
        lat: 0,
        lon: 0,
      });
      const report = await summarizeTimeAtPlaces(
        date,
        { ...day, from: day.from - 600, timeZone },
        repo,
      );
      expect(report.days.map((d) => d.seconds)).toEqual([600, hours * 3600]);
      expect(report.areas.every((a) => a.overlapping)).toBe(true);
      expect(report.visits.find((v) => v.areaId === 'unknown')?.flags).toEqual(['unmatched-exit']);
      const midnight = await summarizeTimeAtPlaces(
        date,
        { from: day.from - 600, to: day.from + 1200, timeZone, areaId: 'club' },
        repo,
      );
      expect(midnight.days.map((d) => [d.seconds, d.arrivals])).toEqual([
        [600, 1],
        [1200, 0],
      ]);
    }
  } finally {
    close();
  }
});
test('dashboard place drill-down and return preserve the selected dates', async () => {
  const { repo, close } = sqlite();
  await referenceDay(repo, 'AB');
  const app = express();
  registerVisitDashboard(app, repo, () => true);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw Error('Missing port');
  const origin = 'http://127.0.0.1:' + addr.port;
  const page = async (path: string) => {
    const url = new URL(path, origin + '/visit-dashboard');
    const window = new Window({ url: url.href });
    window.document.body.innerHTML = await (await fetch(url)).text();
    return window.document;
  };
  try {
    const dashboard = await page('/visit-dashboard?userId=AB&from=1970-01-01&to=1970-01-01&tz=UTC');
    expect(dashboard.body.textContent).toContain('Partial history');
    const areaId = 'Courts & "Club" <West>';
    const filtered = await page('?' + new URLSearchParams({ userId: 'AB', areaId }));
    const selected = filtered.querySelector('select[name=areaId] option[selected]');
    expect(selected?.getAttribute('value')).toBe(areaId);
    expect(selected?.textContent).toBe(areaId);
    const drill = await page(
      dashboard.querySelector('a[href*="place=Courts"]')!.getAttribute('href')!,
    );
    expect(drill.querySelectorAll('.table-scroll table tr')).toHaveLength(2);
    expect(drill.querySelector('.table-scroll table')!.textContent).toContain('2h 0m 0s');
    const back = await page(drill.querySelector('#visits + a')!.getAttribute('href')!);
    expect(back.querySelector('input[name=from]')!.getAttribute('value')).toBe('1970-01-01');
    expect(back.querySelectorAll('.table-scroll table tr')).toHaveLength(4);
    expect((await page('/visit-dashboard?userId=empty')).body.textContent).toContain('No visits');
    expect((await fetch(origin + '/visits?userId=AB&from=x&to=4')).status).toBe(422);
    expect(
      await (await fetch(origin + '/analytics/summary?userId=AB&from=25200&to=38700')).json(),
    ).toMatchObject({ totalSeconds: 10800 });
    close();
    expect((await page('/visit-dashboard?userId=AB')).body.textContent).toContain(
      'could not be loaded',
    );
  } finally {
    server.close();
  }
});

/** A week ending on the day clocks fall back, so one of its days is 25 hours long. */
const WEEK = { firstDay: '2026-10-26', lastDay: '2026-11-01', timeZone: 'America/New_York' };
const weekWindow = () => ({
  from: zonedDayRange(WEEK.firstDay, WEEK.timeZone).from,
  to: zonedDayRange(WEEK.lastDay, WEEK.timeZone).to,
  timeZone: WEEK.timeZone,
});

type Interval = { areaId: string; enter: number; exit: number };

/**
 * Seeded closed visits to four areas, each area's back to back, so visits to
 * different areas overlap freely. Some start before the window and some end
 * after it.
 */
function randomVisits(seed: number, from: number, to: number): Interval[] {
  let state = seed;
  const random = () => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return state / 2 ** 32;
  };
  const intervals: Interval[] = [];
  for (const areaId of ['home', 'work', 'club', 'court']) {
    let t = from - Math.floor(random() * 86_400);
    while (t < to + 3600) {
      const enter = t + Math.floor(random() * 6 * 3600);
      const exit = enter + 60 + Math.floor(random() * 10 * 3600);
      intervals.push({ areaId, enter, exit });
      t = exit + 1;
    }
  }
  return intervals;
}

async function saveVisits(repo: Store, userId: string, intervals: Interval[]) {
  for (const { areaId, enter, exit } of intervals) {
    for (const [tst, type] of [
      [enter, 'area.entered'],
      [exit, 'area.exited'],
    ] as const)
      await repo.saveAreaEvent({ _type: type, userId, areaId, tst, lat: 0, lon: 0 });
  }
}

/** Totals worked out second by second from the intervals, independently of the summary. */
function countSeconds(
  intervals: Interval[],
  window: { from: number; to: number; timeZone: string },
) {
  const covered = new Uint8Array(window.to - window.from);
  const areas = new Map<string, { seconds: number; arrivals: number }>();
  const days = new Map<string, { seconds: number; arrivals: number }>();
  for (const { areaId, enter, exit } of intervals) {
    if (exit <= window.from || enter >= window.to) continue;
    const [start, end] = [Math.max(enter, window.from), Math.min(exit, window.to)];
    const area = areas.get(areaId) ?? { seconds: 0, arrivals: 0 };
    areas.set(areaId, area);
    area.seconds += end - start;
    covered.fill(1, start - window.from, end - window.from);
    if (enter >= window.from) {
      area.arrivals++;
      const date = zonedDateKey(enter * 1000, window.timeZone);
      const day = days.get(date) ?? { seconds: 0, arrivals: 0 };
      days.set(date, { ...day, arrivals: day.arrivals + 1 });
    }
  }
  for (let date = WEEK.firstDay; date <= WEEK.lastDay; date = addDays(date, 1)) {
    const range = zonedDayRange(date, window.timeZone);
    let seconds = 0;
    for (let t = range.from; t < range.to; t++) seconds += covered[t - window.from]!;
    const day = days.get(date) ?? { seconds: 0, arrivals: 0 };
    if (seconds || day.arrivals) days.set(date, { ...day, seconds });
  }
  return {
    totalSeconds: covered.reduce((sum, second) => sum + second, 0),
    areas: Object.fromEntries(areas),
    days: Object.fromEntries([...days].sort(([a], [b]) => a.localeCompare(b))),
  };
}

test('weekly totals reconcile exactly to the visits underneath them, across seeds', async () => {
  const window = weekWindow();
  let sawOverlap = false;
  for (let seed = 1; seed <= 10; seed++) {
    const { repo, close } = sqlite();
    try {
      const intervals = randomVisits(seed, window.from, window.to);
      await saveVisits(repo, 'W1', intervals);
      const report = await summarizeTimeAtPlaces('W1', window, repo);
      const counted = countSeconds(intervals, window);

      expect(report.totalSeconds).toBe(counted.totalSeconds);
      expect(
        Object.fromEntries(
          report.days.map(({ date, seconds, arrivals }) => [date, { seconds, arrivals }]),
        ),
      ).toEqual(counted.days);
      expect(
        Object.fromEntries(
          report.areas.map(({ areaId, seconds, arrivals }) => [areaId, { seconds, arrivals }]),
        ),
      ).toEqual(counted.areas);
      // Each area's total is the sum of its own visits as reported.
      for (const area of report.areas) {
        const own = report.visits.filter((visit) => visit.areaId === area.areaId);
        expect(own.reduce((sum, visit) => sum + visit.seconds, 0)).toBe(area.seconds);
      }
      const areaSum = report.areas.reduce((sum, area) => sum + area.seconds, 0);
      if (areaSum > report.totalSeconds) {
        sawOverlap = true;
        expect(report.areas.some((area) => area.overlapping)).toBe(true);
      }
    } finally {
      close();
    }
  }
  expect(sawOverlap).toBe(true);
});

test('the dashboard shows exactly the totals /analytics/summary gives for the same week', async () => {
  const { repo, close } = sqlite();
  const window = weekWindow();
  await saveVisits(repo, 'W1', randomVisits(3, window.from, window.to));
  const app = express();
  registerVisitDashboard(app, repo, () => true);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw Error('Missing port');
  const origin = `http://127.0.0.1:${address.port}`;
  try {
    const query = { userId: 'W1', tz: WEEK.timeZone };
    const response = await fetch(
      `${origin}/analytics/summary?${new URLSearchParams({ ...query, from: String(window.from), to: String(window.to) })}`,
    );
    const summary = (await response.json()) as Omit<
      Awaited<ReturnType<typeof summarizeTimeAtPlaces>>,
      'visits'
    >;
    const url = `${origin}/visit-dashboard?${new URLSearchParams({ ...query, from: WEEK.firstDay, to: WEEK.lastDay })}`;
    const page = new Window({ url });
    page.document.body.innerHTML = await (await fetch(url)).text();
    const document = page.document;
    const duration = (n: number) =>
      `${Math.floor(n / 3600)}h ${Math.floor((n % 3600) / 60)}m ${n % 60}s`;
    const table = (caption: string) =>
      [...document.querySelectorAll('table')]
        .find((candidate) => candidate.querySelector('caption')?.textContent === caption)!
        .querySelectorAll('tr td:first-child')
        .values()
        .map((cell) => [...cell.parentElement!.children].map((td) => td.textContent!.trim()))
        .toArray();

    expect(summary.areas.length).toBeGreaterThan(1);
    expect(document.querySelector('h2 + p')!.textContent).toBe(duration(summary.totalSeconds));
    expect(table('Daily time at places')).toEqual(
      summary.days.map((day) => [day.date, duration(day.seconds), String(day.arrivals)]),
    );
    expect(table('Places ranked by time')).toEqual(
      summary.areas.map((area) => [
        `${area.name}${area.overlapping ? ' (overlapping)' : ''}`,
        duration(area.seconds),
        String(area.arrivals),
      ]),
    );
  } finally {
    server.close();
    close();
  }
});
