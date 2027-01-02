import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { AREA_TRIP_ALGORITHM_VERSION, readAreaTrips } from '@/application/read-area-trips.ts';
import type { GeofenceEvent } from '@/domain/events.ts';
import { runMigrations } from '@/infrastructure/persistence/migrate.ts';
import { SqliteLocationRepository } from '@/repository/location-repository/sqlite.repository.ts';
import { buildArea } from '@/test/factories.ts';
import { referenceDay } from '@/test/scenarios/catalog/reference-day.ts';
import { runScenario } from '@/test/scenarios/scenario-runner.ts';

/** A degree of longitude on the equator, where every fix here lies (meters). */
const METERS_PER_DEGREE = 111_320;

let db: Database;
let repo: SqliteLocationRepository;

beforeEach(() => {
  db = new Database(':memory:');
  runMigrations(db);
  repo = new SqliteLocationRepository(db);
});

afterEach(() => db.close());

function saveEvent(type: GeofenceEvent['_type'], areaId: string, tst: number): void {
  repo.saveAreaEvent({ _type: type, areaId, userId: 'u', lat: 0, lon: 0, tst });
}

/** A fix `meters` east of the origin. */
function saveFix(tst: number, meters: number, acc = 10): void {
  repo.saveLocation({
    _type: 'location',
    tid: 'u',
    tst,
    lat: 0,
    lon: meters / METERS_PER_DEGREE,
    acc,
  });
}

/** Fixes a minute apart from `from` to `to`, moving steadily from `fromMeters` to `toMeters`. */
function saveDrive(from: number, to: number, fromMeters: number, toMeters: number): void {
  for (let tst = from; tst <= to; tst += 60) {
    saveFix(tst, fromMeters + ((toMeters - fromMeters) * (tst - from)) / (to - from));
  }
}

/** Home, then a drive of 3 km to Work from 1 000 to 1 600. */
function saveCommute(): void {
  saveEvent('area.entered', 'home', 0);
  saveEvent('area.exited', 'home', 1_000);
  saveEvent('area.entered', 'work', 1_600);
}

