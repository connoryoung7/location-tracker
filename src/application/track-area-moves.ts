import type { GeofenceEvent } from '@/domain/events.ts';
import type { Area, AreaMove, AreaPosition } from '@/domain/types.ts';

/** The areas a user was in from arriving somewhere until leaving again. */
type Stay = {
  /** Every area the user has been in during the stay. */
  areaIds: Set<string>;
};

/** A move as the tracker keeps it: its stays are named only when it is read. */
type TrackedMove = { from: Stay; to: Stay; leftAt: number; arrivedAt: number };

/**
 * Follows one user's area events, in time order, and says when they have moved
 * from one place to another and where they are now.
 *
 * Built to be fed the same events whether they are read back from history (to
 * draw the graph) or arrive live (for notifications), so both always agree on
 * what counts as a move.
 *
 * A move is recorded in one of two ways:
 *
 * - **Via the outside.** The user exits their last area, leaving them in none,
 *   and then enters one. If it is one of the areas they left, the move is a
 *   round trip back to the same stay; `confirmRoundTrips` decides whether it
 *   went far or long enough to count.
 * - **Handed over.** The user exits A while still inside B, and they entered B
 *   after A. Exits wait out the geofence cushion, so walking between two areas
 *   close together usually enters B before A's exit is confirmed. When B was
 *   entered before A instead, A sat inside B (a "Home" within "Neighbourhood"),
 *   and the user is simply back in B: that is not a move.
 *
 * Each move goes from one stay to the next: every area the user was in from
 * arriving until leaving, such as both Home and the Neighbourhood around it.
 * A stay is named after its smallest area, then its lowest area ID, so leaving
 * Home for Work is Home → Work however many areas around Home the user also
 * left. Areas the tracker has no size for, such as deleted ones, come last.
 * Moves are named as their stays stand when read: the stay the user is in
 * gains every area they enter, so an arrival in the Neighbourhood reads as one
 * in Home once they walk on into it.
 */
export class AreaMoveTracker {
  private readonly radii: ReadonlyMap<string, number>;
  /** Areas the user is inside, and when they entered each, in the order entered. */
  private readonly inside = new Map<string, number>();
  /** The stay the user is in, while they are inside any area. */
  private stay: Stay | undefined;
  /** The stay the user last left with nowhere else to be, until they arrive somewhere. */
  private departure: { stay: Stay; leftAt: number } | undefined;
  private readonly tracked: TrackedMove[] = [];

  /** @param areas The user's areas, whose sizes decide what each stay is named after. */
  constructor(areas: Pick<Area, 'id' | 'radius'>[] = []) {
    this.radii = new Map(areas.map((area) => [area.id, area.radius]));
  }

  /**
   * Applies the events of one location fix, which share a `tst`, and returns the
   * moves they complete. They are taken together because one fix can exit an
   * area and enter another, and the order they were stored in says nothing
   * about which happened first. Exits are applied before enters, innermost
   * area first, so leaving nested areas at once is never read as a move
   * between them; the areas the fix enters all arrive together.
   */
  applyFix(events: GeofenceEvent[]): AreaMove[] {
    const before = this.tracked.length;
    const exits = events
      .filter((event) => event._type === 'area.exited')
      .sort(
        (a, b) =>
          this.enteredAt(b.areaId) - this.enteredAt(a.areaId) || compareIds(a.areaId, b.areaId),
      );
    for (const exit of exits) this.exit(exit.areaId, exit.tst);

    const enters = events.filter((event) => event._type === 'area.entered');
    // A repeated enter keeps the original arrival time.
    const arriving = [...new Set(enters.map((event) => event.areaId))].filter(
      (areaId) => !this.inside.has(areaId),
    );
    if (arriving.length > 0) this.arrive(arriving, enters[0]!.tst);

    return this.tracked.slice(before).map((move) => this.name(move));
  }

  /** Every move so far, oldest first, named as their stays stand now. */
  get moves(): AreaMove[] {
    return this.tracked.map((move) => this.name(move));
  }

