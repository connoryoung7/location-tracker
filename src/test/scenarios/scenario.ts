import type { LocationPayload } from '@/domain/types.ts';

/**
 * A synthetic day of tracking: places, the devices that move between them,
 * how their fixes reach the server, and what the server should make of it.
 * Scenarios are plain data, so a new one is a new file in `catalog/`.
 *
 * Positions are meters east (`x`) and north (`y`) of {@link SCENARIO_ORIGIN},
 * a made-up layout that never describes anyone's real places.
 */
export type Scenario = {
  /** Kebab-case, as `just simulate <name>` takes it. */
  name: string;
  summary: string;
  /** IANA zone the scenario's wall-clock times are in. */
  timeZone: string;
  /** `YYYY-MM-DD`. Keep it away from daylight-saving changes. */
  date: string;
  /** Seeds the jitter. The same seed always gives byte-identical payloads. */
  seed: number;
  places: ScenarioPlace[];
  devices: ScenarioDevice[];
  expected: ScenarioExpectation;
  /**
   * Set when today's code gets this scenario wrong. `expected` stays the
   * correct behaviour, and the scenario test is marked `test.failing` until
   * the issue is fixed.
   */
  knownIssue?: { issue: number; summary: string };
};

/** Meters east (`x`) and north (`y`) of the scenario origin. */
export type ScenarioPoint = { x: number; y: number };

export type ScenarioPlace = {
  /** Unique in the scenario; also the name of the areas made for it. */
  name: string;
  at: ScenarioPoint;
  /** Meters, as an area's radius. */
  radius: number;
};

/** A place's name (meaning its centre) or a point. */
export type ScenarioLocation = string | ScenarioPoint;

/** A wall-clock time on the scenario's date: `HH:MM` or `HH:MM:SS`. */
export type ScenarioTime = string;

export type ScenarioDevice = {
  /** The OwnTracks tracker ID, which is also the user ID. */
  tid: string;
  /** The places this user has saved as areas. */
  areas: string[];
  /**
   * What the device observes, in order. Windows are half-open, `[from, to)`,
   * so consecutive segments tile the day. Where two segments put a fix at the
   * same second, the later one wins: a `fix` overrides the stay around it, and
   * an `outage` clears its window.
   */
  timeline: ObservationSegment[];
  /** How fixes reach the server. Without rules, each is delivered as it is observed. */
  delivery?: DeliveryRule[];
};

type Sampling = {
  /** Seconds between fixes. Default 60. */
  every?: number;
  /** Each fix lands up to this many meters from its position. */
  jitter?: number;
  /** The accuracy each fix reports (meters). Default 10. */
  acc?: number;
};

export type ObservationSegment =
  | ({ kind: 'stay'; place: ScenarioLocation; from: ScenarioTime; to: ScenarioTime } & Sampling)
  | ({
      kind: 'travel';
      /**
       * Where the device goes, at a steady speed. A place name at either end
       * stands for the point just outside that place, so the first and last
       * fixes on the way are outside both.
       */
      route: ScenarioLocation[];
      from: ScenarioTime;
      to: ScenarioTime;
    } & Sampling)
  | { kind: 'fix'; time: ScenarioTime; place: ScenarioLocation; acc?: number }
  | { kind: 'outage'; from: ScenarioTime; to: ScenarioTime };

/**
 * Applied in this order whatever order they are listed in: drops, then
 * delays, then duplicates.
 */
export type DeliveryRule =
  /** Fixes observed in `[from, to)` never arrive. */
  | { kind: 'drop'; from: ScenarioTime; to: ScenarioTime }
  /** Fixes observed in `[from, to)` arrive together at `deliveredAt`, as after a time offline. */
  | {
      kind: 'delay';
      from: ScenarioTime;
      to: ScenarioTime;
      deliveredAt: ScenarioTime;
      order?: 'oldest-first' | 'newest-first';
    }
  /** The fix observed at `observedAt` arrives again, `after` seconds (default 60) after it first did. */
  | { kind: 'duplicate'; observedAt: ScenarioTime; after?: number };

/**
 * What the server should store and publish, written the way the runner
 * renders it, so a mismatch reads as a line diff.
 */
