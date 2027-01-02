import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import {
  decodeHistoryCursor,
  encodeHistoryCursor,
  markGaps,
  readHistoryPointPage,
  type HistoryPoint,
  type HistoryPointCursor,
} from '@/application/read-history-points.ts';
import { runMigrations } from '@/infrastructure/persistence/migrate.ts';
import { SqliteLocationRepository } from '@/repository/location-repository/sqlite.repository.ts';

const MINUTE = 60;

describe('markGaps', () => {
  const fix = (tst: number, acc?: number) => ({ lat: 0, lon: tst / 1e6, tst, acc });

  test('marks a reliable fix more than five minutes after the reliable one before it', () => {
    const points = markGaps([fix(0), fix(300), fix(601), fix(661)]);

    expect(points.map((point) => point.gapSeconds)).toEqual([null, null, 301, null]);
  });

  test('measures gaps between reliable fixes only, and never marks an inaccurate one', () => {
    const points = markGaps([fix(0, 10), fix(200, 900), fix(400, 250), fix(500, 200)]);

    expect(points.map(({ isReliable, gapSeconds }) => [isReliable, gapSeconds])).toEqual([
      [true, null],
      [false, null],
      [false, null],
      // The inaccurate fixes in between don't close the gap.
      [true, 500],
    ]);
  });

  test('counts a fix without an accuracy as reliable, and says it had none', () => {
    const [point] = markGaps([{ lat: 1, lon: 2, tst: 3 }]);

    expect(point).toEqual({
      tst: 3,
      lat: 1,
      lon: 2,
      acc: null,
      isReliable: true,
      gapSeconds: null,
    });
  });

  test('measures the first gap from a reliable fix it is told came before', () => {
    expect(markGaps([fix(1_000)], { lastReliableTst: 0 })[0]!.gapSeconds).toBe(1_000);
    expect(markGaps([fix(1_000)], { lastReliableTst: 800 })[0]!.gapSeconds).toBeNull();
  });
});

describe('readHistoryPointPage', () => {
  let db: Database;
  let repo: SqliteLocationRepository;

  beforeEach(() => {
    db = new Database(':memory:');
    runMigrations(db);
    repo = new SqliteLocationRepository(db);
  });

  afterEach(() => db.close());

  /** A fix at `tst`, `east` thousandths of a degree east, so fixes in one second differ. */
  function save(tst: number, east = 0, acc = 10, tid = 'u'): void {
    repo.saveLocation({ _type: 'location', tid, tst, lat: 0, lon: east / 1000, acc });
  }

  async function readAll(window: { from: number; to: number }, limit: number) {
    const pages: HistoryPoint[][] = [];
    let cursor: HistoryPointCursor | undefined;
    do {
      const page = await readHistoryPointPage(repo, 'u', window, {
        ...(cursor ? { cursor } : {}),
        limit,
      });
      pages.push(page.points);
      cursor = page.nextCursor ?? undefined;
      // Through its text, as a client would send it back.
      if (cursor) cursor = decodeHistoryCursor(encodeHistoryCursor(cursor), window)!;
    } while (cursor);
    return pages;
  }

  test('pages return every fix exactly once, in order, however they split', async () => {
    // Three fixes in one second, two in another, and some on their own.
    for (const [tst, east] of [
      [100, 0],
      [200, 1],
      [200, 2],
      [200, 3],
      [300, 4],
      [400, 5],
      [400, 6],
      [500, 7],
    ] as const) {
      save(tst, east);
    }
    const everything = (await readAll({ from: 0, to: 1_000 }, 1_000)).flat();
    expect(everything.map((point) => point.lon * 1000)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);

    for (const limit of [1, 2, 3, 4, 7, 8]) {
      const pages = await readAll({ from: 0, to: 1_000 }, limit);
      expect(pages.flat()).toEqual(everything);
      expect(pages.every((page) => page.length <= limit)).toBe(true);
      expect(pages).toHaveLength(Math.ceil(8 / limit));
    }
  });

  test("reads only the user's fixes in the half-open window", async () => {
    save(99);
    save(100, 1);
    save(150, 2, 10, 'someone-else');
    save(199, 3);
    save(200, 4);

    const [page] = await readAll({ from: 100, to: 200 }, 10);

    expect(page!.map((point) => point.tst)).toEqual([100, 199]);
  });

  test('marks a gap that falls between two pages', async () => {
    save(0);
    save(30 * MINUTE, 1);

    const pages = await readAll({ from: 0, to: 3_600 }, 1);

    expect(pages.map((page) => page[0]!.gapSeconds)).toEqual([null, 30 * MINUTE]);
  });

  test('keeps the last reliable fix through a page of inaccurate ones', async () => {
    save(0);
    save(60, 1, 900);
    save(120, 2, 900);
    save(900, 3);

    const pages = await readAll({ from: 0, to: 3_600 }, 1);

    expect(pages.flat().map((point) => point.gapSeconds)).toEqual([null, null, null, 900]);
  });

  test('a fix stored later in the second a page ended on still comes, on the next page', async () => {
    save(100, 0);
    save(100, 1);
    const first = await readHistoryPointPage(repo, 'u', { from: 0, to: 1_000 }, { limit: 1 });
    save(100, 2);

    const rest = await readHistoryPointPage(
      repo,
      'u',
      { from: 0, to: 1_000 },
      { cursor: first.nextCursor!, limit: 10 },
    );

    expect([...first.points, ...rest.points].map((point) => point.lon * 1000)).toEqual([0, 1, 2]);
    expect(rest.nextCursor).toBeNull();
  });

  test('says there is no next page when the last one is exactly full', async () => {
    save(100);
    save(200, 1);

    const page = await readHistoryPointPage(repo, 'u', { from: 0, to: 1_000 }, { limit: 2 });

    expect(page.points).toHaveLength(2);
    expect(page.nextCursor).toBeNull();
  });
});

describe('history cursors', () => {
  const window = { from: 100, to: 200 };

  test('read back as they were written', () => {
    for (const cursor of [
      { tst: 150, seen: 1, lastReliableTst: null },
      { tst: 199, seen: 3, lastReliableTst: 120 },
    ]) {
      expect(decodeHistoryCursor(encodeHistoryCursor(cursor), window)).toEqual(cursor);
    }
  });

  test('are refused when made up, changed, or from outside the window', () => {
    const valid = encodeHistoryCursor({ tst: 150, seen: 1, lastReliableTst: 120 });
    const text = (raw: string) => Buffer.from(raw).toString('base64url');

    expect(decodeHistoryCursor(valid, window)).not.toBeNull();
    for (const cursor of [
      '',
      'not a cursor!',
      text('150:1:120'),
      text('2:150:1:120'),
      text('1:150:0:'),
      text('1:150:1:151'),
      text('1:150:1:99'),
      text('1:-1:1:'),
      encodeHistoryCursor({ tst: 200, seen: 1, lastReliableTst: null }),
      encodeHistoryCursor({ tst: 99, seen: 1, lastReliableTst: null }),
      'A'.repeat(65),
    ]) {
      expect(decodeHistoryCursor(cursor, window)).toBeNull();
    }
  });
});
