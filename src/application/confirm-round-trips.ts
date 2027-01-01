import { DEFAULT_VISIT_DETECTION_OPTIONS } from '@/application/detect-visits.ts';
import { distanceMeters } from '@/application/replay-geofence.ts';
import type { Area, AreaMove, LocationPayload } from '@/domain/types.ts';

/** A round trip that lasts longer than this counts, however close it stayed (seconds). */
export const ROUND_TRIP_MIN_SECONDS = 5 * 60;

/**
 * A shorter round trip counts when a reliable fix shows the user went more than
 * this far beyond the edge of every area they left, even allowing for the fix's
 * accuracy.
 */
export const ROUND_TRIP_MIN_METERS_BEYOND_EDGE = 100;

/** Fixes less accurate than this show nothing, as for visited places (meters). */
const MAX_ACCURACY_METERS = DEFAULT_VISIT_DETECTION_OPTIONS.maxAccuracyMeters;

/** One user's fixes from `from` to `to`, both included, oldest first. */
export type UserFixes = (range: {
  from: number;
  to: number;
}) => AsyncIterable<Pick<LocationPayload, 'lat' | 'lon' | 'tst' | 'acc'>>;

/** A trip that came back to the place it left, such as a walk around the block. */
export function isRoundTrip(move: AreaMove): boolean {
  return move.fromAreaId === move.toAreaId;
}

/**
 * The moves, less the round trips nothing shows were real.
 *
 * Leaving an area and coming back can be a walk around the block, or GPS
 * drifting over the edge while the phone sits still. A round trip counts when
 * it lasted longer than {@link ROUND_TRIP_MIN_SECONDS}, or when a reliable fix
 * on the way (accuracy 200 m or better) was more than
 * {@link ROUND_TRIP_MIN_METERS_BEYOND_EDGE} beyond the edge of every area of the
 * stay, even at the near side of its accuracy. Other moves are kept as they are.
 *
 * Only short round trips read fixes, and only their own few minutes of them.
 *
 * @param fixes The user's fixes. Without them only the time rule applies.
 */
export async function confirmRoundTrips(
  moves: AreaMove[],
  areas: Area[],
  fixes?: UserFixes,
): Promise<AreaMove[]> {
  const areasById = new Map(areas.map((area) => [area.id, area]));
  const confirmed: AreaMove[] = [];
  for (const move of moves) {
    if (!isRoundTrip(move) || (await isRoundTripSupported(move, areasById, fixes))) {
      confirmed.push(move);
    }
  }
  return confirmed;
}

async function isRoundTripSupported(
  move: AreaMove,
  areasById: ReadonlyMap<string, Area>,
  fixes: UserFixes | undefined,
): Promise<boolean> {
  if (move.arrivedAt - move.leftAt > ROUND_TRIP_MIN_SECONDS) return true;
  if (!fixes) return false;

  // A deleted area has no edge left to measure from.
  const left = (move.fromAreaIds ?? [move.fromAreaId]).flatMap((id) => areasById.get(id) ?? []);
  if (left.length === 0) return false;

  for await (const fix of fixes({ from: move.leftAt, to: move.arrivedAt })) {
    if ((fix.acc ?? 0) > MAX_ACCURACY_METERS) continue;
    const isFarFromAll = left.every(
      (area) =>
        distanceMeters(area, fix.lat, fix.lon) - (fix.acc ?? 0) >
        area.radius + ROUND_TRIP_MIN_METERS_BEYOND_EDGE,
    );
    if (isFarFromAll) return true;
  }
  return false;
}