test('the reference day gives two trips, of 20 and 25 minutes, measured along their fixes', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'area-trips-'));
  try {
    const dbPath = join(dir, 'day.db');
    await runScenario(referenceDay, { dbPath, geofence: { kind: 'replay' } });
    const day = new Database(dbPath, { readonly: true });
    try {
      const trips = await readAreaTrips(
        new SqliteLocationRepository(day, { readOnly: true }),
        'R1',
        [],
      );

      expect(trips.map((trip) => [trip.status, trip.elapsedSeconds, trip.unknownSeconds])).toEqual([
        ['complete', 20 * 60, 0],
        ['complete', 25 * 60, 0],
      ]);
      for (const trip of trips) {
        // The courts are about 6 km from home, by the simulated road.
        expect(trip.distanceMeters).toBeGreaterThan(5_000);
        expect(trip.distanceMeters).toBeLessThan(7_000);
        expect(trip.segments).toHaveLength(1);
        expect(trip.reasons).toEqual([]);
        expect(trip.origin.entryEventId).toBeNumber();
        expect(trip.destination?.entryEventId).toBeNumber();
      }
      // The visit one trip arrives for is the one the next leaves.
      expect(trips[1]!.origin.entryEventId).toBe(trips[0]!.destination!.entryEventId!);
    } finally {
      day.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('a trip', () => {
  test('with fixes all the way is complete, with the distance along them', async () => {
    saveCommute();
    saveDrive(1_000, 1_600, 0, 3_000);

    const [trip] = await readAreaTrips(repo, 'u', []);

    expect(trip).toMatchObject({
      userId: 'u',
      origin: { areaId: 'home', entryEventId: 1 },
      destination: { areaId: 'work', entryEventId: 3 },
      startedAt: 1_000,
      endedAt: 1_600,
      elapsedSeconds: 600,
      observedSeconds: 600,
      unknownSeconds: 0,
      status: 'complete',
      reasons: [],
      algorithmVersion: AREA_TRIP_ALGORITHM_VERSION,
    });
    expect(trip!.distanceMeters).toBeCloseTo(3_000, -1);
    expect(trip!.segments).toHaveLength(1);
    expect(trip!.segments[0]).toHaveLength(11);
  });

  test('through an outage is incomplete, with no distance and the lost time unknown', async () => {
    saveCommute();
    saveDrive(1_000, 1_180, 0, 900);
    // Nothing for the seven minutes from 1 180 to 1 600.
    saveFix(1_600, 3_000);

    const [trip] = await readAreaTrips(repo, 'u', []);

    expect(trip).toMatchObject({
      status: 'incomplete',
      distanceMeters: null,
      elapsedSeconds: 600,
      observedSeconds: 180,
      unknownSeconds: 420,
      reasons: ['gap'],
    });
    expect(trip!.segments.map((segment) => segment.length)).toEqual([4, 1]);
  });

  test('breaks its route at a jump no one could make, and says so', async () => {
    saveCommute();
    saveDrive(1_000, 1_600, 0, 3_000);
    // 50 km off, a second after a fix on the road.
    saveFix(1_301, 50_000);

    const [trip] = await readAreaTrips(repo, 'u', []);

    expect(trip).toMatchObject({ status: 'incomplete', distanceMeters: null, reasons: ['jump'] });
    expect(trip!.segments.map((segment) => segment.length)).toEqual([6, 1, 5]);
  });

  test('leaves out fixes too inaccurate to use, and says so', async () => {
    saveCommute();
    saveDrive(1_000, 1_600, 0, 3_000);
    saveFix(1_330, 50_000, 500);

    const [trip] = await readAreaTrips(repo, 'u', []);

    expect(trip).toMatchObject({ status: 'complete', reasons: ['low-accuracy'] });
    expect(trip!.distanceMeters).toBeCloseTo(3_000, -1);
  });

  test('with fixes that stop short of arriving is incomplete: the rest of the way is unknown', async () => {
    saveCommute();
    saveDrive(1_000, 1_300, 0, 1_500);

    const [trip] = await readAreaTrips(repo, 'u', []);

    expect(trip).toMatchObject({
      status: 'incomplete',
      distanceMeters: null,
      observedSeconds: 300,
      unknownSeconds: 300,
      reasons: ['gap'],
    });
  });

  test('arrives for the visit that began then, not an earlier one to the same area', async () => {
    saveCommute();
    saveEvent('area.exited', 'work', 5_000);
    saveEvent('area.entered', 'home', 5_600);

    const [there, back] = await readAreaTrips(repo, 'u', []);

    expect(there!.origin).toEqual({ areaId: 'home', entryEventId: 1 });
    expect(back!.origin).toEqual({ areaId: 'work', entryEventId: 3 });
    expect(back!.destination).toEqual({ areaId: 'home', entryEventId: 5 });
  });

  test('known only from the area events is estimated, with no distance and no route', async () => {
    saveCommute();

    const [trip] = await readAreaTrips(repo, 'u', []);

    expect(trip).toMatchObject({
      status: 'estimated',
      distanceMeters: null,
      observedSeconds: 0,
      unknownSeconds: 600,
      segments: [],
      reasons: ['no-path'],
    });
  });

  test('from a stay the history starts part-way through is incomplete: its start was never seen', async () => {
    saveEvent('area.exited', 'home', 1_000);
    saveEvent('area.entered', 'work', 1_600);
    saveDrive(1_000, 1_600, 0, 3_000);

    const [trip] = await readAreaTrips(repo, 'u', []);

    expect(trip).toMatchObject({
      origin: { areaId: 'home', entryEventId: null },
      status: 'incomplete',
      distanceMeters: null,
      reasons: ['missing-origin'],
    });
  });

  test('still under way has no destination, and runs to the latest fix', async () => {
    saveEvent('area.entered', 'home', 0);
    saveEvent('area.exited', 'home', 1_000);
    saveDrive(1_000, 1_300, 0, 1_500);

    const [trip] = await readAreaTrips(repo, 'u', []);

    expect(trip).toMatchObject({
      destination: null,
      endedAt: null,
      elapsedSeconds: 300,
      status: 'incomplete',
      distanceMeters: null,
      reasons: ['missing-destination'],
    });
  });

  test('across midnight is read whole, by when it set off', async () => {
    const midnight = 86_400;
    saveEvent('area.entered', 'home', 0);
    saveEvent('area.exited', 'home', midnight - 300);
    saveEvent('area.entered', 'work', midnight + 300);
    saveDrive(midnight - 300, midnight + 300, 0, 3_000);

    const day = await readAreaTrips(repo, 'u', [], { from: 0, to: midnight });
    const nextDay = await readAreaTrips(repo, 'u', [], { from: midnight, to: 2 * midnight });

    expect(day).toHaveLength(1);
    expect(day[0]).toMatchObject({ endedAt: midnight + 300, status: 'complete' });
    expect(nextDay).toEqual([]);
  });
});

describe('reading trips', () => {
  const NEIGHBOURHOOD = buildArea({ id: 'neighbourhood', radius: 1_000 });
  const HOME = buildArea({ id: 'home', radius: 50 });
  const WORK = buildArea({ id: 'work', radius: 100 });

  test('by arrival includes a trip under way when the period began, and one still under way', async () => {
    saveCommute();
    saveEvent('area.exited', 'work', 5_000);

    const trips = await readAreaTrips(repo, 'u', [], { from: 1_500, to: 6_000, by: 'endedAt' });

    expect(trips.map((trip) => [trip.startedAt, trip.endedAt])).toEqual([
      [1_000, 1_600],
      [5_000, null],
    ]);
    expect(await readAreaTrips(repo, 'u', [], { from: 1_500, to: 6_000 })).toHaveLength(1);
  });

  test('names each stay after all its areas, whatever the period read', async () => {
    saveEvent('area.entered', 'work', 0);
    saveEvent('area.exited', 'work', 1_000);
    saveEvent('area.entered', 'neighbourhood', 1_600);
    // Home is entered after the period, and names the stay the trip arrived in.
    saveEvent('area.entered', 'home', 3_000);
    const areas = [NEIGHBOURHOOD, HOME, WORK];

    const [windowed] = await readAreaTrips(repo, 'u', areas, { from: 0, to: 2_000 });

    expect(windowed!.destination).toEqual({ areaId: 'home', entryEventId: 4 });
    expect(await readAreaTrips(repo, 'u', areas)).toEqual([windowed!]);
  });

  test('keeps a short round trip only when it went far enough', async () => {
    saveEvent('area.entered', 'home', 0);
    saveEvent('area.exited', 'home', 1_000);
    saveEvent('area.entered', 'home', 1_180);
    saveEvent('area.exited', 'home', 2_000);
    saveEvent('area.entered', 'home', 2_180);
    saveDrive(1_000, 1_180, 0, 200);
    saveDrive(2_000, 2_180, 0, 600);
    const home = buildArea({ id: 'home', lat: 0, lon: 0, radius: 100 });

    const trips = await readAreaTrips(repo, 'u', [home]);

    expect(
      trips.map((trip) => [trip.origin.areaId, trip.destination?.areaId, trip.startedAt]),
    ).toEqual([['home', 'home', 2_000]]);
  });

  test('on a route, only trips that left its first area as they set off, into its last', async () => {
    saveEvent('area.entered', 'neighbourhood', 0);
    saveEvent('area.entered', 'home', 100);
    saveEvent('area.exited', 'home', 500);
    saveEvent('area.exited', 'neighbourhood', 1_000);
    saveEvent('area.entered', 'work', 1_600);
    const areas = [NEIGHBOURHOOD, HOME, WORK];
    const onRoute = (fromAreaId: string, toAreaId: string) =>
      readAreaTrips(repo, 'u', areas, { route: { fromAreaId, toAreaId } });

    // Named Home → Work, but Home was left before the trip set off.
    expect((await onRoute('neighbourhood', 'work')).map((trip) => trip.origin.areaId)).toEqual([
      'home',
    ]);
    expect(await onRoute('home', 'work')).toEqual([]);
    expect(await onRoute('neighbourhood', 'home')).toEqual([]);
  });

  test('on a route, its last area can be any area of the stay arrived in', async () => {
    saveEvent('area.entered', 'work', 0);
    saveEvent('area.exited', 'work', 1_000);
    saveEvent('area.entered', 'neighbourhood', 1_600);
    saveEvent('area.entered', 'home', 1_900);

    const trips = await readAreaTrips(repo, 'u', [NEIGHBOURHOOD, HOME, WORK], {
      route: { fromAreaId: 'work', toAreaId: 'neighbourhood' },
    });

    expect(trips.map((trip) => trip.destination?.areaId)).toEqual(['home']);
  });

  test('on a route, its first area must be one the trip left, not one it handed over to', async () => {
    // Walking from the Café into the Bookshop next door: the Café's exit comes after.
    saveEvent('area.entered', 'cafe', 0);
    saveEvent('area.entered', 'bookshop', 1_000);
    saveEvent('area.exited', 'cafe', 1_060);
    saveEvent('area.exited', 'bookshop', 2_000);
    saveEvent('area.entered', 'work', 2_600);
    const onRoute = (fromAreaId: string, toAreaId: string) =>
      readAreaTrips(repo, 'u', [], { route: { fromAreaId, toAreaId } });

    expect((await onRoute('cafe', 'bookshop')).map((trip) => trip.startedAt)).toEqual([1_000]);
    // The Bookshop visit spans the handover too, but the trip arrived there.
    expect((await onRoute('bookshop', 'bookshop')).length).toBe(0);
    expect((await onRoute('bookshop', 'work')).map((trip) => trip.startedAt)).toEqual([2_000]);
  });
});
