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
 *   the next area they enter is B. Coming straight back into A is not a move.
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
  applyFix(events: GeofenceEvent[]): AreaMove[] {
    const exits = events
      .filter((event) => event._type === 'area.exited')
      .sort((a, b) => this.enteredAt(b.areaId) - this.enteredAt(a.areaId));
    const enters = events.filter((event) => event._type === 'area.entered');

    const moves: AreaMove[] = [];
    for (const exit of exits) {
      const move = this.exit(exit.areaId, exit.tst);
      if (move) moves.push(move);
    }
    for (const enter of enters) {
      const move = this.enter(enter.areaId, enter.tst);
      if (move) moves.push(move);
    }
    return moves;
  }

  get position(): AreaPosition {
    const latest = [...this.inside].at(-1);
    if (latest) {
      const [areaId, since] = latest;
      return { kind: 'at', areaId, since };
    }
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

  private exit(areaId: string, tst: number): AreaMove | undefined {
    const enteredAt = this.enteredAt(areaId);
    this.inside.delete(areaId);

    const latest = [...this.inside].at(-1);
    if (!latest) {
      this.departure = { areaId, tst };
      return undefined;
    }

    const [toAreaId, arrivedAt] = latest;
    if (arrivedAt <= enteredAt) {
      // Back in an area that surrounds the one just left.
      return undefined;
    }
    return { fromAreaId: areaId, toAreaId, leftAt: Math.min(tst, arrivedAt), arrivedAt };
  }

  private enter(areaId: string, tst: number): AreaMove | undefined {
    // A repeated enter keeps the original arrival time.
    if (this.inside.has(areaId)) return undefined;
    this.inside.set(areaId, tst);

    const { departure } = this;
    this.departure = undefined;
    if (!departure || departure.areaId === areaId) return undefined;
    return {
      fromAreaId: departure.areaId,
      toAreaId: areaId,
      leftAt: departure.tst,
      arrivedAt: tst,
    };
  }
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
