import { DEFAULT_VISIT_DETECTION_OPTIONS } from '@/application/detect-visits.ts';
import { distanceMeters } from '@/application/replay-geofence.ts';
import type { PathPoint, TripQualityReason } from '@/domain/types.ts';

/** Fixes further apart than this are not joined: the user could have gone anywhere between (seconds). */
export const MAX_FIX_GAP_SECONDS = 5 * 60;

/**
 * Two fixes further apart than this speed could cover are a bad fix, not
 * travel, and are not joined (meters per second: 360 km/h).
 */
export const MAX_PLAUSIBLE_SPEED_MPS = 100;

export type MeasuredPath = {
  /** Runs of fixes that join up, oldest first; a gap or a jump starts the next. */
  segments: PathPoint[][];
  /** Along the segments, leaving out the breaks between them (meters). */
  meters: number;
  /** The time the segments span, leaving out the breaks between them (seconds). */
  observedSeconds: number;
  /** `gap`, `jump` and `low-accuracy`, each at most once, in the order first seen. */
  reasons: TripQualityReason[];
};

/**
 * Traces a route through fixes, oldest first: how trips and day timeline legs
 * both measure distance. Fixes less accurate than `maxAccuracyMeters` are left
 * out, as for visited places. Two fixes more than {@link MAX_FIX_GAP_SECONDS}
 * apart, or further apart than {@link MAX_PLAUSIBLE_SPEED_MPS} could cover, are
 * not joined: the route breaks into segments there rather than guess.
 */
export function measurePath(
  fixes: Iterable<PathPoint & { acc?: number }>,
  maxAccuracyMeters = DEFAULT_VISIT_DETECTION_OPTIONS.maxAccuracyMeters,
): MeasuredPath {
  const reasons = new Set<TripQualityReason>();
  const segments: PathPoint[][] = [];
  let meters = 0;
  let observedSeconds = 0;

  for (const fix of fixes) {
    if ((fix.acc ?? 0) > maxAccuracyMeters) {
      reasons.add('low-accuracy');
      continue;
    }
    const point: PathPoint = { lat: fix.lat, lon: fix.lon, tst: fix.tst };
    let segment = segments.at(-1);
    const previous = segment?.at(-1);
    if (previous) {
      const seconds = point.tst - previous.tst;
      const distance = distanceMeters(previous, point.lat, point.lon);
      // The same fix again.
      if (seconds === 0 && distance === 0) continue;
      if (seconds > MAX_FIX_GAP_SECONDS) {
        reasons.add('gap');
        segment = undefined;
      } else if (distance > seconds * MAX_PLAUSIBLE_SPEED_MPS) {
        reasons.add('jump');
        segment = undefined;
      } else {
        meters += distance;
        observedSeconds += seconds;
      }
    }
    if (segment) segment.push(point);
    else segments.push([point]);
  }

  return { segments, meters, observedSeconds, reasons: [...reasons] };
}
