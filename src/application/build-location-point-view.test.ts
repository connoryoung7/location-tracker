import { describe, expect, test } from 'bun:test';
import {
  buildLocationPointView,
  thinEvenly,
  type LocationPathFeature,
  type LocationPointFeature,
} from '@/application/build-location-point-view.ts';
import { findAreaCrossings } from '@/application/simplify-path.ts';

/** 2023-11-14T22:13:20Z: 5:13 PM in New York. */
const TST = 1_700_000_000;

function fixes(count: number) {
  return Array.from({ length: count }, (_, index) => ({
    lat: 42.36 + index * 0.001,
    lon: -71.06 + index * 0.001,
    tst: TST + index * 60,
  }));
}

function dots(view: ReturnType<typeof buildLocationPointView>) {
  return view.featureCollection.features.filter(
    (feature): feature is LocationPointFeature => feature.geometry.type === 'Point',
  );
}

function lines(view: ReturnType<typeof buildLocationPointView>) {
  return view.featureCollection.features.filter(
    (feature): feature is LocationPathFeature => feature.geometry.type === 'LineString',
  );
}

/** Each drawn line as the times of its points, found by position. */
function lineTimes(
  view: ReturnType<typeof buildLocationPointView>,
  locations: { lat: number; lon: number; tst: number }[],
) {
  const timeAt = new Map(locations.map((fix) => [`${fix.lon},${fix.lat}`, fix.tst]));
  return lines(view).map((line) =>
    line.geometry.coordinates.map(([lon, lat]) => timeAt.get(`${lon},${lat}`)),
  );
}

/** A day's seeded wander around the origin, a fix a minute: east and north in meters. */
function wander(count: number) {
  let state = 11;
  const random = () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
  let east = -3_000;
  let north = 0;
  let heading = 0;
  return Array.from({ length: count }, (_, index) => {
    heading += (random() - 0.45) * 0.8;
    east += Math.cos(heading) * 40;
    north += Math.sin(heading) * 40;
    return { lat: north / 111_195, lon: east / 111_195, tst: TST + index * 60 };
  });
}

describe('thinEvenly', () => {
  test('keeps everything under the limit', () => {
    expect(thinEvenly([1, 2, 3], 5)).toEqual([1, 2, 3]);
    expect(thinEvenly([1, 2, 3], 3)).toEqual([1, 2, 3]);
  });

  test('over the limit, keeps that many spread evenly, first and last included', () => {
    const items = Array.from({ length: 101 }, (_, index) => index);
    expect(thinEvenly(items, 5)).toEqual([0, 25, 50, 75, 100]);
    const thinned = thinEvenly(
      Array.from({ length: 41_230 }, (_, index) => index),
      5_000,
    );
    expect(thinned).toHaveLength(5_000);
    expect(thinned[0]).toBe(0);
    expect(thinned.at(-1)).toBe(41_229);
    expect(new Set(thinned).size).toBe(5_000);
  });

  test('handles a limit of one or none', () => {
    expect(thinEvenly([1, 2, 3], 1)).toEqual([1]);
    expect(thinEvenly([1, 2, 3], 0)).toEqual([]);
  });
});

