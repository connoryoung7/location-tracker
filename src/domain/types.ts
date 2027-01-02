/** Base type shared by all OwnTracks payloads */
type OwnTracksBase = {
  _type: string;
};

/** Location report from the device */
export type LocationPayload = OwnTracksBase & {
  _type: 'location';
  /** Latitude (degrees) */
  lat: number;
  /** Longitude (degrees) */
  lon: number;
  /** Timestamp of the GPS fix (Unix epoch seconds) */
  tst: number;
  /** Tracker ID used to display user initials (required for HTTP mode) */
  tid: string;
  /** Accuracy of the location fix (meters, only present if non-zero) */
  acc?: number;
  /** Altitude above sea level (meters, only present if non-zero) */
  alt?: number;
  /** Battery level (0-100%) */
  batt?: number;
  /** Battery status: 0=unknown, 1=unplugged, 2=charging, 3=full */
  bs?: 0 | 1 | 2 | 3;
  /** Velocity (km/h, only present if non-zero) */
  vel?: number;
  /** Trigger for the location report: p=ping, c=circular, C=circular(iOS), b=beacon, r=reportLocation, u=manual, t=timer, v=monitoring */
  t?: string;
  /** Internet connectivity: w=WiFi, o=offline, m=mobile */
  conn?: 'w' | 'o' | 'm';
  /** Course over ground (degrees, only present if non-zero) */
  cog?: number;
  /** Vertical accuracy (meters, only present if non-zero) */
  vac?: number;
  /** Barometric pressure (kPa) */
  p?: number;
  /** Point of interest name */
  poi?: string;
  /** Base64 encoded image associated with POI */
  image?: string;
  /** Filename of image associated with POI */
  imagename?: string;
  /** Monitoring mode: 1=significant, 2=move */
  m?: 1 | 2;
  /** Name of connected WiFi SSID */
  SSID?: string;
  /** WiFi access point BSSID */
  BSSID?: string;
  /** Tag name */
  tag?: string;
  /** Region radius for enter/leave events (meters) */
  rad?: number;
  /** List of region names the device is currently in */
  inregions?: string[];
  /** List of region IDs the device is currently in */
  inrids?: string[];
  /** Original MQTT topic (included in HTTP payloads) */
  topic?: string;
  /** Timestamp of message creation if it differs from tst (Unix epoch seconds) */
  created_at?: number;
  /** List of motion states detected */
  motionactivities?: string[];
};

/** Last Will and Testament - published when connection to the broker is lost */
export type LwtPayload = OwnTracksBase & {
  _type: 'lwt';
  /** Timestamp at which the app first connected (Unix epoch seconds) */
  tst: number;
};

/** A geographical region or BLE beacon definition */
export type WaypointPayload = OwnTracksBase & {
  _type: 'waypoint';
  /** Name of the waypoint */
  desc: string;
  /** Timestamp of waypoint creation (Unix epoch seconds) */
  tst: number;
  /** Latitude (degrees) */
  lat?: number;
  /** Longitude (degrees) */
  lon?: number;
  /** Radius around the waypoint (meters) */
  rad?: number;
  /** UUID of BLE Beacon */
  uuid?: string;
  /** Major number of BLE Beacon */
  major?: number;
  /** Minor number of BLE Beacon */
  minor?: number;
  /** Region ID, created automatically */
  rid?: string;
};

/** Enter/leave event for a waypoint region or beacon */
export type TransitionPayload = OwnTracksBase & {
  _type: 'transition';
  /** Timestamp at which event occurred (Unix epoch seconds) */
  tst: number;
  /** Timestamp of the waypoint creation (Unix epoch seconds) */
  wtst: number;
  /** Accuracy of geographical coordinates (meters) */
  acc: number;
  /** Event type */
  event: 'enter' | 'leave';
  /** Latitude at which event occurred (degrees) */
  lat?: number;
  /** Longitude at which event occurred (degrees) */
  lon?: number;
  /** Tracker ID (required for HTTP mode) */
  tid?: string;
  /** Name of the waypoint */
  desc?: string;
  /** Trigger type: c=circular, b=beacon, l=location */
  t?: 'c' | 'b' | 'l';
  /** Region ID */
  rid?: string;
};

/** BLE beacon ranging data */
export type BeaconPayload = OwnTracksBase & {
  _type: 'beacon';
  /** Name of seen beacon */
  desc?: string;
  /** UUID of seen beacon */
  uuid?: string;
  /** Major number of seen beacon */
  major?: number;
  /** Minor number of seen beacon */
  minor?: number;
  /** Timestamp at which beacon was seen (Unix epoch seconds) */
  tst?: number;
  /** Accuracy of proximity value (meters) */
  acc?: number;
  /** Received signal strength (decibels) */
  rssi?: number;
  /** Relative distance to beacon: 0=unknown, 1=immediate, 2=near, 3=far */
  prox?: 0 | 1 | 2 | 3;
};

