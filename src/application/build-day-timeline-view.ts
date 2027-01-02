import type { DayTimeline, TimelineEntry, TimelineLeg } from '@/application/build-day-timeline.ts';
import { formatDuration } from '@/application/build-visited-place-view.ts';
import { findAreaCrossings, simplifyPath } from '@/application/simplify-path.ts';
import type { Area } from '@/domain/types.ts';

const LOCALE = 'en-US';

/**
 * How far a leg's drawn line may stray from its fixes (meters): under the
 * noise in a phone's fix, so it looks the same while carrying fewer points.
 */
export const ROUTE_DISPLAY_TOLERANCE_METERS = 5;

type Bounds = [number, number, number, number];
type Position = [number, number];

/** One row of the timeline list. Also what the playback reads to caption a moment. */
export type TimelineRow = {
  /** Stable within one view; ties a list row to its map feature. */
  entryId: string;
  kind: 'stop' | 'leg';
  /** A stop's place, or a leg's `From → To`. */
  label: string;
  /** e.g. `Grocery store · 1h 10m`, or `23 min · 3.2 km`. */
  detail: string;
  /** e.g. `7:42 AM – 9:10 AM`, `Until 7:42 AM`, or `All day`, in the view's time zone. */
  timeLabel: string;
  /** The part of the entry within the day, as Unix epoch seconds. */
  startsAt: number;
  endsAt: number;
  /** Legs only: the route between the stops is unknown. */
  isPathEstimated: boolean;
  /** `[west, south, east, north]` to frame the entry on the map. */
  bounds: Bounds;
};

export type TimelineFeature = {
  type: 'Feature';
  geometry:
    | { type: 'LineString'; coordinates: Position[] }
    | { type: 'Point'; coordinates: Position };
  properties: { entryId: string; kind: 'stop' | 'leg'; isPathEstimated: boolean };
};

export type DayTimelineView = {
  userId: string;
  date: string;
  /** e.g. `Sunday, November 22, 2026`. */
  dayLabel: string;
  day: { from: number; to: number };
  rows: TimelineRow[];
  featureCollection: { type: 'FeatureCollection'; features: TimelineFeature[] };
  /** Around every stop and route, or undefined when the day is empty. */
  bounds?: Bounds;
  /** `[lon, lat, tst]`, oldest first, for playing the day back on the map: every fix, unsimplified. */
  track: [number, number, number][];
  /** Whether any place name came from OpenStreetMap, which must then be credited. */
  usesOpenStreetMap: boolean;
};

export type DayTimelineViewOptions = {
  /** The user's areas: a drawn leg always keeps the fixes either side of an area's edge. */
  areas?: readonly Pick<Area, 'lat' | 'lon' | 'radius'>[];
};

/**
 * Turns a day timeline into the list rows, map features and playback track the
 * panel renders. Each leg is drawn as its segments, simplified to within
 * {@link ROUTE_DISPLAY_TOLERANCE_METERS}, so a gap stays a break.
 */
export function buildDayTimelineView(
  timeline: DayTimeline,
  { areas = [] }: DayTimelineViewOptions = {},
): DayTimelineView {
  const { day } = timeline;
  const time = new Intl.DateTimeFormat(LOCALE, {
    timeZone: timeline.timeZone,
    hour: 'numeric',
    minute: '2-digit',
  });
  const at = (seconds: number) => time.format(seconds * 1000);

  const rows = timeline.entries.map((entry, index): TimelineRow => {
    const entryId = `entry-${index + 1}`;
    if (entry.kind === 'stop') {
      const startsAt = Math.max(entry.arrivedAt, day.from);
      const endsAt = Math.min(entry.departedAt, day.to);
      const isFromBefore = entry.arrivedAt < day.from;
      const isIntoNext = entry.departedAt > day.to;
      return {
        entryId,
        kind: 'stop',
        label: entry.label,
        detail: [entry.category, formatDuration(endsAt - startsAt)].filter(Boolean).join(' · '),
        timeLabel:
          isFromBefore && isIntoNext
            ? 'All day'
            : isFromBefore
              ? `Until ${at(entry.departedAt)}`
              : isIntoNext
                ? `From ${at(entry.arrivedAt)}`
                : `${at(entry.arrivedAt)} – ${at(entry.departedAt)}`,
        startsAt,
        endsAt,
        isPathEstimated: false,
        bounds: [entry.lon, entry.lat, entry.lon, entry.lat],
      };
    }

    const distance =
      entry.distanceMeters === null ? 'distance unknown' : formatDistance(entry.distanceMeters);
    return {
      entryId,
      kind: 'leg',
      label: legLabel(entry),
      detail: [
        formatDuration(entry.endedAt - entry.startedAt),
        distance,
        entry.isOngoing ? 'no stop yet' : undefined,
      ]
        .filter(Boolean)
        .join(' · '),
      timeLabel: `${at(entry.startedAt)} – ${at(entry.endedAt)}`,
      startsAt: Math.max(entry.startedAt, day.from),
      endsAt: Math.min(entry.endedAt, day.to),
      isPathEstimated: entry.isPathEstimated,
      bounds: boundsOf(entry.path.map((point): Position => [point.lon, point.lat]))!,
    };
  });

  const crossings = findAreaCrossings(
    timeline.entries.flatMap((entry) => (entry.kind === 'leg' ? entry.segments.flat() : [])),
    areas,
  );
  const features = timeline.entries.flatMap((entry, index): TimelineFeature[] => {
    const properties = { entryId: rows[index]!.entryId, kind: entry.kind, isPathEstimated: false };
    if (entry.kind === 'stop')
      return [
        {
          type: 'Feature',
          properties,
          geometry: { type: 'Point', coordinates: [entry.lon, entry.lat] },
        },
      ];
    return simplifyPath(entry.segments, {
      toleranceMeters: ROUTE_DISPLAY_TOLERANCE_METERS,
      isKept: (point) => crossings.has(point),
    })
      .filter((segment) => segment.length >= 2)
      .map((segment) => ({
        type: 'Feature',
        properties,
        geometry: { type: 'LineString', coordinates: segment.map((p) => [p.lon, p.lat]) },
      }));
  });

  return {
    userId: timeline.userId,
    date: timeline.date,
    dayLabel: formatDayLabel(timeline.date),
    day,
    rows,
    featureCollection: { type: 'FeatureCollection', features },
    bounds: boundsOf(features.flatMap(positionsOf)),
    track: trackOf(timeline.entries, day),
    // A leg's label can name a stop from outside the day, so legs count too.
    usesOpenStreetMap: timeline.entries.some((entry) => entry.isFromOpenStreetMap),
  };
}

