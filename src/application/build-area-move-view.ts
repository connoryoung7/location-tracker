import type { AreaMoveGraph } from '@/application/build-area-move-graph.ts';
import { resolveTimeZone } from '@/application/build-area-event-view.ts';
import type { Area, AreaMove } from '@/domain/types.ts';

/** One edge of the graph: every move from one area to another. */
export type AreaMoveRow = {
  /** Identifies the edge within one view, for linking its line, arrow and list row. */
  edgeId: string;
  fromAreaId: string;
  toAreaId: string;
  fromLabel: string;
  toLabel: string;
  count: number;
  /** ISO 8601 UTC of the latest move's arrival. */
  lastArrivedIso: string;
  /** The same in the view's time zone, e.g. `Tue, Dec 1, 8:40 AM`. */
  lastArrivedLabel: string;
  /** How long the move takes, e.g. `usually 25 min`. */
  travelLabel: string;
  /** `[west, south, east, north]` around both areas' centres, for framing the move. */
  bounds: [number, number, number, number];
};

/** One trip in the period: a single move from one area to another. */
export type AreaTripRow = {
  /** The edge this trip counts towards, so its arrow can be found. */
  edgeId: string;
  fromLabel: string;
  toLabel: string;
  leftIso: string;
  /** In the view's time zone, e.g. `Tue, Dec 1, 8:15 AM`. */
  leftLabel: string;
  arrivedIso: string;
  arrivedLabel: string;
  /** How long it took, e.g. `25 min`. */
  durationLabel: string;
};

/** How many trips the list shows, newest first; the rest are counted. */
export const TRIP_LIST_LIMIT = 200;

export type AreaPositionView = {
  kind: 'at' | 'travelling' | 'unknown';
  /** One line saying where the user is, e.g. `At Work since Tue, Dec 1, 8:40 AM`. */
  summary: string;
};

/** The curved line drawn for one edge, from the first area's centre to the second's. */
export type AreaMoveLineFeature = {
  type: 'Feature';
  geometry: { type: 'LineString'; coordinates: [number, number][] };
  properties: AreaMoveRow & {
    /** This edge's count over the busiest edge's, in (0, 1]; sets line width. */
    weight: number;
  };
};

/** The arrowhead halfway along an edge's line, pointing the way the user went. */
export type AreaMoveArrowFeature = {
  type: 'Feature';
  geometry: { type: 'Point'; coordinates: [number, number] };
  properties: {
    edgeId: string;
    /** Degrees clockwise from north. */
    bearing: number;
    weight: number;
  };
};

export type AreaMoveFeatureCollection = {
  type: 'FeatureCollection';
  features: (AreaMoveLineFeature | AreaMoveArrowFeature)[];
};

export type AreaMoveView = {
  /** The user the moves belong to, so the map can tell when the selection changed. */
  userId: string;
  timeZone: string;
  position: AreaPositionView;
  /** Busiest first. */
  rows: AreaMoveRow[];
  /** The period's trips, newest first, at most {@link TRIP_LIST_LIMIT}. */
  trips: AreaTripRow[];
  /** How many trips the period has, including those past the list's limit. */
  tripCount: number;
  featureCollection: AreaMoveFeatureCollection;
};

export type AreaMoveViewOptions = {
  /** IANA zone such as `America/New_York`. Unknown or missing zones fall back to UTC. */
  timeZone?: string;
  /**
   * The user's current areas, for names and centres. Usually the ones the graph
   * was built from; the position can still name an area missing from these.
   */
  areas?: Area[];
};

/** Fixed so labels do not depend on the server's locale. */
const LOCALE = 'en-US';
/**
 * How far an edge bows out to the right of the way it goes, as a share of its
 * length, measured at the control point. Bowing right keeps A → B and B → A on
 * opposite sides, like two lanes, instead of one drawn over the other.
 */
const CURVE_OFFSET = 0.2;
const CURVE_SEGMENTS = 32;
/** Edges shorter than this (in Mercator units, about a metre at the equator) are not drawn. */
const MIN_DRAWN_LENGTH = 1e-7;

