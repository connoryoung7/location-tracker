import { isRoundTrip } from '@/application/confirm-round-trips.ts';
import type { AreaMove, RouteRule } from '@/domain/types.ts';

/** A route rule the user's latest move has just completed. */
export type RouteRuleMatch = {
  rule: RouteRule;
  /** When the user left the rule's first step (Unix epoch seconds). */
  startedAt: number;
  /** When the user arrived at the rule's last step (Unix epoch seconds). */
  arrivedAt: number;
  /** Other areas the user stopped at on the way, across every step. */
  stopCount: number;
};

/** One stay the user had, in the order they got there. */
type Visit = {
  /** The area the stay is named after. */
  areaId: string;
  /** Every area of the stay: a step is at this visit if it is any of them. */
  areaIds: Set<string>;
  /** When they left it, if they have; from the move that took them away. */
  leftAt?: number;
};

/**
 * The stays the user went through, in order, as their moves describe them.
 * Moves normally chain (each leaves the stay the last one arrived at); when
 * one doesn't, such as after a gap in the history, the stay it leaves is
 * counted as one more visit rather than joined to the one before. A round
 * trip comes back to the same stay, so it adds no visit.
 */
function visitsOf(moves: AreaMove[]): Visit[] {
  const visits: Visit[] = [];
  for (const move of moves) {
    if (isRoundTrip(move)) continue;
    const last = visits.at(-1);
    const fromAreaIds = move.fromAreaIds ?? [move.fromAreaId];
    if (last && last.areaId === move.fromAreaId && last.leftAt === undefined) {
      last.leftAt = move.leftAt;
      for (const areaId of fromAreaIds) last.areaIds.add(areaId);
    } else {
      visits.push({ areaId: move.fromAreaId, areaIds: new Set(fromAreaIds), leftAt: move.leftAt });
    }
    visits.push({ areaId: move.toAreaId, areaIds: new Set(move.toAreaIds ?? [move.toAreaId]) });
  }
  return visits;
}

/**
 * Whether the last of `moves` completes `rule`, and if so how.
 *
 * Each rule is a small state machine over the user's visits: it waits at one
 * step for the next one, allowing up to `maxStops` other stays on the way. A
 * step is at a stay when it is any of the stay's areas, so a rule from the
 * Neighbourhood fires on leaving Home inside it. Round trips are not moves
 * between steps: a step can't follow itself, and coming back adds no stop.
 * Rather than keep that state, this works it out from the moves that led
 * here, so it needs nothing stored and agrees with the move graph.
 *
 * The match must end at the last move's arrival, which must be the rule's
 * last step. Of the ways to get there within the stop limit, it takes the one
 * that started latest: if the user went back to the first step on the way,
 * the route counts from that later visit, which is also the one most likely
 * to be inside `withinSeconds`.
 *
 * @param moves The user's moves, oldest first, ending with the one just made.
 */
export function matchRouteRule(rule: RouteRule, moves: AreaMove[]): RouteRuleMatch | undefined {
  const lastMove = moves.at(-1);
  const lastStep = rule.steps.at(-1);
  if (!lastMove || isRoundTrip(lastMove) || rule.steps.length < 2 || lastStep === undefined) {
    return undefined;
  }
  if (!(lastMove.toAreaIds ?? [lastMove.toAreaId]).includes(lastStep)) return undefined;

  const visits = visitsOf(moves);
  const end = visits.length - 1;

  // reachable[i]: the visit positions where step i can be, such that the rest of
  // the path can follow from it within the stop limit, ending at `end`. Worked
  // backwards from the last step, which can only be the latest visit.
  let reachable = [end];
  for (let step = rule.steps.length - 2; step >= 0; step -= 1) {
    const next = reachable;
    reachable = [];
    for (let position = end - 1; position >= 0; position -= 1) {
      if (!visits[position]!.areaIds.has(rule.steps[step]!)) continue;
      const canContinue = next.some(
        (nextPosition) => nextPosition > position && nextPosition - position - 1 <= rule.maxStops,
      );
      if (canContinue) reachable.push(position);
    }
    if (reachable.length === 0) return undefined;
  }

  // Latest start first; `reachable` was filled from the end backwards.
  const start = reachable[0]!;
  const startedAt = visits[start]!.leftAt;
  // Only when the history breaks right after the start, so when it was left is unknown.
  if (startedAt === undefined) return undefined;
  if (rule.withinSeconds !== null && lastMove.arrivedAt - startedAt > rule.withinSeconds) {
    return undefined;
  }

  return {
    rule,
    startedAt,
    arrivedAt: lastMove.arrivedAt,
    stopCount: end - start - (rule.steps.length - 1),
  };
}

/**
 * The enabled rules the last of `moves` completes. A rule with a step the user
 * no longer has as an area is skipped: it is shown as broken until edited.
 *
 * @param areaIds The user's current areas.
 */
export function findCompletedRouteRules(
  rules: RouteRule[],
  moves: AreaMove[],
  areaIds: ReadonlySet<string>,
): RouteRuleMatch[] {
  return rules.flatMap((rule) => {
    if (!rule.isEnabled || !rule.steps.every((step) => areaIds.has(step))) return [];
    return matchRouteRule(rule, moves) ?? [];
  });
}
