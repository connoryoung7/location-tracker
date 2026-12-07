import { resolveTimeZone } from '@/application/build-area-event-view.ts';
import { createMomentFormatter, formatTravelTime } from '@/application/build-area-move-view.ts';
import {
  MAX_ROUTE_RULE_STEPS,
  MAX_ROUTE_RULE_STOPS,
  type Area,
  type RouteRule,
  type RouteRuleFiring,
} from '@/domain/types.ts';

/** One rule as the Route rules panel lists it. */
export type RouteRuleRow = {
  ruleId: string;
  userId: string;
  name: string;
  /** `Home → Gym → Work`, with a deleted area as `a deleted area`. */
  pathLabel: string;
  /** True when a step is no longer one of the user's areas: the rule can't fire. */
  isBroken: boolean;
  /** `Back to back`, or `Up to 2 stops between steps`. */
  stopsLabel: string;
  /** `Within 2 h`, or null with no time limit. */
  withinLabel: string | null;
  /** `Last fired Tue, Nov 14, 5:13 PM`, or `Hasn't fired yet`. */
  lastFiredLabel: string;
  isEnabled: boolean;
  maxStops: number;
  /** The time limit in whole minutes, for the edit form; null with none. */
  withinMinutes: number | null;
};

/** An area the new-rule form offers as a step. */
export type RouteRuleAreaOption = { id: string; name: string };

export type RouteRuleView = {
  userId: string;
  timeZone: string;
  rows: RouteRuleRow[];
  /** The user's areas by name, for the step selects. */
  areaOptions: RouteRuleAreaOption[];
  maxSteps: number;
  maxStops: number;
};

export type RouteRuleViewOptions = {
  /** IANA zone such as `America/New_York`. Unknown or missing zones fall back to UTC. */
  timeZone?: string;
};

/** Turns a user's route rules and their latest firings into the Route rules panel. */
export function buildRouteRuleView(
  userId: string,
  rules: RouteRule[],
  firings: RouteRuleFiring[],
  areas: Area[],
  options: RouteRuleViewOptions = {},
): RouteRuleView {
  const timeZone = resolveTimeZone(options.timeZone);
  const formatMoment = createMomentFormatter(timeZone);
  const names = new Map(areas.map((area) => [area.id, area.name]));
  const lastFiredAt = new Map(firings.map((firing) => [firing.ruleId, firing.arrivedAt]));

  const rows = rules.map((rule): RouteRuleRow => {
    const firedAt = lastFiredAt.get(rule.id);
    return {
      ruleId: rule.id,
      userId: rule.userId,
      name: rule.name,
      pathLabel: rule.steps.map((step) => names.get(step) ?? 'a deleted area').join(' → '),
      isBroken: !rule.steps.every((step) => names.has(step)),
      stopsLabel:
        rule.maxStops === 0
          ? 'Back to back'
          : `Up to ${rule.maxStops} ${rule.maxStops === 1 ? 'stop' : 'stops'} between steps`,
      withinLabel:
        rule.withinSeconds === null ? null : `Within ${formatTravelTime(rule.withinSeconds)}`,
      lastFiredLabel:
        firedAt === undefined ? "Hasn't fired yet" : `Last fired ${formatMoment(firedAt)}`,
      isEnabled: rule.isEnabled,
      maxStops: rule.maxStops,
      withinMinutes: rule.withinSeconds === null ? null : Math.round(rule.withinSeconds / 60),
    };
  });

  return {
    userId,
    timeZone,
    rows,
    areaOptions: areas
      .map(({ id, name }) => ({ id, name }))
      .sort((a, b) => a.name.localeCompare(b.name, 'en', { sensitivity: 'base' })),
    maxSteps: MAX_ROUTE_RULE_STEPS,
    maxStops: MAX_ROUTE_RULE_STOPS,
  };
}