/**
 * Turns a user's move graph into the list rows, position line and map lines the
 * Moves panel renders.
 */
export function buildAreaMoveView(
  userId: string,
  graph: AreaMoveGraph,
  options: AreaMoveViewOptions = {},
): AreaMoveView {
  const timeZone = resolveTimeZone(options.timeZone);
  const formatMoment = createMomentFormatter(timeZone);

  const areasById = new Map(
    [...graph.nodes, ...(options.areas ?? [])].map((area) => [area.id, area]),
  );
  const labelFor = (areaId: string) => areasById.get(areaId)?.name ?? 'a deleted area';

  const rows: AreaMoveRow[] = [];
  const edgeIds = new Map<string, string>();
  const features: AreaMoveFeatureCollection['features'] = [];
  const busiest = Math.max(1, ...graph.edges.map((edge) => edge.count));
  graph.edges.forEach((edge, index) => {
    const from = areasById.get(edge.fromAreaId);
    const to = areasById.get(edge.toAreaId);
    // The graph only keeps edges between current areas, so this is belt and braces.
    if (!from || !to) return;

    const row: AreaMoveRow = {
      edgeId: `move-${index}`,
      fromAreaId: edge.fromAreaId,
      toAreaId: edge.toAreaId,
      fromLabel: from.name,
      toLabel: to.name,
      count: edge.count,
      lastArrivedIso: new Date(edge.lastArrivedAt * 1000).toISOString(),
      lastArrivedLabel: formatMoment(edge.lastArrivedAt),
      travelLabel: `${edge.count === 1 ? 'took' : 'usually'} ${formatTravelTime(edge.medianTravelSeconds)}`,
      bounds: [
        Math.min(from.lon, to.lon),
        Math.min(from.lat, to.lat),
        Math.max(from.lon, to.lon),
        Math.max(from.lat, to.lat),
      ],
    };
    rows.push(row);
    edgeIds.set(edgeKey(edge.fromAreaId, edge.toAreaId), row.edgeId);

    const curve =
      from.id === to.id ? loopAt(from) : curveBetween([from.lon, from.lat], [to.lon, to.lat]);
    if (!curve) return;
    const weight = edge.count / busiest;
    features.push(
      {
        type: 'Feature',
        geometry: { type: 'LineString', coordinates: curve.line },
        properties: { ...row, weight },
      },
      {
        type: 'Feature',
        geometry: { type: 'Point', coordinates: curve.midpoint },
        properties: { edgeId: row.edgeId, bearing: curve.bearing, weight },
      },
    );
  });

  return {
    userId,
    timeZone,
    position: describePosition(graph.position, labelFor, formatMoment),
    rows,
    trips: graph.moves
      .slice(-TRIP_LIST_LIMIT)
      .reverse()
      .flatMap((move: AreaMove): AreaTripRow[] => {
        const edgeId = edgeIds.get(edgeKey(move.fromAreaId, move.toAreaId));
        if (!edgeId) return [];
        return [
          {
            edgeId,
            fromLabel: labelFor(move.fromAreaId),
            toLabel: labelFor(move.toAreaId),
            leftIso: new Date(move.leftAt * 1000).toISOString(),
            leftLabel: formatMoment(move.leftAt),
            arrivedIso: new Date(move.arrivedAt * 1000).toISOString(),
            arrivedLabel: formatMoment(move.arrivedAt),
            durationLabel: formatTravelTime(move.arrivedAt - move.leftAt),
          },
        ];
      }),
    tripCount: graph.moves.length,
    featureCollection: { type: 'FeatureCollection', features },
  };
}

/** JSON, so no area ID can collide with another pair however it is spelt. */
function edgeKey(fromAreaId: string, toAreaId: string): string {
  return JSON.stringify([fromAreaId, toAreaId]);
}