/** Step counter data */
export type StepsPayload = OwnTracksBase & {
  _type: 'steps';
  /** Timestamp of request (Unix epoch seconds) */
  tst: number;
  /** Steps walked in specified time period */
  steps: number;
  /** Effective start of time period (Unix epoch seconds) */
  from: number;
  /** Effective end of time period (Unix epoch seconds) */
  to: number;
};

/** User identification and display data */
export type CardPayload = OwnTracksBase & {
  _type: 'card';
  /** Tracker ID to associate card with */
  tid: string;
  /** Name to identify the user */
  name?: string;
  /** Base64 encoded PNG image for the user */
  face?: string;
};

/** Bulk waypoint export */
export type WaypointsPayload = OwnTracksBase & {
  _type: 'waypoints';
  /** Array of waypoint messages */
  waypoints: WaypointPayload[];
  /** Identification of the creator */
  _creator?: string;
};

/** Encrypted message wrapper */
export type EncryptedPayload = OwnTracksBase & {
  _type: 'encrypted';
  /** Encrypted and Base64 encoded original JSON message */
  data: string;
};

/** Device status and capabilities */
export type StatusPayload = OwnTracksBase & {
  _type: 'status';
  altimeterAuthorizationStatus?: string;
  altimeterIsRelativeAltitudeAvailable?: boolean;
  backgroundRefreshStatus?: boolean;
  deviceIdentifierForVendor?: string;
  deviceModel?: string;
  deviceSystemName?: string;
  deviceSystemVersion?: string;
  deviceUserInterfaceIdiom?: string;
  locale?: string;
  localeUsesMetricSystem?: boolean;
  locationManagerAuthorizationStatus?: string;
  motionActivityManagerAuthorizationStatus?: string;
  motionActivityManagerIsActivityAvailable?: boolean;
  noMap?: number;
  noRevgeo?: number;
  pedometerIsDistanceAvailable?: boolean;
  pedometerIsFloorCountingAvailable?: boolean;
  pedometerIsStepCountingAvailable?: boolean;
  version?: string;
};

/** Remote command request */
export type CmdPayload = OwnTracksBase & {
  _type: 'cmd';
  /** Action to perform */
  action:
    | 'dump'
    | 'status'
    | 'reportSteps'
    | 'reportLocation'
    | 'clearWaypoints'
    | 'setWaypoints'
    | 'setConfiguration'
    | 'waypoints';
  /** Configuration to import (for setConfiguration) */
  configuration?: Record<string, unknown>;
  /** Waypoints to import (for setWaypoints) */
  waypoints?: WaypointPayload[];
  /** Start timestamp for step reporting range (Unix epoch seconds) */
  from?: number;
  /** End timestamp for step reporting range (Unix epoch seconds) */
  to?: number;
};

/** Feature request message */
export type RequestPayload = OwnTracksBase & {
  _type: 'request';
  /** Request type */
  request: string;
  /** Tour specification for tour requests */
  tour?: Record<string, unknown>;
};

/** Union of all OwnTracks payload types that can be sent to the server */
export type OwnTracksPayload =
  | LocationPayload
  | LwtPayload
  | WaypointPayload
  | TransitionPayload
  | BeaconPayload
  | StepsPayload
  | CardPayload
  | WaypointsPayload
  | EncryptedPayload
  | StatusPayload
  | CmdPayload
  | RequestPayload;

export type Geofence = {
  waypoint: WaypointPayload;
  isInside: boolean;
};

export enum CoordinatePrecision {
  /** ~111 km — country/region level */
  Country = 0,
  /** ~11 km — city level */
  City = 1,
  /** ~1.1 km — neighborhood level */
  Neighborhood = 2,
  /** ~110 m — street/block level */
  Street = 3,
  /** ~11 m — building level */
  Building = 4,
  /** ~1.1 m — room level */
  Room = 5,
  /** ~0.11 m — very precise */
  VeryPrecise = 6,
}

export type Address = {
  street?: string;
  city?: string;
  state?: string;
  country?: string;
  countryCode?: string;
  postalCode?: string;
  displayName: string;
};

export type GeocodingResult = {
  address?: Address;
  lat: number;
  lon: number;
};