  get position(): AreaPosition {
    const [areaId] = this.ranked(this.inside.keys());
    if (areaId !== undefined) return { kind: 'at', areaId, since: this.inside.get(areaId)! };
    if (this.departure) {
      const [fromAreaId] = this.ranked(this.departure.stay.areaIds);
      return { kind: 'travelling', fromAreaId: fromAreaId!, since: this.departure.leftAt };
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

  private exit(areaId: string, tst: number): void {
    const enteredAt = this.enteredAt(areaId);
    this.inside.delete(areaId);
    // An exit while outside every area means the user had not left after all.
    const stay = this.stay ?? this.departure?.stay ?? { areaIds: new Set<string>() };
    stay.areaIds.add(areaId);

    if (this.inside.size === 0) {
      this.stay = undefined;
      this.departure = { stay, leftAt: tst };
      return;
    }
    this.stay = stay;

    const arrivedAt = Math.max(...this.inside.values());
    // Back in an area that surrounds the one just left.
    if (arrivedAt <= enteredAt) return;

    // Handed over: the areas still inside go on into the next stay, and the
    // ones just arrived in leave this one.
    const next: Stay = { areaIds: new Set(this.inside.keys()) };
    for (const [insideId, insideSince] of this.inside) {
      if (insideSince >= arrivedAt) stay.areaIds.delete(insideId);
    }
    this.tracked.push({ from: stay, to: next, leftAt: Math.min(tst, arrivedAt), arrivedAt });
    this.stay = next;
  }

  private arrive(areaIds: string[], tst: number): void {
    for (const areaId of areaIds) this.inside.set(areaId, tst);
    if (this.stay) {
      for (const areaId of areaIds) this.stay.areaIds.add(areaId);
      return;
    }

    const { departure } = this;
    this.departure = undefined;
    if (!departure) {
      this.stay = { areaIds: new Set(areaIds) };
      return;
    }
    // Back into an area just left: the same stay again, by way of a round trip.
    const isReturn = areaIds.some((areaId) => departure.stay.areaIds.has(areaId));
    const next = isReturn ? departure.stay : { areaIds: new Set<string>() };
    for (const areaId of areaIds) next.areaIds.add(areaId);
    this.tracked.push({ from: departure.stay, to: next, leftAt: departure.leftAt, arrivedAt: tst });
    this.stay = next;
  }

  private name(move: TrackedMove): AreaMove {
    const fromAreaIds = this.ranked(move.from.areaIds);
    const toAreaIds = this.ranked(move.to.areaIds);
    return {
      fromAreaId: fromAreaIds[0]!,
      toAreaId: toAreaIds[0]!,
      fromAreaIds,
      toAreaIds,
      leftAt: move.leftAt,
      arrivedAt: move.arrivedAt,
    };
  }

  /** Smallest first, then by ID; areas with no known size after all the others. */
  private ranked(areaIds: Iterable<string>): string[] {
    return [...areaIds].sort((a, b) => {
      const [radiusA, radiusB] = [this.radii.get(a), this.radii.get(b)];
      if (radiusA !== radiusB) {
        if (radiusA === undefined) return 1;
        if (radiusB === undefined) return -1;
        return radiusA - radiusB;
      }
      return compareIds(a, b);
    });
  }
}

/** By code unit, so the order never depends on the server's locale. */
function compareIds(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * The events in time order, one group per location fix. Events of one fix
 * share its `tst`; the repository returns them newest first, so this sorts
 * rather than trusting the order.
 */
export function groupEventsByFix<Event extends GeofenceEvent>(events: Event[]): Event[][] {
  const sorted = [...events].sort((a, b) => a.tst - b.tst);
  const fixes: Event[][] = [];
  for (const event of sorted) {
    const current = fixes.at(-1);
    if (current?.[0]?.tst === event.tst) current.push(event);
    else fixes.push([event]);
  }
  return fixes;
}
