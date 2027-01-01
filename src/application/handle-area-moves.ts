import type { AreaMovedEvent, GeofenceEvent } from '@/domain/events.ts';
import type {
  AreaEventRepository,
  AreaRepository,
  EventPublisher,
  LocationHistoryRepository,
  Logger,
  NotificationSender,
  RouteRuleRepository,
} from '@/domain/ports.ts';
import type { Area, AreaMove } from '@/domain/types.ts';
import { confirmRoundTrips } from '@/application/confirm-round-trips.ts';
import { findCompletedRouteRules, type RouteRuleMatch } from '@/application/match-route-rules.ts';
import { AreaMoveTracker, groupEventsByFix } from '@/application/track-area-moves.ts';

/**
 * How many of the user's stored events are replayed to know where they were
 * before this fix. Enough for the longest rule a user can set up (10 steps,
 * 10 stops between each, so about 100 moves of 2 events each) with room to
 * spare. Reading them only happens on a fix that enters or exits an area.
 */
export const MOVE_HISTORY_EVENT_LIMIT = 500;

export type HandleAreaMovesDeps = {
  areaEvents: AreaEventRepository;
  /** The user's fixes, to tell a short round trip from GPS drift. */
  locations: Pick<LocationHistoryRepository, 'listLocations'>;
  areaRepo: AreaRepository;
  routeRules: RouteRuleRepository;
  eventPublisher: EventPublisher;
  notificationSender: NotificationSender;
  logger: Logger;
  /** The current time (Unix epoch seconds); a parameter so tests can fix it. */
  now?: () => number;
};

/**
 * Works out the moves one live location fix completes, publishes each as an
 * `area.moved` event, and sends a notification for every route rule a move
 * completes. A round trip is published only once `confirmRoundTrips` counts
 * it, and never completes a rule.
 *
 * Nothing is kept between fixes: where the user was is rebuilt from their
 * stored events before this fix, with the same `AreaMoveTracker` the move
 * graph uses, so the two always agree on what a move is, and a restart or a
 * recompute needs no repair. Call it inside the user's lock, after the fix's
 * events are stored, so fixes are handled one at a time and in order.
 *
 * @param events The fix's enter and exit events, which share its `tst`.
 */
export async function handleAreaMoves(
  userId: string,
  events: GeofenceEvent[],
  deps: HandleAreaMovesDeps,
): Promise<AreaMove[]> {
  const tst = events[0]?.tst;
  if (tst === undefined) return [];

  const [history, areas] = await Promise.all([
    deps.areaEvents.listAreaEvents(userId, { limit: MOVE_HISTORY_EVENT_LIMIT, before: tst }),
    deps.areaRepo.listAreas(userId),
  ]);
  const tracker = new AreaMoveTracker(areas);
  for (const fix of groupEventsByFix(history)) tracker.applyFix(fix);
  const made = tracker.applyFix(events);
  const newMoves = await confirmRoundTrips(made, areas, (range) =>
    deps.locations.listLocations(userId, range),
  );
  if (newMoves.length === 0) return [];

  for (const move of newMoves) {
    const event: AreaMovedEvent = {
      _type: 'area.moved',
      userId,
      fromAreaId: move.fromAreaId,
      toAreaId: move.toAreaId,
      leftAt: move.leftAt,
      arrivedAt: move.arrivedAt,
    };
    await deps.eventPublisher.publish(event);
  }

  const rules = (await deps.routeRules.listRules(userId)).filter((rule) => rule.isEnabled);
  if (rules.length === 0) return newMoves;

  const areaIds = new Set(areas.map((area) => area.id));
  // Named as the stays stand now; round trips are in there, and rules skip them.
  const allMoves = tracker.moves;
  const pastCount = allMoves.length - made.length;
  for (const [index, move] of made.entries()) {
    if (!newMoves.includes(move)) continue;
    const moves = allMoves.slice(0, pastCount + index + 1);
    for (const match of findCompletedRouteRules(rules, moves, areaIds)) {
      // One rule's failure must not keep the others this fix completes from notifying.
      try {
        await notify(userId, match, areas, deps);
      } catch (err) {
        deps.logger.error(`Notifying route rule "${match.rule.name}" failed: ${err}`);
      }
    }
  }
  return newMoves;
}

async function notify(
  userId: string,
  match: RouteRuleMatch,
  areas: Area[],
  deps: HandleAreaMovesDeps,
): Promise<void> {
  const now = deps.now?.() ?? Math.floor(Date.now() / 1000);
  const isNew = await deps.routeRules.recordFiring({
    ruleId: match.rule.id,
    userId,
    arrivedAt: match.arrivedAt,
    firedAt: now,
  });
  // Already sent for this arrival: the same fix was handled twice.
  if (!isNew) return;

  const { subject, body } = describeRouteRuleMatch(userId, match, areas);
  deps.logger.info(`Route rule "${match.rule.name}" fired for ${userId}`);
  await deps.notificationSender.sendNotification(subject, body);
}

/**
 * The notification for a completed rule, naming the areas by their current
 * names. Times are in UTC: the server doesn't know the reader's time zone.
 */
export function describeRouteRuleMatch(
  userId: string,
  match: RouteRuleMatch,
  areas: Area[],
): { subject: string; body: string } {
  const names = new Map(areas.map((area) => [area.id, area.name]));
  const path = match.rule.steps.map((step) => names.get(step) ?? 'a deleted area').join(' → ');
  const arrivedAt = new Date(match.arrivedAt * 1000).toISOString();
  const stops =
    match.stopCount === 0
      ? 'with no stops'
      : `with ${match.stopCount} ${match.stopCount === 1 ? 'stop' : 'stops'} on the way`;
  return {
    subject: `${userId} went ${path}`,
    body: `Route rule "${match.rule.name}": ${userId} went ${path} ${stops}, arriving at ${arrivedAt}.`,
  };
}