/** A predefined circular geofence owned by a single user. */
export type Area = {
  id: string;
  userId: string;
  name: string;
  lat: number;
  lon: number;
  /** Radius in meters. */
  radius: number;
  /** The user's category this area is in; absent when it is uncategorised. */
  categoryId?: string;
};

/**
 * The palette a category's colour comes from, in the order new categories take
 * them. Stored as these keys rather than hex values, so the page can use a
 * different shade of each for the light and dark basemaps.
 *
 * Only three: on a map any two categories can sit side by side, and these are
 * the only three that stay distinguishable from one another in both themes,
 * colour-blind viewers included (checked with the dataviz skill's validator,
 * all pairs). Green, red and violet are already taken by entered events,
 * exited events and visited places. A fourth category repeats a colour; the
 * sidebar and popups name categories, so colour is never the only cue.
 */
export const AREA_CATEGORY_COLORS = ['blue', 'orange', 'aqua'] as const;

export type AreaCategoryColor = (typeof AREA_CATEGORY_COLORS)[number];

/** One of a user's categories for their areas, such as "Home" or "Gym". */
export type AreaCategory = {
  id: string;
  userId: string;
  name: string;
  color: AreaCategoryColor;
};

/** State handed from a committed replay to the next live location. */
export type GeofenceReplayState = {
  lastEvaluatedAt?: number;
  inside: string[];
  pending: [string, number][];
};

/**
 * A stretch of time a user stayed in one spot, detected from their location
 * history. Inferred, not reported by the device.
 */
export type Visit = {
  /** Mean of the fixes that make up the visit (degrees). */
  lat: number;
  lon: number;
  /** Timestamp of the first fix at the spot (Unix epoch seconds). */
  arrivedAt: number;
  /** Estimated time the user left (Unix epoch seconds). */
  departedAt: number;
  /** How many location fixes the visit was built from. */
  locationCount: number;
};

/**
 * A stretch of travel between two stops, detected from location history.
 * Inferred, not reported by the device. An area {@link Trip} can split into
 * several legs at the places the user stopped on the way.
 */
export type Leg = {
  /** When the user set off (Unix epoch seconds); the previous stop's estimated departure. */
  startedAt: number;
  /** When the user arrived at the next stop, or the last fix if they never stopped. */
  endedAt: number;
  /** The route, oldest first: the start, every usable fix on the way, then the end. */
  path: PathPoint[];
  /**
   * Measured through the fixes on the way, as for a trip (meters). Unknown when
   * the fixes break off or there are none: never a straight line between stops.
   */
  distanceMeters: number | null;
  /** The fixes on the way in runs that join up, oldest first; none when no fixes were reported. */
  segments: PathPoint[][];
  /** No fixes were reported on the way, so `path` is only the two stops. */
  isPathEstimated: boolean;
  /** The user had not stopped again by the last fix, so the leg may still be going. */
  isOngoing: boolean;
};

/** A named feature on the map, such as a shop or a park, that a user might have visited. */
export type PointOfInterest = {
  /** Identifier from the data source, e.g. `node/123` for OpenStreetMap. */
  id: string;
  name: string;
  /** Human-readable kind of place, e.g. `Grocery store`. */
  category: string;
  lat: number;
  lon: number;
};

/**
 * One trip between a user's areas: from a stay in one or more of them to the
 * next. Worked out from their area events, so it is only as precise as those
 * are. A stay is named after its smallest area (see `AreaMoveTracker`), and a
 * round trip, such as a walk around the block, goes from a place back to it.
 */
export type AreaMove = {
  /** The area the stay the user left is named after. */
  fromAreaId: string;
  /** The area the stay the user arrived at is named after. */
  toAreaId: string;
  /**
   * Every area of the stay the user left, the one it is named after first.
   * Absent means only `fromAreaId`.
   */
  fromAreaIds?: string[];
  /**
   * Every area of the stay the user arrived at so far, the one it is named
   * after first. Absent means only `toAreaId`.
   */
  toAreaIds?: string[];
  /**
   * When leaving was confirmed (Unix epoch seconds). Exits wait out the geofence
   * cushion, so between areas close together the arrival can be confirmed
   * first; this is then capped at `arrivedAt`.
   */
  leftAt: number;
  /** When the user entered the area they moved to (Unix epoch seconds). */
  arrivedAt: number;
};

/**
 * Where a user is in their graph of areas, going by their latest area events.
 * This is the "you are here" a notification rule will check progress against.
 */
export type AreaPosition =
  /** Inside an area. With overlapping areas, the smallest, then the lowest ID. */
  | { kind: 'at'; areaId: string; since: number }
  /** Outside every area, having last left this one. */
  | { kind: 'travelling'; fromAreaId: string; since: number }
  /** No area events to go by. */
  | { kind: 'unknown' };

