import { describe, expect, test } from 'bun:test';
import {
  buildLocationPointView,
  thinEvenly,
  type LocationPointFeature,
} from '@/application/build-location-point-view.ts';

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
    expect(view.firstLabel).toBe('Tue, Nov 14, 5:13 PM');
    expect(view.lastLabel).toBe('Tue, Nov 14, 5:15 PM');
    expect(view.featureCollection.features[0]!.geometry.type).toBe('LineString');
    expect(dots(view).map((dot) => dot.properties.age)).toEqual([0, 0.5, 1]);
    expect(dots(view)[0]!.properties).toEqual({
      tst: TST,
      isoTime: '2023-11-14T22:13:20.000Z',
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

  test('thins past the limit but counts every fix', () => {
    const view = buildLocationPointView('AB', fixes(1_000), { limit: 100 });

    expect(view.total).toBe(1_000);
    expect(view.shown).toBe(100);
    expect(dots(view)).toHaveLength(100);
    expect(dots(view).at(-1)!.properties.tst).toBe(TST + 999 * 60);
  });

  test('is empty with no fixes', () => {
    const view = buildLocationPointView('AB', []);

    expect(view).toEqual({
      userId: 'AB',
      timeZone: 'UTC',
      total: 0,
      shown: 0,
      featureCollection: { type: 'FeatureCollection', features: [] },
    });
  });
});