function describePosition(
  position: AreaMoveGraph['position'],
  labelFor: (areaId: string) => string,
  formatMoment: (tst: number) => string,
): AreaPositionView {
  switch (position.kind) {
    case 'at':
      return {
        kind: 'at',
        summary: `At ${labelFor(position.areaId)} since ${formatMoment(position.since)}`,
      };
    case 'travelling':
      return {
        kind: 'travelling',
        summary: `Between areas since leaving ${labelFor(position.fromAreaId)}, ${formatMoment(position.since)}`,
      };
    case 'unknown':
      return { kind: 'unknown', summary: 'No area events yet, so no known position.' };
  }
}

/**
 * Formats a time (Unix epoch seconds) as `Tue, Nov 14, 5:13 PM` in `timeZone`,
 * or in UTC if it is missing or unknown.
 */
export function createMomentFormatter(timeZone: string | undefined): (tst: number) => string {
  const zone = resolveTimeZone(timeZone);
  // Two formats joined by hand: how one format joins a date to a time varies
  // between ICU versions (`Nov 14, 5:13 PM` or `Nov 14 at 5:13 PM`).
  const dateFormat = new Intl.DateTimeFormat(LOCALE, {
    timeZone: zone,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
  });
  const timeFormat = new Intl.DateTimeFormat(LOCALE, {
    timeZone: zone,
    hour: 'numeric',
    minute: '2-digit',
  });
  return (tst) => `${dateFormat.format(tst * 1000)}, ${timeFormat.format(tst * 1000)}`;
}

/** `under a minute`, `25 min`, `2 h 5 min`. */
export function formatTravelTime(seconds: number): string {
  if (seconds < 60) return 'under a minute';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

type Point = [number, number];

/** Web Mercator, in radians, so curves and bearings look right on the map. */
function toMercator([lon, lat]: Point): Point {
  const rad = Math.PI / 180;
  return [lon * rad, Math.log(Math.tan(Math.PI / 4 + (lat * rad) / 2))];
}

function fromMercator([x, y]: Point): Point {
  const deg = 180 / Math.PI;
  return [x * deg, (2 * Math.atan(Math.exp(y)) - Math.PI / 2) * deg];
}

function loopAt(area: Area) {
  const line: Point[] = [];
  const radius = Math.max(50, area.radius) / 111320;
  for (let i = 0; i <= CURVE_SEGMENTS; i++) {
    const angle = (i * 2 * Math.PI) / CURVE_SEGMENTS;
    line.push([
      area.lon + (radius * Math.sin(angle)) / Math.max(0.01, Math.cos((area.lat * Math.PI) / 180)),
      area.lat + radius * (1 - Math.cos(angle)),
    ]);
  }
  return { line, midpoint: line[Math.floor(CURVE_SEGMENTS / 2)]!, bearing: 270 };
}

/**
 * A quadratic Bézier from `from` to `to`, bowed to the right of the way it goes.
 * Undefined when the two points are too close to draw a line between.
 */
export function curveBetween(
  from: Point,
  to: Point,
): { line: Point[]; midpoint: Point; bearing: number } | undefined {
  const start = toMercator(from);
  const end = toMercator(to);
  const dx = end[0] - start[0];
  const dy = end[1] - start[1];
  if (Math.hypot(dx, dy) < MIN_DRAWN_LENGTH) return undefined;

  // (dy, -dx) is (dx, dy) turned a quarter to the right, with x east and y north.
  const control: Point = [
    (start[0] + end[0]) / 2 + dy * CURVE_OFFSET,
    (start[1] + end[1]) / 2 - dx * CURVE_OFFSET,
  ];
  const at = (t: number): Point => {
    const a = (1 - t) ** 2;
    const b = 2 * (1 - t) * t;
    const c = t ** 2;
    return [a * start[0] + b * control[0] + c * end[0], a * start[1] + b * control[1] + c * end[1]];
  };

  const line: Point[] = [];
  for (let segment = 0; segment <= CURVE_SEGMENTS; segment += 1) {
    line.push(fromMercator(at(segment / CURVE_SEGMENTS)));
  }
  // Pin the ends exactly, free of round-trip floating-point error.
  line[0] = from;
  line[CURVE_SEGMENTS] = to;

  // Halfway along a quadratic Bézier, its direction is the chord's.
  const bearing = ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;
  return { line, midpoint: fromMercator(at(0.5)), bearing };
}
