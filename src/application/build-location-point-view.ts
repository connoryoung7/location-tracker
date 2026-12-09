import { resolveTimeZone } from '@/application/build-area-event-view.ts';
import { createMomentFormatter } from '@/application/build-area-move-view.ts';
import type { LocationPayload } from '@/domain/types.ts';

/**
 * The most location fixes the Points view draws. Past this the browser slows
 * down, so a longer time frame is thinned to this many.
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
    /** How far through the shown points this one is, oldest 0 to newest 1; sets its shade. */
    age: number;
  };
};

/** The faint line joining the shown points in time order. */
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
  /** How many are drawn: all of them, or {@link POINT_LIMIT} when thinned. */
  shown: number;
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
};

/**
 * Turns a user's location fixes in a time frame, oldest first, into the dots and
 * line the Points view draws.
 */
export function buildLocationPointView(
  userId: string,
  locations: readonly Pick<LocationPayload, 'lat' | 'lon' | 'tst' | 'acc'>[],
  options: LocationPointViewOptions = {},
): LocationPointView {
  const timeZone = resolveTimeZone(options.timeZone);
  const formatMoment = createMomentFormatter(timeZone);
  const shown = thinEvenly(locations, options.limit ?? POINT_LIMIT);

  const first = shown[0];
  const last = shown.at(-1);
  const span = first && last ? last.tst - first.tst : 0;

  const points = shown.map(
    (location): LocationPointFeature => ({
      type: 'Feature',
      geometry: { type: 'Point', coordinates: [location.lon, location.lat] },
      properties: {
        tst: location.tst,
        isoTime: new Date(location.tst * 1000).toISOString(),
        ...(location.acc === undefined ? {} : { acc: location.acc }),
        age: span > 0 ? (location.tst - first!.tst) / span : 1,
      },
    }),
  );
  const path: LocationPathFeature[] =
    shown.length < 2
      ? []
      : [
          {
            type: 'Feature',
            geometry: {
              type: 'LineString',
              coordinates: shown.map((location) => [location.lon, location.lat]),
            },
            properties: {},
          },
        ];

  return {
    userId,
    timeZone,
    total: locations.length,
    shown: shown.length,
    ...(first && last
      ? {
          firstLabel: formatMoment(first.tst),
          lastLabel: formatMoment(last.tst),
          bounds: boundsOf(shown),
        }
      : {}),
    // The line first, so the dots draw over it.
    featureCollection: { type: 'FeatureCollection', features: [...path, ...points] },
  };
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