export type ScenarioExpectation = {
  /** `R1 entered Home 07:00`: every stored area event, in time order. */
  areaEvents: string[];
  /**
   * `R1 Home → Courts 08:00–08:20`: every published move, in order, named as
   * its stays stood when it was published.
   */
  moves?: string[];
  /**
   * `R1 Home → Courts 08:00–08:20 complete`: every trip that arrived on the
   * scenario's date, per device, as the map's Trips list reads them from stored
   * history, with its status and any quality reasons:
   * `R1 Home → Courts 08:00–08:20 incomplete (gap)`. One still under way is
   * last, with no destination: `R1 Home → ? 10:00– incomplete (missing-destination)`.
   */
  trips?: string[];
  /** Location rows stored per device. */
  storedFixes?: Record<string, number>;
  /**
   * `R1 Home 07:00–08:00`: every visit on the scenario's date, per device, as
   * the visit dashboard pairs them. `R1 Home 10:45– open` is still open;
   * `R1 Home –08:00 unmatched exit` has no entry.
   */
  visits?: string[];
  /**
   * Time at places over `[from, to)`, as `/analytics/summary` gives it: per
   * device, `R1 Courts 120 min, 1 arrival` for each place, most time first,
   * then `R1 total 180 min, 2 arrivals` (time in any place, counted once).
   */
  totals?: { from: ScenarioTime; to: ScenarioTime; lines: string[] };
};

/** What a run stored and published, rendered as an expectation's sections are. */
export type ScenarioOutcome = {
  areaEvents: string[];
  moves: string[];
  trips: string[];
  storedFixes: Record<string, number>;
  visits: string[];
  /** Empty unless the scenario expects totals, which name the window. */
  totals: string[];
};

/** One fix and when it reaches the server (Unix epoch seconds). */
export type ScenarioDelivery = { deliveredAt: number; payload: LocationPayload };

export type ScenarioBuildOptions = {
  /** Overrides the scenario's seed. */
  seed?: number;
  /** Moves the scenario to another day, as `just demo` does. */
  date?: string;
  /** Prepended to every tracker ID, so runs can share a server without colliding. */
  tidPrefix?: string;
};

/** Where scenario positions are measured from: a park, so nobody's real places. */
export const SCENARIO_ORIGIN = { lat: 37.7694, lon: -122.4862 };

/** The earth radius `distanceMeters` and Redis GEO use. */
const EARTH_RADIUS_METERS = 6372797.560856;
/** Travel routes start and end this far outside a named place. */
const ROUTE_EDGE_MARGIN_METERS = 20;
const DEFAULT_EVERY_SECONDS = 60;
const DEFAULT_ACCURACY_METERS = 10;
const DEFAULT_STAY_JITTER_METERS = 10;
const DEFAULT_TRAVEL_JITTER_METERS = 5;
const DEFAULT_DUPLICATE_AFTER_SECONDS = 60;
/** Seven decimals is about a centimeter, and keeps payloads byte-identical. */
const COORDINATE_DECIMALS = 7;

/** Turns a scenario into the payloads the server receives, in delivery order. */
export function buildScenarioDeliveries(
  scenario: Scenario,
  options: ScenarioBuildOptions = {},
): ScenarioDelivery[] {
  const context: BuildContext = {
    scenario,
    date: options.date ?? scenario.date,
    seed: options.seed ?? scenario.seed,
    tidPrefix: options.tidPrefix ?? '',
  };
  const queued = scenario.devices.flatMap((device, deviceIndex) =>
    deliverDevice(context, device, deviceIndex),
  );
  queued.sort(
    (a, b) =>
      a.deliveredAt - b.deliveredAt ||
      a.group - b.group ||
      a.order - b.order ||
      a.deviceIndex - b.deviceIndex,
  );
  return queued.map(({ deliveredAt, payload }) => ({ deliveredAt, payload }));
}

/** Converts a scenario's wall-clock time on `date` to Unix epoch seconds. */
export function scenarioInstant(date: string, time: ScenarioTime, timeZone: string): number {
  const [year, month, day] = date.split('-').map(Number) as [number, number, number];
  const [hours = 0, minutes = 0, seconds = 0] = time.split(':').map(Number);
  const wallClock = Date.UTC(year, month - 1, day, hours, minutes, seconds);
  // The offset at the guess, then at the corrected guess, settles on the
  // offset in force at that wall-clock time.
  let instant = wallClock - offsetMs(wallClock, timeZone);
  instant = wallClock - offsetMs(instant, timeZone);
  return instant / 1000;
}

