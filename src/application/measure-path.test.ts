import { describe, expect, test } from 'bun:test';
import {
  MAX_FIX_GAP_SECONDS,
  MAX_PLAUSIBLE_SPEED_MPS,
  measurePath,
} from '@/application/measure-path.ts';

/** A degree of longitude on the equator (meters). */
const METERS_PER_DEGREE = 111_320;

/** A fix `meters` east of the origin, on the equator. */
function fix(tst: number, meters: number, acc?: number) {
  return { lat: 0, lon: meters / METERS_PER_DEGREE, tst, ...(acc === undefined ? {} : { acc }) };
}

describe('measurePath', () => {
  test('joins fixes up to five minutes apart, and breaks the route after that', () => {
    const joined = measurePath([fix(0, 0), fix(MAX_FIX_GAP_SECONDS, 1_000)]);
    const broken = measurePath([fix(0, 0), fix(MAX_FIX_GAP_SECONDS + 1, 1_000)]);

    expect(joined.segments).toHaveLength(1);
    // Within a few meters: the haversine distance uses a slightly different earth.
    expect(joined.meters).toBeCloseTo(1_000, -1);
    expect(joined.observedSeconds).toBe(MAX_FIX_GAP_SECONDS);
    expect(broken).toMatchObject({ meters: 0, observedSeconds: 0, reasons: ['gap'] });
    expect(broken.segments).toHaveLength(2);
  });

  test('breaks the route where a fix is further than 360 km/h could reach', () => {
    const fast = measurePath([fix(0, 0), fix(10, 10 * MAX_PLAUSIBLE_SPEED_MPS - 20)]);
    const faster = measurePath([fix(0, 0), fix(10, 10 * MAX_PLAUSIBLE_SPEED_MPS + 20)]);

    expect(fast.segments).toHaveLength(1);
    expect(faster).toMatchObject({ meters: 0, reasons: ['jump'] });
    expect(faster.segments).toHaveLength(2);
  });

  test('leaves out fixes less accurate than 200 m, and the same fix twice', () => {
    const path = measurePath([fix(0, 0), fix(0, 0), fix(30, 5_000, 201), fix(60, 500, 200)]);

    expect(path.segments).toEqual([[fix(0, 0), { lat: 0, lon: 500 / METERS_PER_DEGREE, tst: 60 }]]);
    expect(path.reasons).toEqual(['low-accuracy']);
  });

  test('says each reason once, in the order first seen', () => {
    const path = measurePath([
      fix(0, 0),
      fix(1, 50_000),
      fix(1_000, 50_000),
      fix(1_001, 0),
      fix(5_000, 0),
    ]);

    expect(path.reasons).toEqual(['jump', 'gap']);
  });
});