function legLabel(leg: Extract<TimelineEntry, { kind: 'leg' }>): string {
  if (leg.fromLabel && leg.toLabel) return `${leg.fromLabel} → ${leg.toLabel}`;
  if (leg.fromLabel) return `From ${leg.fromLabel}`;
  if (leg.toLabel) return `To ${leg.toLabel}`;
  return 'On the move';
}

/** `650 m`, `3.2 km`, `14 km`. */
export function formatDistance(meters: number): string {
  if (meters < 1000) return `${Math.round(meters)} m`;
  const kilometers = meters / 1000;
  return kilometers < 10 ? `${kilometers.toFixed(1)} km` : `${Math.round(kilometers)} km`;
}

/** `YYYY-MM-DD` as `Sunday, November 22, 2026`, read at noon UTC so it can never slip a day. */
function formatDayLabel(dateKey: string): string {
  const [year, month, day] = dateKey.split('-').map(Number) as [number, number, number];
  return new Date(Date.UTC(year, month - 1, day, 12)).toLocaleDateString(LOCALE, {
    timeZone: 'UTC',
    weekday: 'long',
    month: 'long',
    day: 'numeric',
    year: 'numeric',
  });
}

/**
 * Where the user was through the day, oldest first: a stop holds still from
 * arrival to departure, and a leg follows its route. Only the day is kept, so
 * playback runs from midnight to midnight; a route crossing either end gets a
 * point where it crosses, so playback has a position right from midnight.
 */
function trackOf(
  entries: TimelineEntry[],
  day: { from: number; to: number },
): [number, number, number][] {
  const points = entries.flatMap((entry): [number, number, number][] =>
    entry.kind === 'stop'
      ? [
          [entry.lon, entry.lat, Math.max(entry.arrivedAt, day.from)],
          [entry.lon, entry.lat, Math.min(entry.departedAt, day.to)],
        ]
      : entry.segments
          .flatMap((segment) => clipPath(segment, day.from, day.to))
          .map((point): [number, number, number] => [point.lon, point.lat, point.tst]),
  );
  return points.sort((a, b) => a[2] - b[2]);
}

type PathPoint = TimelineLeg['path'][number];

/** The part of `path` from `from` to `to`, with a point added wherever it crosses either. */
function clipPath(path: PathPoint[], from: number, to: number): PathPoint[] {
  const clipped: PathPoint[] = [];
  path.forEach((point, index) => {
    const previous = path[index - 1];
    if (previous) {
      for (const edge of [from, to]) {
        if (previous.tst < edge && point.tst > edge) {
          clipped.push(pointAt(previous, point, edge));
        }
      }
    }
    if (point.tst >= from && point.tst <= to) clipped.push(point);
  });
  return clipped;
}

/**
 * Where a straight line from `a` to `b` is at `tst`, taking the short way
 * round in longitude, so a leg over the 180° meridian stays near it.
 */
function pointAt(a: PathPoint, b: PathPoint, tst: number): PathPoint {
  const share = (tst - a.tst) / (b.tst - a.tst);
  return {
    lat: a.lat + (b.lat - a.lat) * share,
    lon: wrapLongitude(a.lon + longitudeDelta(a.lon, b.lon) * share),
    tst,
  };
}

/** From `from` to `to` the short way, in degrees: within ±180. Exact unless it wraps. */
function longitudeDelta(from: number, to: number): number {
  const delta = to - from;
  return delta > 180 ? delta - 360 : delta < -180 ? delta + 360 : delta;
}

/** Back into -180…180. Exact unless it wraps. */
function wrapLongitude(lon: number): number {
  return lon > 180 ? lon - 360 : lon < -180 ? lon + 360 : lon;
}

function positionsOf(feature: TimelineFeature): Position[] {
  return feature.geometry.type === 'Point'
    ? [feature.geometry.coordinates]
    : feature.geometry.coordinates;
}

function boundsOf(positions: Position[]): Bounds | undefined {
  if (positions.length === 0) return undefined;
  const lons = positions.map(([lon]) => lon);
  const lats = positions.map(([, lat]) => lat);
  return [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)];
}