/** Renders an instant as the scenario's wall clock: `07:00`, `07:00:30`, or with a date when it is another day. */
export function formatScenarioTime(tst: number, date: string, timeZone: string): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
      .formatToParts(tst * 1000)
      .map(({ type, value }) => [type, value]),
  );
  const clock = `${parts.hour}:${parts.minute}${parts.second === '00' ? '' : `:${parts.second}`}`;
  const day = `${parts.year}-${parts.month}-${parts.day}`;
  return day === date ? clock : `${day} ${clock}`;
}

/** Converts a scenario position to latitude and longitude. */
export function toCoordinates(point: ScenarioPoint): { lat: number; lon: number } {
  const degrees = 180 / Math.PI;
  const lat = SCENARIO_ORIGIN.lat + (point.y / EARTH_RADIUS_METERS) * degrees;
  const lon =
    SCENARIO_ORIGIN.lon +
    (point.x / (EARTH_RADIUS_METERS * Math.cos(SCENARIO_ORIGIN.lat / degrees))) * degrees;
  return { lat: round(lat), lon: round(lon) };
}

type BuildContext = { scenario: Scenario; date: string; seed: number; tidPrefix: string };

type Observation = { tst: number; point: ScenarioPoint; acc: number };

type QueuedDelivery = ScenarioDelivery & {
  /** 0 for a fix delivered as observed, 1 for one delayed or repeated. */
  group: number;
  /** Breaks ties within a group: observation order, or its reverse for newest-first batches. */
  order: number;
  deviceIndex: number;
};

function deliverDevice(
  context: BuildContext,
  device: ScenarioDevice,
  deviceIndex: number,
): QueuedDelivery[] {
  const observations = observe(context, device);
  const at = (time: ScenarioTime) => scenarioInstant(context.date, time, context.scenario.timeZone);
  const rules = device.delivery ?? [];

  const toPayload = ({ tst, point, acc }: Observation): LocationPayload => {
    const { lat, lon } = toCoordinates(point);
    return { _type: 'location', tid: `${context.tidPrefix}${device.tid}`, tst, lat, lon, acc };
  };

  let queued: QueuedDelivery[] = observations.map((observation) => ({
    deliveredAt: observation.tst,
    payload: toPayload(observation),
    group: 0,
    order: observation.tst,
    deviceIndex,
  }));

  for (const rule of rules) {
    if (rule.kind !== 'drop') continue;
    const [from, to] = [at(rule.from), at(rule.to)];
    queued = queued.filter(({ payload }) => payload.tst < from || payload.tst >= to);
  }
  for (const rule of rules) {
    if (rule.kind !== 'delay') continue;
    const [from, to, deliveredAt] = [at(rule.from), at(rule.to), at(rule.deliveredAt)];
    for (const delivery of queued) {
      if (delivery.payload.tst < from || delivery.payload.tst >= to) continue;
      delivery.deliveredAt = deliveredAt;
      delivery.group = 1;
      delivery.order = rule.order === 'newest-first' ? -delivery.payload.tst : delivery.payload.tst;
    }
  }
  for (const rule of rules) {
    if (rule.kind !== 'duplicate') continue;
    const observedAt = at(rule.observedAt);
    const original = queued.find(({ payload }) => payload.tst === observedAt);
    if (!original) {
      throw new Error(`${context.scenario.name}: no fix at ${rule.observedAt} to duplicate`);
    }
    queued.push({
      ...original,
      payload: { ...original.payload },
      deliveredAt: original.deliveredAt + (rule.after ?? DEFAULT_DUPLICATE_AFTER_SECONDS),
      group: 1,
    });
  }
  return queued;
}

