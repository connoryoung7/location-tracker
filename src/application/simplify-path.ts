import { distanceMeters } from '@/application/replay-geofence.ts';
import type { Area } from '@/domain/types.ts';

type LatLon = { lat: number; lon: number };

/** The mean Earth radius (meters), for measuring how far a point is off a line. */
const EARTH_RADIUS_METERS = 6_371_008.8;

/** Runs of more points than this split no nearer an end than a quarter of the way in. */
const BALANCED_SPLIT_LENGTH = 64;

export type SimplifyPathOptions<Point> = {
  /**
   * Drops a point when the simplified line passes within this many meters of
   * it. Without one, a point goes only to make room under `limit`.
   */
  toleranceMeters?: number;
  /**
   * The most points to keep, in all the segments together: the points that
   * change the shape least go first. Points that must stay are kept past it.
   */
  limit?: number;
  /** Points to keep whatever the shape, such as where the route crosses into an area. */
  isKept?: (point: Point) => boolean;
};

/**
 * Simplifies a route for drawing, Douglas–Peucker style, one segment at a time:
 * each segment keeps its first and last point, so a route broken at a gap is
 * still broken in the same place, and every point `isKept` says. The points
 * left out are the ones the line passes closest to. Only for display: distance
 * and time are worked out from the original fixes.
 */
export function simplifyPath<Point extends LatLon>(
  segments: readonly (readonly Point[])[],
  { toleranceMeters, limit = Infinity, isKept = () => false }: SimplifyPathOptions<Point> = {},
): Point[][] {
  const weighed = segments.map((segment) => weighSegment(segment, isKept));

  // Each point that may go, with how far the line would pass from it.
  const candidates: { weight: number; order: number; segment: number; index: number }[] = [];
  let mustKeep = 0;
  weighed.forEach(({ weights, orders }, segment) => {
    weights.forEach((weight, index) => {
      if (weight === Infinity) mustKeep += 1;
      else if (toleranceMeters === undefined || weight > toleranceMeters) {
        candidates.push({ weight, order: orders[index]!, segment, index });
      }
    });
  });

  if (mustKeep + candidates.length > limit) {
    // Furthest off the line first; at the same distance, the point found first,
    // so a point never outlasts the one whose line it sits beside.
    candidates.sort((a, b) => b.weight - a.weight || a.order - b.order || a.segment - b.segment);
    candidates.length = Math.max(0, limit - mustKeep);
  }

  const isKeptAt = weighed.map(({ weights }) =>
    Array.from(weights, (weight) => weight === Infinity),
  );
  for (const { segment, index } of candidates) isKeptAt[segment]![index] = true;
  return segments.map((segment, s) => segment.filter((_, index) => isKeptAt[s]![index]));
}

/**
 * Weighs each point of a segment for Douglas–Peucker: a run of points is split
 * at the one furthest off the line between its ends, which weighs that far,
 * and it stays at any tolerance below its weight. A point is weighed no
 * heavier than the point whose split found it, since it can only stay if that
 * one does. The ends, and the points that must stay, weigh Infinity. `orders`
 * says which was found first, for breaking ties.
 */
function weighSegment<Point extends LatLon>(
  segment: readonly Point[],
  isKept: (point: Point) => boolean,
): { weights: number[]; orders: number[] } {
  const weights = segment.map((point, index) =>
    index === 0 || index === segment.length - 1 || isKept(point) ? Infinity : 0,
  );
  const orders = segment.map(() => 0);
  const { xs, ys } = project(segment);

  // Split at every point that stays, then the runs between them; iteratively,
  // as a long segment could nest too deep for recursion.
  const stack: [number, number, number][] = [];
  let previous = 0;
  for (let index = 1; index < segment.length; index += 1) {
    if (weights[index] === Infinity) {
      stack.push([previous, index, Infinity]);
      previous = index;
    }
  }

  let order = 0;
  while (stack.length > 0) {
    const [start, end, ceiling] = stack.pop()!;
    if (end - start < 2) continue;
    let furthest = start + 1;
    let furthestOffset = -1;
    for (let index = start + 1; index < end; index += 1) {
      const offset = offsetFromLine(xs, ys, index, start, end);
      if (offset > furthestOffset) {
        furthest = index;
        furthestOffset = offset;
      }
    }
    // A split near one end leaves nearly the whole run to scan again, which on
    // a long run flipping between two spots takes time growing with the square
    // of its length. So a long run splits at its middle instead, as heavy as
    // its furthest point: every point further off the line than the tolerance
    // still stays, at the cost of a few more points.
    let split = furthest;
    if (end - start > BALANCED_SPLIT_LENGTH) {
      const quarter = (end - start) / 4;
      if (furthest < start + quarter || furthest > end - quarter) {
        split = Math.round((start + end) / 2);
      }
    }
    const weight = Math.min(furthestOffset, ceiling);
    weights[split] = weight;
    orders[split] = order++;
    stack.push([start, split, weight], [split, end, weight]);
  }
  return { weights, orders };
}

