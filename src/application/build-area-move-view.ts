import { formatDistance } from '@/application/build-day-timeline-view.ts';
import type { AreaMoveGraph } from '@/application/build-area-move-graph.ts';
import { resolveTimeZone } from '@/application/build-area-event-view.ts';
import type { Area, AreaMove, Trip, TripQualityReason } from '@/domain/types.ts';

/** One edge of the graph: every move from one area to another, or back to it. */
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
  /** `[west, south, east, north]` around both areas' centres, or a round trip's loop, for framing the move. */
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
  /** Empty while the user has not arrived anywhere yet. */
  arrivedIso: string;
  arrivedLabel: string;
  /** How long it took, e.g. `25 min`, or `12 min so far` while under way. */
  durationLabel: string;
  /**
   * What the fixes show of the route, from trips only: e.g. `6.2 km`, or
   * `Incomplete · distance unknown · 9 min unseen · a gap in the fixes`.
   */
  qualityLabel?: string;
  /** The route's runs of fixes, as `[lon, lat]`, from trips only; drawn when the trip is picked. */
  segments?: [number, number][][];
};

/** A trip's quality reasons, in words for the trips list. */
const REASON_LABELS: Record<TripQualityReason, string> = {
  gap: 'a gap in the fixes',
  jump: 'a jump between fixes',
  'low-accuracy': 'inaccurate fixes left out',
  'missing-origin': 'start not seen',
  'missing-destination': 'not arrived yet',
  'no-path': 'no fixes on the way',
};

/** How many trips the list shows, newest first; the rest are counted. */
export const TRIP_LIST_LIMIT = 200;

export type AreaPositionView = {
  kind: 'at' | 'travelling' | 'unknown';
  /** One line saying where the user is, e.g. `At Work since Tue, Dec 1, 8:40 AM`. */
  summary: string;
};

/**
 * The curved line drawn for one edge, from the first area's centre to the
 * second's, or a loop out of and back into the area's centre for round trips.
 */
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
  /**
   * The period's trips, oldest first, as `readAreaTrips` gives them, for the
   * trips list. Without them the list shows the graph's moves, with no route.
   */
  trips?: Trip[];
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
/** How far a round trip's loop reaches from its area's centre, in radii: well clear of the circle. */
const LOOP_REACH = 3;
/** The way loops point, in degrees anticlockwise from east: north-east. */
const LOOP_DIRECTION_DEGREES = 45;
/** Half the angle between a loop's two sides where they leave the centre. */
const LOOP_SPREAD_DEGREES = 30;
const EARTH_RADIUS_METERS = 6_371_008.8;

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

    const isLoop = edge.fromAreaId === edge.toAreaId;
    const curve = isLoop
      ? loopAround([from.lon, from.lat], from.radius)
      : curveBetween([from.lon, from.lat], [to.lon, to.lat]);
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
      bounds: boundsOf(
        isLoop && curve
          ? curve.line
          : [
              [from.lon, from.lat],
              [to.lon, to.lat],
            ],
      ),
    };
    rows.push(row);
    edgeIds.set(edgeKey(edge.fromAreaId, edge.toAreaId), row.edgeId);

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

  const knownTrips = options.trips?.filter(
    (trip) =>
      areasById.has(trip.origin.areaId) &&
      (!trip.destination || areasById.has(trip.destination.areaId)),
  );
  const rowsForTrips = knownTrips
    ?.slice(-TRIP_LIST_LIMIT)
    .reverse()
    .map((trip): AreaTripRow => {
      const { destination, endedAt } = trip;
      return {
        // A trip still under way has no edge yet.
        edgeId: destination
          ? (edgeIds.get(edgeKey(trip.origin.areaId, destination.areaId)) ?? '')
          : '',
        fromLabel: labelFor(trip.origin.areaId),
        toLabel: destination ? labelFor(destination.areaId) : 'Under way',
        leftIso: new Date(trip.startedAt * 1000).toISOString(),
        leftLabel: formatMoment(trip.startedAt),
        arrivedIso: endedAt === null ? '' : new Date(endedAt * 1000).toISOString(),
        arrivedLabel: endedAt === null ? '' : formatMoment(endedAt),
        durationLabel: `${formatTravelTime(trip.elapsedSeconds)}${endedAt === null ? ' so far' : ''}`,
        qualityLabel: describeQuality(trip),
        segments: trip.segments
          .filter((segment) => segment.length >= 2)
          .map((segment) => segment.map((point): [number, number] => [point.lon, point.lat])),
      };
    });
  return {
    userId,
    timeZone,
    position: describePosition(graph.position, labelFor, formatMoment),
    rows,
    trips:
      rowsForTrips ??
      graph.moves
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
    tripCount: knownTrips?.length ?? graph.moves.length,
    featureCollection: { type: 'FeatureCollection', features },
  };
}

