import { describe, expect, test } from 'bun:test';
import { findAreaCrossings, simplifyPath } from '@/application/simplify-path.ts';

/** A degree of latitude, near enough for placing test points (meters). */
const METERS_PER_DEGREE = 111_195;

/** A point `east` and `north` meters from the origin, on the equator. */
const at = (east: number, north = 0, id = `${east},${north}`) => ({
  id,
  lat: north / METERS_PER_DEGREE,
  lon: east / METERS_PER_DEGREE,
});

type Point = ReturnType<typeof at>;
const ids = (segments: Point[][]) => segments.map((segment) => segment.map((point) => point.id));

/** A seeded random walk, a point every ~20 m with a wander, so every run is the same. */
function walk(count: number, seed: number): Point[] {
  let state = seed;
  const random = () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
  let east = 0;
  let north = 0;
  let heading = 0;
  return Array.from({ length: count }, (_, index) => {
    heading += (random() - 0.5) * 1.2;
    east += Math.cos(heading) * 20;
    north += Math.sin(heading) * 20;
    return at(east, north, String(index));
  });
}

describe('simplifyPath', () => {
  test('keeps every point with neither a tolerance nor a limit, even repeats', () => {
    const segment = [at(0), at(0, 0, 'again'), at(10), at(20)];

    expect(simplifyPath([segment])).toEqual([segment]);
  });

  test('with a tolerance, drops points the line passes within it, and keeps the corners', () => {
    // East 100 m with a 1 m wobble, then a right angle north.
    const segment = [at(0), at(50, 1), at(100), at(100, 50), at(100, 100)];

    expect(ids(simplifyPath([segment], { toleranceMeters: 5 }))).toEqual([
      ['0,0', '100,0', '100,100'],
    ]);
    expect(ids(simplifyPath([segment], { toleranceMeters: 0.5 }))).toEqual([
      ['0,0', '50,1', '100,0', '100,100'],
    ]);
  });

  test('keeps the turn of a route that doubles back on itself', () => {
    const segment = [at(0), at(500), at(1_000), at(500, 1, 'back'), at(0, 1, 'home')];

    expect(ids(simplifyPath([segment], { toleranceMeters: 5 }))).toEqual([
      ['0,0', '1000,0', 'home'],
    ]);
    // Straight on past where it stops, then back: in line, but 500 m beyond the end.
    const overshoot = [at(0), at(1_000), at(500)];
    expect(ids(simplifyPath([overshoot], { toleranceMeters: 5 }))).toEqual([
      ['0,0', '1000,0', '500,0'],
    ]);
  });

  test('with a limit, keeps that many, the ones that shape the route most', () => {
    const segment = [at(0), at(50, 3), at(100), at(150, 40), at(200), at(250, 1), at(300)];

    expect(ids(simplifyPath([segment], { limit: 3 }))).toEqual([['0,0', '150,40', '300,0']]);
    expect(ids(simplifyPath([segment], { limit: 100 }))).toEqual([segment.map((p) => p.id)]);
  });

  test("keeps each segment's ends and every point it is told to, even past the limit", () => {
    const first = [at(0), at(10), at(20), at(30)];
    const second = [at(1_000), at(1_010), at(1_020, 0, 'kept'), at(1_030)];

    const simplified = simplifyPath([first, second], {
      limit: 2,
      isKept: (point) => point.id === 'kept',
    });

    expect(ids(simplified)).toEqual([
      ['0,0', '30,0'],
      ['1000,0', 'kept', '1030,0'],
    ]);
    expect(ids(simplifyPath([[at(5)]], { limit: 0 }))).toEqual([['5,0']]);
  });

  test('never keeps a point without the one whose split found it', () => {
    // The route bends out 10 m at `split`, which Douglas–Peucker finds first;
    // `found` is only 9 m off the whole line, but 10.8 m off the line to `split`.
    const segment = [at(0), at(10, -9, 'found'), at(50, 10, 'split'), at(100)];

    expect(ids(simplifyPath([segment], { limit: 3 }))).toEqual([['0,0', 'split', '100,0']]);
    expect(ids(simplifyPath([segment], { limit: 4 }))).toEqual([
      ['0,0', 'found', 'split', '100,0'],
    ]);
  });

  test('on a winding route, each limit keeps what the last did and matches Douglas–Peucker', () => {
    const segment = walk(400, 7);

    let previous = new Set<string>();
    for (const limit of [2, 3, 10, 50, 120, 399, 400]) {
      const [kept] = simplifyPath([segment], { limit });
      expect(kept).toHaveLength(limit);
      const keptIds = new Set(kept!.map((point) => point.id));
      expect([...previous].every((id) => keptIds.has(id))).toBe(true);
      previous = keptIds;
    }

    // The same points a tolerance gives, when it lands between two weights.
    for (const toleranceMeters of [1, 5, 20, 60]) {
      const [byTolerance] = simplifyPath([segment], { toleranceMeters });
      const [byLimit] = simplifyPath([segment], { limit: byTolerance!.length });
      expect(byLimit).toEqual(byTolerance!);
    }
  });

  test('every point left out is within the tolerance of the line drawn past it', () => {
    const segment = walk(3_000, 3);
    const xy = (point: Point) => [point.lon * METERS_PER_DEGREE, point.lat * METERS_PER_DEGREE];
    const offset = (point: Point, a: Point, b: Point) => {
      const [px, py] = xy(point);
      const [ax, ay] = xy(a);
      const [bx, by] = xy(b);
      const [dx, dy] = [bx! - ax!, by! - ay!];
      const share = Math.min(
        1,
        Math.max(0, ((px! - ax!) * dx + (py! - ay!) * dy) / (dx * dx + dy * dy || 1)),
      );
      return Math.hypot(px! - (ax! + share * dx), py! - (ay! + share * dy));
    };

    for (const toleranceMeters of [2, 10, 40]) {
      const [kept] = simplifyPath([segment], { toleranceMeters });
      const index = new Map(segment.map((point, at) => [point, at]));
      expect(kept!.length).toBeLessThan(segment.length);
      for (let k = 1; k < kept!.length; k += 1) {
        const [a, b] = [kept![k - 1]!, kept![k]!];
        for (let at = index.get(a)! + 1; at < index.get(b)!; at += 1) {
          expect(offset(segment[at]!, a, b)).toBeLessThanOrEqual(toleranceMeters + 1e-6);
        }
      }
    }
  });

  test('a long run flipping between two spots takes time in step with its length', () => {
    // The worst case for splitting at the furthest point: each split is next to an end.
    const segment = Array.from({ length: 50_000 }, (_, index) =>
      at(index * 10, (index % 2) * 50, String(index)),
    );

    const started = performance.now();
    const [kept] = simplifyPath([segment], { limit: 5_000 });

    expect(kept).toHaveLength(5_000);
    // Squared, it takes minutes.
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  test('keeps a segment over the 180° meridian together', () => {
    const segment = [
      { id: 'west', lat: 0, lon: 179.999 },
      { id: 'middle', lat: 0.000001, lon: -180 },
      { id: 'east', lat: 0, lon: -179.999 },
    ];

    expect(ids(simplifyPath([segment], { toleranceMeters: 5 }))).toEqual([['west', 'east']]);
  });
});

describe('findAreaCrossings', () => {
  const area = { lat: 0, lon: 0, radius: 100 };

  test('keeps the fixes either side of each time the route goes in or out', () => {
    const points = [at(-300), at(-150), at(-50), at(0), at(50), at(150), at(300)];

    expect([...findAreaCrossings(points, [area])].map((point) => point.id)).toEqual([
      '-150,0',
      '-50,0',
      '50,0',
      '150,0',
    ]);
  });

  test('counts each area, so moving between nested ones is a crossing too', () => {
    const inner = { lat: 0, lon: 0, radius: 20 };
    const points = [at(-50), at(-10), at(50)];

    expect(findAreaCrossings(points, [area]).size).toBe(0);
    expect([...findAreaCrossings(points, [area, inner])].map((point) => point.id)).toEqual([
      '-50,0',
      '-10,0',
      '50,0',
    ]);
  });

  test('uses the circle exactly, as the geofence does, not the box around it', () => {
    // Inside the box, outside the circle: on the diagonal, 141 m away.
    const corner = at(100, 100);
    const edge = at(99.9);

    // The corner is outside, like a point far away, and unlike the centre.
    expect(findAreaCrossings([corner, at(300)], [area]).size).toBe(0);
    expect(findAreaCrossings([corner, at(0)], [area]).size).toBe(2);
    expect(findAreaCrossings([edge, at(300)], [area]).size).toBe(2);
  });

  test('finds an area beside the 180° meridian from either side', () => {
    const dateLine = { lat: 0, lon: 180, radius: 500 };

    const points = [
      { lat: 0, lon: -179.99 },
      { lat: 0, lon: -179.999 },
      { lat: 0, lon: 179.999 },
      { lat: 0, lon: 179.99 },
    ];

    expect(findAreaCrossings(points, [dateLine])).toEqual(new Set(points));
  });

  test('finds nothing without areas', () => {
    expect(findAreaCrossings([at(0), at(10)], []).size).toBe(0);
  });
});