describe('buildLocationPointView', () => {
  test('draws a dot per fix, shaded oldest to newest, over a line joining them', () => {
    const view = buildLocationPointView('AB', fixes(3), { timeZone: 'America/New_York' });

    expect(view.total).toBe(3);
    expect(view.shown).toBe(3);
    expect(view.gapCount).toBe(0);
    expect(view.firstLabel).toBe('Tue, Nov 14, 5:13 PM');
    expect(view.lastLabel).toBe('Tue, Nov 14, 5:15 PM');
    expect(view.featureCollection.features[0]!.geometry.type).toBe('LineString');
    expect(dots(view).map((dot) => dot.properties.age)).toEqual([0, 0.5, 1]);
    expect(dots(view)[0]!.properties).toEqual({
      tst: TST,
      isoTime: '2023-11-14T22:13:20.000Z',
      isReliable: true,
      age: 0,
    });
    expect(view.bounds).toEqual([-71.06, 42.36, -71.058, 42.362]);
  });

  test('carries the accuracy when the fix has one', () => {
    const view = buildLocationPointView('AB', [{ lat: 1, lon: 2, tst: TST, acc: 15 }]);

    expect(dots(view)[0]!.properties.acc).toBe(15);
    // One fix: no line, and it counts as the newest.
    expect(view.featureCollection.features).toHaveLength(1);
    expect(dots(view)[0]!.properties.age).toBe(1);
  });

  test('breaks the line where 30 minutes of fixes are missing, and says how long', () => {
    const all = fixes(90);
    const locations = all.filter((_, index) => index < 40 || index >= 70);

    const view = buildLocationPointView('AB', locations);

    expect(lineTimes(view, locations).map((line) => [line[0], line.at(-1)])).toEqual([
      [TST, TST + 39 * 60],
      [TST + 70 * 60, TST + 89 * 60],
    ]);
    expect(view.gapCount).toBe(1);
    const labelled = dots(view).filter((dot) => dot.properties.gapLabel);
    expect(labelled.map((dot) => [dot.properties.tst, dot.properties.gapLabel])).toEqual([
      [TST + 70 * 60, '31 min'],
    ]);
  });

  test('leaves an inaccurate fix off the line, as a dot only', () => {
    const locations = [...fixes(3)];
    locations[1] = { ...locations[1]!, acc: 900 } as (typeof locations)[number];

    const view = buildLocationPointView('AB', locations);

    expect(dots(view).map((dot) => dot.properties.isReliable)).toEqual([true, false, true]);
    expect(lines(view)[0]!.geometry.coordinates).toEqual([
      [-71.06, 42.36],
      [-71.058, 42.362],
    ]);
  });

  test('past the limit, keeps the shape with every gap endpoint and area crossing, and counts every fix', () => {
    const everything = wander(2_000);
    // Three outages, the last leaving the final fix on its own.
    const locations = everything.filter(
      (_, index) =>
        !(index >= 300 && index < 340) &&
        !(index >= 900 && index < 1_000) &&
        !(index >= 1_990 && index < 1_999),
    );
    // Areas on the way, so the route goes into and out of each.
    const areas = [200, 1_200, 1_700].map((index) => ({ ...everything[index]!, radius: 300 }));

    const view = buildLocationPointView('AB', locations, { limit: 150, areas });

    expect(view.total).toBe(locations.length);
    expect(view.gapCount).toBe(3);
    const shown = new Set(dots(view).map((dot) => dot.properties.tst));
    const drawn = new Set(lineTimes(view, locations).flat());
    const crossings = [...findAreaCrossings(locations, areas)].map((fix) => fix.tst);
    const gapEnds = [300, 900, 1_990].flatMap((index) => [
      everything[index - 1]!.tst,
      locations.find((fix) => fix.tst > everything[index - 1]!.tst)!.tst,
    ]);
    expect(crossings.length).toBeGreaterThanOrEqual(12);
    const lone = locations.at(-1)!.tst;
    for (const tst of [locations[0]!.tst, lone, ...gapEnds, ...crossings]) {
      expect(shown.has(tst)).toBe(true);
      // A fix on its own between a gap and the end is a dot, with no line to be on.
      expect(drawn.has(tst)).toBe(tst !== lone);
    }
    expect(view.shown).toBe(150);
    expect(lines(view)).toHaveLength(3);
  });

  test('past the limit, leaves out the inaccurate fixes before any on the line', () => {
    const locations = fixes(20).map((fix, index) => (index % 2 ? { ...fix, acc: 900 } : fix));

    const view = buildLocationPointView('AB', locations, { limit: 10 });

    expect(view.shown).toBe(10);
    expect(dots(view).every((dot) => dot.properties.isReliable)).toBe(true);
  });

  test('is empty with no fixes', () => {
    const view = buildLocationPointView('AB', []);

    expect(view).toEqual({
      userId: 'AB',
      timeZone: 'UTC',
      total: 0,
      shown: 0,
      gapCount: 0,
      featureCollection: { type: 'FeatureCollection', features: [] },
    });
  });
});