/**
 * Meters east and north of the segment's first point, on a flat projection
 * around it: accurate enough to measure small offsets from a line. Longitude
 * is unwrapped, so a segment over the 180° meridian stays together.
 */
function project(segment: readonly LatLon[]): { xs: number[]; ys: number[] } {
  const rad = Math.PI / 180;
  const origin = segment[0];
  const metersPerDegreeLat = EARTH_RADIUS_METERS * rad;
  const metersPerDegreeLon = metersPerDegreeLat * Math.cos((origin?.lat ?? 0) * rad);
  const xs: number[] = [];
  const ys: number[] = [];
  let lon = origin?.lon ?? 0;
  segment.forEach((point, index) => {
    if (index > 0) {
      const delta = point.lon - segment[index - 1]!.lon;
      lon += delta > 180 ? delta - 360 : delta < -180 ? delta + 360 : delta;
    }
    xs.push((lon - origin!.lon) * metersPerDegreeLon);
    ys.push((point.lat - origin!.lat) * metersPerDegreeLat);
  });
  return { xs, ys };
}

/** How far point `index` is from the straight line between points `start` and `end` (meters). */
function offsetFromLine(
  xs: number[],
  ys: number[],
  index: number,
  start: number,
  end: number,
): number {
  const dx = xs[end]! - xs[start]!;
  const dy = ys[end]! - ys[start]!;
  const lengthSquared = dx * dx + dy * dy;
  // Along the line, clamped to it, so a route that doubles back keeps its turn.
  const share =
    lengthSquared === 0
      ? 0
      : Math.min(
          1,
          Math.max(
            0,
            ((xs[index]! - xs[start]!) * dx + (ys[index]! - ys[start]!) * dy) / lengthSquared,
          ),
        );
  return Math.hypot(xs[index]! - (xs[start]! + share * dx), ys[index]! - (ys[start]! + share * dy));
}

/**
 * The points on either side of every place the route goes into or out of one
 * of `areas`, in time order: inside is within the radius, as for the
 * geofence. Keeping them means a simplified route still crosses each
 * boundary where it did.
 */
export function findAreaCrossings<Point extends LatLon>(
  points: readonly Point[],
  areas: readonly Pick<Area, 'lat' | 'lon' | 'radius'>[],
): Set<Point> {
  const crossings = new Set<Point>();
  if (areas.length === 0) return crossings;
  // A box around each area, in degrees, so most points skip the exact distance.
  // Never smaller than the circle: a degree of latitude is at least 110 km, and
  // a degree of longitude is shortest at the box's edge nearest a pole.
  const boxes = areas.map((area) => {
    const lat = area.radius / 110_000 + 0.001;
    const cosine = Math.cos((Math.min(90, Math.abs(area.lat) + lat) * Math.PI) / 180);
    return { area, lat, lon: cosine < 0.01 ? 360 : lat / cosine };
  });
  let previous: boolean[] | undefined;
  points.forEach((point, index) => {
    const inside = boxes.map(({ area, lat, lon }) => {
      const lonDelta = Math.abs(point.lon - area.lon);
      return (
        Math.abs(point.lat - area.lat) <= lat &&
        Math.min(lonDelta, 360 - lonDelta) <= lon &&
        distanceMeters(area, point.lat, point.lon) <= area.radius
      );
    });
    if (previous?.some((wasInside, area) => wasInside !== inside[area])) {
      crossings.add(points[index - 1]!);
      crossings.add(point);
    }
    previous = inside;
  });
  return crossings;
}
