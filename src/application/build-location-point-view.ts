import { resolveTimeZone } from '@/application/build-area-event-view.ts';
import { createMomentFormatter, formatTravelTime } from '@/application/build-area-move-view.ts';
import { markGaps, type HistoryPoint } from '@/application/read-history-points.ts';
import { findAreaCrossings, simplifyPath } from '@/application/simplify-path.ts';
import type { Area, LocationPayload } from '@/domain/types.ts';

/**
 * The most location fixes the Points view draws. Past this the browser slows
 * down, so a longer time frame is simplified to this many, keeping the shape
 * of the route and every point that must stay.
 */
export const POINT_LIMIT = 5_000;

/** One location fix, as a dot on the map. */
export type LocationPointFeature = {
  type: 'Feature';
  geometry: { type: 'Point'; coordinates: [number, number] };
  properties: {
    tst: number;
    isoTime: string;
    /** Accuracy in metres, when the phone sent one. */
    acc?: number;
    /** Whether it is accurate enough to be on the line; a fix that isn't is a dot only. */
    isReliable: boolean;
    /** How long there were no fixes before this one, such as `32 min`, when the line breaks here. */
    gapLabel?: string;
    /** How far through the time frame this one is, oldest 0 to newest 1; sets its shade. */
    age: number;
  };
};

/**
 * The faint line joining the shown reliable points in time order: one per
 * stretch without a gap, so an outage is a break, not a straight line.
 */
export type LocationPathFeature = {
  type: 'Feature';
  geometry: { type: 'LineString'; coordinates: [number, number][] };
  properties: Record<string, never>;
};

export type LocationPointView = {
  /** The user the points belong to, so the map can tell when the selection changed. */
  userId: string;
  timeZone: string;
  /** How many fixes the time frame has. */
  total: number;
  /** How many are drawn: all of them, or about {@link POINT_LIMIT} when simplified. */
  shown: number;
  /** How many times the fixes stop for more than five minutes, each a break in the line. */
  gapCount: number;
  /** The first and last fix, in the view's time zone; undefined with no fixes. */
  firstLabel?: string;
  lastLabel?: string;
  /** `[west, south, east, north]` around the shown points; undefined with none. */
  bounds?: [number, number, number, number];
  featureCollection: {
    type: 'FeatureCollection';
    features: (LocationPathFeature | LocationPointFeature)[];
  };
};

/**
 * Keeps `limit` items spread evenly through `items`, always the first and the
 * last: every item when there are no more than `limit`. Evenly by position, so
 * a busy afternoon keeps more of its fixes than a quiet night, as it has more.
 */
export function thinEvenly<T>(items: readonly T[], limit: number): T[] {
  if (items.length <= limit) return [...items];
  if (limit <= 0) return [];
  if (limit === 1) return [items[0]!];
  const step = (items.length - 1) / (limit - 1);
  return Array.from({ length: limit }, (_, index) => items[Math.round(index * step)]!);
}

export type LocationPointViewOptions = {
  /** IANA zone such as `America/New_York`. Unknown or missing zones fall back to UTC. */
  timeZone?: string;
  limit?: number;
  /** The user's areas: where the route crosses into or out of one is always drawn. */
  areas?: readonly Pick<Area, 'lat' | 'lon' | 'radius'>[];
};

/**
 * Turns a user's location fixes in a time frame, oldest first, into the dots and
 * lines the Points view draws. The lines join the reliable fixes and break at
 * every gap. Past the limit, the fixes that change the route's shape least are
 * left out, never the two either side of a gap or of an area's edge; the
 * inaccurate fixes, which are on no line, go first.
 */
export function buildLocationPointView(
  userId: string,
  locations: readonly Pick<LocationPayload, 'lat' | 'lon' | 'tst' | 'acc'>[],
  options: LocationPointViewOptions = {},
): LocationPointView {
  const timeZone = resolveTimeZone(options.timeZone);
  const formatMoment = createMomentFormatter(timeZone);
  const limit = options.limit ?? POINT_LIMIT;

  const points = markGaps(locations);
  const reliable = points.filter((point) => point.isReliable);
  const crossings = findAreaCrossings(reliable, options.areas ?? []);
  const routes = simplifyPath(splitAtGaps(reliable), {
    limit,
    isKept: (point) => crossings.has(point),
  });
  const onRoutes = routes.flat();
  const offRoutes = thinEvenly(
    points.filter((point) => !point.isReliable),
    Math.max(0, limit - onRoutes.length),
  );
  const isShown = new Set([...onRoutes, ...offRoutes]);
  const shown = points.filter((point) => isShown.has(point));

  const first = points[0];
  const last = points.at(-1);
  const span = first && last ? last.tst - first.tst : 0;

  const dots = shown.map(
    (point): LocationPointFeature => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [point.lon, point.lat] },
      properties: {
        tst: point.tst,
        isoTime: new Date(point.tst * 1000).toISOString(),
        ...(point.acc === null ? {} : { acc: point.acc }),
        isReliable: point.isReliable,
        ...(point.gapSeconds === null ? {} : { gapLabel: formatTravelTime(point.gapSeconds) }),
        age: span > 0 ? (point.tst - first!.tst) / span : 1,
      },
    }),
  );
  const lines = routes
    .filter((route) => route.length >= 2)
    .map(
      (route): LocationPathFeature => ({
        type: 'Feature',
        geometry: { type: 'LineString', coordinates: route.map((point) => [point.lon, point.lat]) },
        properties: {},
      }),
    );

  return {
    userId,
    timeZone,
    total: locations.length,
    shown: shown.length,
    gapCount: reliable.filter((point) => point.gapSeconds !== null).length,
    ...(first && last
      ? {
          firstLabel: formatMoment(first.tst),
          lastLabel: formatMoment(last.tst),
          bounds: boundsOf(shown),
        }
      : {}),
    // The lines first, so the dots draw over them.
    featureCollection: { type: 'FeatureCollection', features: [...lines, ...dots] },
  };
}

/** Reliable points in time order, as runs that each start at a gap. */
export function splitAtGaps(points: readonly HistoryPoint[]): HistoryPoint[][] {
  const runs: HistoryPoint[][] = [];
  for (const point of points) {
    if (runs.length === 0 || point.gapSeconds !== null) runs.push([]);
    runs.at(-1)!.push(point);
  }
  return runs;
}

function boundsOf(
  locations: readonly Pick<LocationPayload, 'lat' | 'lon'>[],
): [number, number, number, number] {
  let west = Infinity;
  let south = Infinity;
  let east = -Infinity;
  let north = -Infinity;
  for (const { lat, lon } of locations) {
    west = Math.min(west, lon);
    east = Math.max(east, lon);
    south = Math.min(south, lat);
    north = Math.max(north, lat);
  }
  return [west, south, east, north];
}