/** Every fix the device observes, one per second at most, in time order. */
function observe(context: BuildContext, device: ScenarioDevice): Observation[] {
  const { scenario, date } = context;
  const at = (time: ScenarioTime) => scenarioInstant(date, time, scenario.timeZone);
  const random = seededRandom(`${context.seed}:${device.tid}`);
  const byTime = new Map<number, Observation>();
  const place = (location: ScenarioLocation) => resolveLocation(scenario, location);
  const jittered = (point: ScenarioPoint, jitter: number): ScenarioPoint => {
    // Uniform over a disc: the square root keeps fixes from bunching at the centre.
    const distance = jitter * Math.sqrt(random());
    const angle = 2 * Math.PI * random();
    return { x: point.x + distance * Math.cos(angle), y: point.y + distance * Math.sin(angle) };
  };

  for (const segment of device.timeline) {
    if (segment.kind === 'fix') {
      const tst = at(segment.time);
      byTime.set(tst, {
        tst,
        point: place(segment.place),
        acc: segment.acc ?? DEFAULT_ACCURACY_METERS,
      });
      continue;
    }
    const [from, to] = [at(segment.from), at(segment.to)];
    if (to <= from) throw new Error(`${scenario.name}: ${segment.kind} ends before it starts`);
    if (segment.kind === 'outage') {
      for (const tst of byTime.keys()) if (tst >= from && tst < to) byTime.delete(tst);
      continue;
    }
    const every = segment.every ?? DEFAULT_EVERY_SECONDS;
    const acc = segment.acc ?? DEFAULT_ACCURACY_METERS;
    let positionAt: (fraction: number) => ScenarioPoint;
    if (segment.kind === 'stay') {
      const at = place(segment.place);
      positionAt = () => at;
    } else {
      const route = resolveRoute(scenario, segment.route);
      positionAt = (fraction) => pointAlong(route, fraction);
    }
    const jitter =
      segment.jitter ??
      (segment.kind === 'stay' ? DEFAULT_STAY_JITTER_METERS : DEFAULT_TRAVEL_JITTER_METERS);
    for (let tst = from; tst < to; tst += every) {
      const position = positionAt((tst - from) / (to - from));
      byTime.set(tst, { tst, point: jittered(position, jitter), acc });
    }
  }
  return [...byTime.values()].sort((a, b) => a.tst - b.tst);
}

function findPlace(scenario: Scenario, name: string): ScenarioPlace {
  const found = scenario.places.find((place) => place.name === name);
  if (!found) throw new Error(`${scenario.name}: no place called ${name}`);
  return found;
}

function resolveLocation(scenario: Scenario, location: ScenarioLocation): ScenarioPoint {
  return typeof location === 'string' ? findPlace(scenario, location).at : location;
}

/** A route's points, with a named place at either end moved to just outside it. */
function resolveRoute(scenario: Scenario, route: ScenarioLocation[]): ScenarioPoint[] {
  if (route.length < 2) throw new Error(`${scenario.name}: a route needs two points`);
  const points = route.map((location) => resolveLocation(scenario, location));
  const edge = (location: ScenarioLocation, toward: ScenarioPoint): ScenarioPoint | undefined => {
    if (typeof location !== 'string') return undefined;
    const { at, radius } = findPlace(scenario, location);
    const length = Math.hypot(toward.x - at.x, toward.y - at.y);
    const offset = (radius + ROUTE_EDGE_MARGIN_METERS) / length;
    return { x: at.x + (toward.x - at.x) * offset, y: at.y + (toward.y - at.y) * offset };
  };
  const last = points.length - 1;
  points[0] = edge(route[0]!, points[1]!) ?? points[0]!;
  points[last] = edge(route[last]!, points[last - 1]!) ?? points[last]!;
  return points;
}

/** The point `fraction` of the way along a polyline, by distance. */
function pointAlong(route: ScenarioPoint[], fraction: number): ScenarioPoint {
  const lengths = route
    .slice(1)
    .map((point, i) => Math.hypot(point.x - route[i]!.x, point.y - route[i]!.y));
  let remaining = fraction * lengths.reduce((sum, length) => sum + length, 0);
  for (const [i, length] of lengths.entries()) {
    if (remaining <= length || i === lengths.length - 1) {
      const t = length === 0 ? 0 : remaining / length;
      const [a, b] = [route[i]!, route[i + 1]!];
      return { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
    }
    remaining -= length;
  }
  return route[route.length - 1]!;
}

/** The zone's UTC offset at an instant (ms). */
function offsetMs(instantMs: number, timeZone: string): number {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: 'numeric',
      day: 'numeric',
      hour: 'numeric',
      minute: 'numeric',
      second: 'numeric',
    })
      .formatToParts(instantMs)
      .map(({ type, value }) => [type, Number(value)]),
  );
  const asUtc = Date.UTC(
    parts.year!,
    parts.month! - 1,
    parts.day!,
    parts.hour!,
    parts.minute!,
    parts.second!,
  );
  return asUtc - Math.floor(instantMs / 1000) * 1000;
}

/** A deterministic generator in [0, 1): mulberry32, seeded with an FNV-1a hash of `key`. */
function seededRandom(key: string): () => number {
  let state = 2166136261;
  for (const char of key) state = Math.imul(state ^ char.charCodeAt(0), 16777619) >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function round(value: number): number {
  const scale = 10 ** COORDINATE_DECIMALS;
  return Math.round(value * scale) / scale;
}