/** What a trip's fixes show of its route, e.g. `Incomplete · distance unknown · a gap in the fixes`. */
function describeQuality(trip: Trip): string {
  return [
    ...(trip.status === 'complete'
      ? []
      : [trip.status === 'incomplete' ? 'Incomplete' : 'Estimated']),
    trip.distanceMeters === null ? 'distance unknown' : formatDistance(trip.distanceMeters),
    ...(trip.unknownSeconds > 0 ? [`${formatTravelTime(trip.unknownSeconds)} unseen`] : []),
    ...trip.reasons.map((reason) => REASON_LABELS[reason]),
  ].join(' · ');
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

/** A line to draw for an edge, with where its arrowhead goes and which way it points. */
export type EdgeCurve = {
  line: Point[];
  midpoint: Point;
  /** Degrees clockwise from north. */
  bearing: number;
};

/** `[west, south, east, north]` around `points`. */
function boundsOf(points: Point[]): [number, number, number, number] {
  const lons = points.map(([lon]) => lon);
  const lats = points.map(([, lat]) => lat);
  return [Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)];
}

/** Samples a curve given in Mercator units, as `[lon, lat]` points from `t = 0` to `1`. */
function sampleCurve(at: (t: number) => Point): Point[] {
  const line: Point[] = [];
  for (let segment = 0; segment <= CURVE_SEGMENTS; segment += 1) {
    line.push(fromMercator(at(segment / CURVE_SEGMENTS)));
  }
  return line;
}

/** Web Mercator, in radians, so curves and bearings look right on the map. */
function toMercator([lon, lat]: Point): Point {
  const rad = Math.PI / 180;
  return [lon * rad, Math.log(Math.tan(Math.PI / 4 + (lat * rad) / 2))];
}

function fromMercator([x, y]: Point): Point {
  const deg = 180 / Math.PI;
  return [x * deg, (2 * Math.atan(Math.exp(y)) - Math.PI / 2) * deg];
}

/**
 * A quadratic Bézier from `from` to `to`, bowed to the right of the way it goes.
 * Undefined when the two points are too close to draw a line between.
 */
export function curveBetween(from: Point, to: Point): EdgeCurve | undefined {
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

  const line = sampleCurve(at);
  // Pin the ends exactly, free of round-trip floating-point error.
  line[0] = from;
  line[CURVE_SEGMENTS] = to;

  // Halfway along a quadratic Bézier, its direction is the chord's.
  const bearing = ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360;
  return { line, midpoint: fromMercator(at(0.5)), bearing };
}

/**
 * A teardrop loop out of `centre` and back, for round trips: a cubic Bézier
 * whose far end is {@link LOOP_REACH} radii to the north-east. It goes out on
 * its northern side and comes back on its eastern one, so like every other
 * edge it turns to the right, and its arrow sits at the far end.
 */
export function loopAround(centre: Point, radiusMeters: number): EdgeCurve {
  const start = toMercator(centre);
  // Mercator is conformal: a metre is the same length either way at one latitude.
  const metre = 1 / (EARTH_RADIUS_METERS * Math.cos((centre[1] * Math.PI) / 180));
  const rad = Math.PI / 180;
  const spread = LOOP_SPREAD_DEGREES * rad;
  const direction = LOOP_DIRECTION_DEGREES * rad;
  // The far end, at t = 0.5, lies 3/4 · arm · cos(spread) from the centre.
  const arm = (LOOP_REACH * radiusMeters * metre) / (0.75 * Math.cos(spread));
  const control = (angle: number): Point => [
    start[0] + arm * Math.cos(angle),
    start[1] + arm * Math.sin(angle),
  ];
  const out = control(direction + spread);
  const back = control(direction - spread);
  const at = (t: number): Point => {
    const a = (1 - t) ** 3 + t ** 3;
    const b = 3 * (1 - t) ** 2 * t;
    const c = 3 * (1 - t) * t ** 2;
    return [a * start[0] + b * out[0] + c * back[0], a * start[1] + b * out[1] + c * back[1]];
  };

  const line = sampleCurve(at);
  line[0] = centre;
  line[CURVE_SEGMENTS] = centre;

  // Halfway along, the direction is from the outward control point to the return one.
  const bearing = ((Math.atan2(back[0] - out[0], back[1] - out[1]) * 180) / Math.PI + 360) % 360;
  return { line, midpoint: fromMercator(at(0.5)), bearing };
}
