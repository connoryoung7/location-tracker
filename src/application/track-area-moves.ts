import { distanceMeters } from '@/application/replay-geofence.ts';
import { DEFAULT_VISIT_DETECTION_OPTIONS } from '@/application/detect-visits.ts';
import type { LocationHistoryRepository } from '@/domain/ports.ts';
import type { Area } from '@/domain/types.ts';
import type { GeofenceEvent } from '@/domain/events.ts';
import type { AreaMove, AreaPosition } from '@/domain/types.ts';

/**
 * Follows one user's area events, in time order, and says when they have moved
 * from one area to another and where they are now.
 *
 * Built to be fed the same events whether they are read back from history (to
 * draw the graph) or arrive live (for notifications, later), so both always
 * agree on what counts as a move.
 *
 * A move from A to B is recorded in one of two ways:
 *
 * - **Via the outside.** The user exits A, leaving them in no area at all, and
 *   the next area they enter is B. Returning to A requires elapsed time or distance evidence.
 * - **Handed over.** The user exits A while still inside B, and they entered B
 *   after A. Exits wait out the geofence cushion, so walking between two areas
 *   close together usually enters B before A's exit is confirmed. When B was
 *   entered before A instead, A sat inside B (a "Home" within "Neighbourhood"),
 *   and the user is simply back in B: that is not a move.
 */
export class AreaMoveTracker {
  /** Areas the user is inside, and when they entered each, in the order entered. */
  private readonly inside = new Map<string, number>();
  /** The area the user last left with nowhere else to be, until they arrive somewhere. */
  private departure: { areaId: string; tst: number } | undefined;

  /**
   * Applies the events of one location fix, which share a `tst`, and returns the
   * moves they complete. They are taken together because one fix can exit an
   * area and enter another, and the order they were stored in says nothing
   * about which happened first. Exits are applied before enters, innermost
   * area first, so leaving nested areas at once is never read as a move
   * between them.
   */
  applyFix(events: GeofenceEvent[], includeShortReturns = false): AreaMove[] {
    const exits = events.filter((e) => e._type === 'area.exited').map((e) => e.areaId);
    const origin = this.preferred(exits);
    const originTime = origin === undefined ? -Infinity : this.enteredAt(origin);
    for (const id of exits) this.inside.delete(id);
    const remaining = this.preferred([...this.inside.keys()]);
    const moves: AreaMove[] = [];
    const tst = events[0]?.tst;
    if (tst === undefined) return moves;
    if (origin !== undefined) {
      if (remaining === undefined) this.departure = { areaId: origin, tst };
      else if (this.enteredAt(remaining) > originTime) {
        const arrival = this.enteredAt(remaining);
        moves.push({
          fromAreaId: origin,
          toAreaId: remaining,
          leftAt: arrival,
          arrivedAt: arrival,
        });
      }
    }
    for (const event of events)
      if (event._type === 'area.entered' && !this.inside.has(event.areaId))
        this.inside.set(event.areaId, event.tst);
    const destination = this.preferred([...this.inside.keys()]);
    if (this.departure && destination !== undefined) {
      const { areaId, tst: leftAt } = this.departure;
      this.departure = undefined;
      if (areaId !== destination || tst - leftAt > 300 || includeShortReturns)
        moves.push({ fromAreaId: areaId, toAreaId: destination, leftAt, arrivedAt: tst });
    }
    return moves;
  }

  // Most recently entered; simultaneous memberships use the lowest stable ID.
  private preferred(ids: string[]) {
    return ids.sort(
      (a, b) => this.enteredAt(b) - this.enteredAt(a) || (a < b ? -1 : a > b ? 1 : 0),
    )[0];
  }
  get position(): AreaPosition {
    const areaId = this.preferred([...this.inside.keys()]);
    if (areaId !== undefined) return { kind: 'at', areaId, since: this.enteredAt(areaId) };
    if (this.departure) {
      return { kind: 'travelling', fromAreaId: this.departure.areaId, since: this.departure.tst };
    }
    return { kind: 'unknown' };
  }

  /**
   * An exit for an area never seen entered (history read from part-way through
   * a stay) counts as entered before everything else.
   */
  private enteredAt(areaId: string): number {
    return this.inside.get(areaId) ?? Number.NEGATIVE_INFINITY;
  }
}

export async function confirmedMoves(
  candidates: AreaMove[],
  userId: string,
  areas: Area[],
  history?: Pick<LocationHistoryRepository, 'listLocations'>,
) {
  const confirmed: AreaMove[] = [];
  for (const move of candidates) {
    if (move.fromAreaId !== move.toAreaId || move.arrivedAt - move.leftAt > 300) {
      confirmed.push(move);
      continue;
    }
    const area = areas.find((a) => a.id === move.fromAreaId);
    if (!history || !area) continue;
    for await (const fix of history.listLocations(userId, {
      from: move.leftAt,
      to: move.arrivedAt,
    })) {
      if (
        (fix.acc ?? 0) <= DEFAULT_VISIT_DETECTION_OPTIONS.maxAccuracyMeters &&
        distanceMeters(area, fix.lat, fix.lon) > area.radius + 100
      ) {
        confirmed.push(move);
        break;
      }
    }
  }
  return confirmed;
}

/**
 * The events in time order, one group per location fix. Events of one fix
 * share its `tst`; the repository returns them newest first, so this sorts
 * rather than trusting the order.
 */
export function groupEventsByFix(events: GeofenceEvent[]): GeofenceEvent[][] {
  const sorted = [...events].sort((a, b) => a.tst - b.tst);
  const fixes: GeofenceEvent[][] = [];
  for (const event of sorted) {
    const current = fixes.at(-1);
    if (current?.[0]?.tst === event.tst) current.push(event);
    else fixes.push([event]);
  }
  return fixes;
}