/** The most areas a route rule's path can have. */
export const MAX_ROUTE_RULE_STEPS = 10;

/** The most stops a route rule allows between one step and the next. */
export const MAX_ROUTE_RULE_STOPS = 10;

/**
 * A notification that fires when a user goes through some of their areas in
 * order: "Home → Gym → Work". It fires on arriving at the last step.
 */
export type RouteRule = {
  id: string;
  /** The user whose moves the rule follows. */
  userId: string;
  name: string;
  /** Area IDs, in the order the user must reach them. At least two. */
  steps: string[];
  /**
   * How many other areas the user may stop at between one step and the next.
   * 0 means the moves must come back to back.
   */
  maxStops: number;
  /** The most time from leaving the first step to arriving at the last, if limited. */
  withinSeconds: number | null;
  isEnabled: boolean;
};

/** A time a route rule fired. One per rule and arrival, so a fix seen twice notifies once. */
export type RouteRuleFiring = {
  ruleId: string;
  userId: string;
  /** When the user arrived at the rule's last step (Unix epoch seconds). */
  arrivedAt: number;
  /** When the notification was sent (Unix epoch seconds). */
  firedAt: number;
};

export type AreaVisit = {
  userId: string;
  areaId: string;
  areaName: string;
  enteredAt: number | null;
  exitedAt: number | null;
  status: 'closed' | 'open' | 'diagnostic';
  entryEventId: number | null;
  exitEventId: number | null;
  flags: string[];
};

export type ObservationCoverage = {
  earliest: number | null;
  latest: number | null;
  first: number | null;
  last: number | null;
};

/** A point the user was at, at a moment (Unix epoch seconds). */
export type PathPoint = { lat: number; lon: number; tst: number };

/**
 * Why a trip's route is not one clean run of fixes:
 *
 * - `gap`: no fix for more than five minutes, or none near one end.
 * - `jump`: two fixes further apart than anyone could travel between them.
 * - `low-accuracy`: fixes too inaccurate to use were left out.
 * - `missing-origin`: the history starts part-way through the stay it left.
 * - `missing-destination`: the user has not arrived anywhere yet.
 * - `no-path`: no fix between setting off and arriving.
 */
export type TripQualityReason =
  | 'gap'
  | 'jump'
  | 'low-accuracy'
  | 'missing-origin'
  | 'missing-destination'
  | 'no-path';

/**
 * How far a trip's fixes can be trusted:
 *
 * - `complete`: fixes all the way, so its route and distance are known.
 * - `incomplete`: an end is missing, or the fixes break off on the way.
 * - `estimated`: known only from the area events, with no fix on the way.
 */
export type TripStatus = 'complete' | 'incomplete' | 'estimated';

/** One end of a trip: the stay's area and the visit to it. */
export type TripEndpoint = {
  /** The area the stay is named after, as for the move. */
  areaId: string;
  /**
   * The `area.entered` event that began the user's visit to that area, which
   * identifies the visit. Unknown when the history starts part-way through it.
   * Recomputing a user's events gives them new IDs.
   */
  entryEventId: number | null;
};

/**
 * A move from one area to another (or back to the same one), with the route
 * the user's fixes show. Worked out from area events and fixes when asked for;
 * nothing stores it. Its times are those of the move: `startedAt` is when
 * leaving was confirmed, and `endedAt` when the user arrived.
 */
export type Trip = {
  userId: string;
  origin: TripEndpoint;
  /** Unknown while the user has not arrived anywhere yet. */
  destination: TripEndpoint | null;
  /** Unix epoch seconds. */
  startedAt: number;
  /** Unix epoch seconds; `null` while the user has not arrived anywhere yet. */
  endedAt: number | null;
  /** From setting off to arriving, or to the latest fix while not yet arrived (seconds). */
  elapsedSeconds: number;
  /** The part of `elapsedSeconds` that fixes cover, joined up (seconds). */
  observedSeconds: number;
  /** The rest of `elapsedSeconds`, when nobody knows where the user was (seconds). */
  unknownSeconds: number;
  /** The fixes on the way, in runs that join up, oldest first. */
  segments: PathPoint[][];
  /** Along `segments`, only when `status` is `complete` (meters); never a straight-line guess. */
  distanceMeters: number | null;
  status: TripStatus;
  /** Each at most once; empty for a clean run of fixes. */
  reasons: TripQualityReason[];
  /** Which version of the rules worked the trip out, so a stored copy can tell it is stale. */
  algorithmVersion: number;
};
