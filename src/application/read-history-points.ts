import { DEFAULT_VISIT_DETECTION_OPTIONS } from '@/application/detect-visits.ts';
import { MAX_FIX_GAP_SECONDS } from '@/application/measure-path.ts';
import type { LocationHistoryRepository } from '@/domain/ports.ts';
import type { LocationPayload } from '@/domain/types.ts';

/** Goes up whenever the rules for `isReliable` or `gapSeconds` change. */
export const HISTORY_POINTS_REVISION = 1;

/** How many points a page holds unless asked for another size. */
export const DEFAULT_HISTORY_PAGE_SIZE = 1_000;

/** The most points one page may hold. */
export const MAX_HISTORY_PAGE_SIZE = 5_000;

/** One stored location fix, with what it says about the route. */
export type HistoryPoint = {
  /** When the fix was taken, in Unix epoch seconds. */
  tst: number;
  lat: number;
  lon: number;
  /** How accurate the phone said the fix was, in meters; null when it didn't say. */
  acc: number | null;
  /**
   * Whether the fix is accurate enough to trace a route through: within the
   * 200 m that visits and trips use. A fix without an accuracy counts.
   */
  isReliable: boolean;
  /**
   * On a reliable fix, the seconds since the reliable fix before it, when
   * that is more than {@link MAX_FIX_GAP_SECONDS}: the route breaks here, as
   * the user could have gone anywhere in between. Null otherwise, on an
   * unreliable fix, and on the first reliable fix of the query.
   */
  gapSeconds: number | null;
};

/** Where the next page starts, and what it needs to mark its first gap. */
export type HistoryPointCursor = {
  /** The last timestamp returned. */
  tst: number;
  /** How many fixes at that timestamp were returned, to skip on the next page. */
  seen: number;
  /** The last reliable fix returned so far, if there was one. */
  lastReliableTst: number | null;
};

export type HistoryPointPage = {
  points: HistoryPoint[];
  /** Pass back for the next page; null on the last. */
  nextCursor: HistoryPointCursor | null;
};

type Fix = Pick<LocationPayload, 'lat' | 'lon' | 'tst' | 'acc'>;

/**
 * Marks each fix, oldest first, with whether it is reliable and the gap before
 * it. `lastReliableTst` is the reliable fix before the first, when there is one.
 */
export function markGaps(
  fixes: Iterable<Fix>,
  {
    lastReliableTst = null,
    maxAccuracyMeters = DEFAULT_VISIT_DETECTION_OPTIONS.maxAccuracyMeters,
  }: { lastReliableTst?: number | null; maxAccuracyMeters?: number } = {},
): HistoryPoint[] {
  const points: HistoryPoint[] = [];
  let previous = lastReliableTst;
  for (const fix of fixes) {
    const isReliable = (fix.acc ?? 0) <= maxAccuracyMeters;
    const since = isReliable && previous !== null ? fix.tst - previous : null;
    points.push({
      tst: fix.tst,
      lat: fix.lat,
      lon: fix.lon,
      acc: fix.acc ?? null,
      isReliable,
      gapSeconds: since !== null && since > MAX_FIX_GAP_SECONDS ? since : null,
    });
    if (isReliable) previous = fix.tst;
  }
  return points;
}

/**
 * Reads one page of a user's fixes in `[from, to)`, oldest first, each marked
 * by {@link markGaps}. Follow `nextCursor` to read the rest: every fix comes
 * exactly once, in the order they are stored, by time and then by arrival. A
 * fix stored later for a time already read is not returned.
 */
export async function readHistoryPointPage(
  history: Pick<LocationHistoryRepository, 'listLocations'>,
  userId: string,
  { from, to }: { from: number; to: number },
  {
    cursor,
    limit = DEFAULT_HISTORY_PAGE_SIZE,
  }: { cursor?: HistoryPointCursor; limit?: number } = {},
): Promise<HistoryPointPage> {
  const fixes: Fix[] = [];
  let skip = cursor?.seen ?? 0;
  let hasMore = false;
  // `listLocations` includes its end, and the window doesn't.
  for await (const fix of history.listLocations(userId, {
    from: cursor?.tst ?? from,
    to: to - 1,
  })) {
    if (skip > 0 && fix.tst === cursor?.tst) {
      skip -= 1;
      continue;
    }
    if (fixes.length === limit) {
      hasMore = true;
      break;
    }
    fixes.push(fix);
  }

  const points = markGaps(fixes, { lastReliableTst: cursor?.lastReliableTst ?? null });
  const last = points.at(-1);
  if (!hasMore || !last) return { points, nextCursor: null };
  const atLast = points.filter((point) => point.tst === last.tst).length;
  return {
    points,
    nextCursor: {
      tst: last.tst,
      seen: atLast + (cursor?.tst === last.tst ? cursor.seen : 0),
      lastReliableTst:
        points.findLast((point) => point.isReliable)?.tst ?? cursor?.lastReliableTst ?? null,
    },
  };
}

/** A cursor as the opaque text a client passes back. */
export function encodeHistoryCursor(cursor: HistoryPointCursor): string {
  return Buffer.from(
    `1:${cursor.tst}:${cursor.seen}:${cursor.lastReliableTst ?? ''}`,
    'utf8',
  ).toString('base64url');
}

/**
 * Reads a cursor a client passed back, or null when it is not one this query
 * could have given: from another version, or from outside `[from, to)`.
 */
export function decodeHistoryCursor(
  text: string,
  { from, to }: { from: number; to: number },
): HistoryPointCursor | null {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(text)) return null;
  const match = /^1:(\d{1,12}):(\d{1,9}):(\d{1,12})?$/.exec(
    Buffer.from(text, 'base64url').toString('utf8'),
  );
  if (!match) return null;
  const tst = Number(match[1]);
  const seen = Number(match[2]);
  const lastReliableTst = match[3] === undefined ? null : Number(match[3]);
  if (tst < from || tst >= to || seen < 1) return null;
  if (lastReliableTst !== null && (lastReliableTst > tst || lastReliableTst < from)) return null;
  return { tst, seen, lastReliableTst };
}
