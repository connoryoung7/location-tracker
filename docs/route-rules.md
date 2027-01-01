# Route Rules

A **route rule** sends a notification when a user goes through some of their
saved areas in order: "Home → Work", or "Home → Gym → Work". It fires on arriving
at the last area, as the location that confirms the arrival comes in.

Notifications are pushed to a phone with [ntfy](https://ntfy.sh) when it is set
up (see [Getting notifications on your phone](#getting-notifications-on-your-phone)),
and otherwise only written to the server log.

## Setting one up

The **Route rules** panel in the map UI lists the selected user's rules, each with
its path, its limits and when it last fired. From there:

- **Notify me**, on any row of [Moves between areas](area-moves.md) except a
  round trip, sets up a two-step rule for that move.
- **New rule** builds a longer path: pick the areas in order (**Add a step** shows
  one more, up to 10), how many stops are allowed between steps, and an optional
  time limit.
- **Turn off** keeps a rule but stops it firing. **Edit** changes its name and
  limits; to change the path, delete the rule and set it up again.

A rule can't be added twice for the same path and limits. A rule through an area
that has since been deleted stays listed, marked as unable to fire.

## Getting notifications on your phone

Route rules push through [ntfy](https://ntfy.sh): the server posts each firing to
a topic, and the ntfy app on your phone, subscribed to that topic, shows it.

1. Install the ntfy app ([Android](https://play.google.com/store/apps/details?id=io.heckel.ntfy),
   [iOS](https://apps.apple.com/app/ntfy/id1625396347)) and subscribe to a topic.
2. Set the same topic on the server and restart it:

| Variable     | Default           | Meaning                                                    |
| ------------ | ----------------- | ---------------------------------------------------------- |
| `NTFY_TOPIC` | blank (off)       | The topic to publish to: 1 to 64 letters, digits, `_`, `-` |
| `NTFY_URL`   | `https://ntfy.sh` | The ntfy server, for a self-hosted one                     |
| `NTFY_TOKEN` | blank             | An access token, sent as `Authorization: Bearer …`         |

The startup log says whether route rules push to ntfy. A firing arrives as, for
example, "📍 AB went Pickleball → Home", with the rule's name, the stops and the
arrival time (in UTC) below.

**Keep the topic private.** On the public ntfy.sh server a topic is open to anyone
who knows its name, and these messages say where a person is. Use a long random
topic name, a self-hosted server, or an
[access-controlled topic](https://docs.ntfy.sh/config/#access-control) with
`NTFY_TOKEN`. The server never logs the topic or the token.

Only route rules push. Entering or leaving an area is still only logged.

**A failed push is dropped, not retried.** Each send gives up after 5 seconds, so
a slow ntfy server can't hold up location tracking, and a rejected or failed
send is logged once. The firing was already recorded, so it is not sent again
later, and the other rules the same location completed still send.

## When a rule fires

Each rule is a small state machine: it waits at one step for the next.

```text
         reach B              reach C
 (at A) ─────────► [at B] ─────────► fire
            │                 │
            │ another area    │ another area: one more stop
            ▼                 ▼
         stops ≤ maxStops? keep waiting : start over
```

- **Stops.** Between one step and the next the user may stop at up to `maxStops`
  other areas. With Pickleball → Home and 2 stops allowed, Pickleball → Cafe →
  Grocery → Home fires; Pickleball → Cafe → Grocery → Gas → Home doesn't. The limit
  applies to each gap on its own. With 0, the default, the moves must come back
  to back.
- **What a stop is.** Arriving at any other stay: one move in the
  [move graph](area-moves.md#what-counts-as-a-move). Time outside every area is
  not a stop, and neither is a [round trip](area-moves.md#round-trips), leaving a
  place and coming back to it. A round trip never completes a rule either.
- **Nested areas.** A stay in several areas at once, such as Home inside the
  Neighbourhood, is one visit, and a step is at it when it is any of them. A rule
  from the Neighbourhood to Work fires on leaving Home for Work, though the move is
  named Home → Work, and so does a rule from Home.
- **Time limit.** Optional, from leaving the first step to arriving at the last.
  It keeps Pickleball on Monday and Home on Friday from counting as one trip.
- **Starting over.** If the user goes back to the first step on the way, the
  route counts from that later visit: Pickleball → Cafe → Pickleball → Home is
  one trip, from the second Pickleball.
- **Once per arrival.** Each firing is recorded against the rule and the arrival
  that completed it, so the same location handled twice (a redelivered message,
  two ingestion processes) notifies once. Two separate trips notify twice.
- **Never from history.** Recompute events rebuilds stored events without
  publishing them, so it never sends a notification.

Overlapping rules fire independently: Gym → Work and Home → Gym → Work both fire
when the user goes Home → Gym → Work.

## How it fits together

```text
location fix ──► handleLocation (inside the user's lock)
                    │
                    ├─► geofence.evaluate ──► publish area.entered / area.exited
                    │                          (stored by DbEventPublisher)
                    ▼
                 handleAreaMoves                       src/application/handle-area-moves.ts
                    │ replay the user's newest 500 events before this fix
                    │ through AreaMoveTracker, then apply this fix
                    ├─► publish area.moved for each new move
                    ▼
                 findCompletedRouteRules               src/application/match-route-rules.ts
                    │ for each enabled rule whose areas all still exist
                    ▼
                 recordFiring (rule, arrival) ──new──► NotificationSender
                                                          (ntfy, or the log)
```

Nothing about a rule's progress is stored. Where the user was is rebuilt from
their stored events on every fix that enters or exits an area, with the same
`AreaMoveTracker` the move graph uses, so:

- the panel's graph and the rules always agree on what a move is;
- a restart, a second ingestion process or a recompute needs no repair;
- a fix with no area events costs nothing.

`area.moved` events go out on the same publisher as enters and exits, so Redis
subscribers on `geofence:events` see them. They are not stored, since they are
worked out from the stored events, and the per-event notifications skip them.

### Known limitations

- **History reach.** The newest 500 events before a fix are replayed: years of a
  few a day, and far more than the longest rule needs (10 steps, 10 stops each).
  A user who has sat inside an outer area for longer than that is seen from part
  way through their stay.
- **Times are UTC** in notifications: the server doesn't know the reader's zone.
- **Editing the path** is only possible through the API (`PATCH` with `steps`).

## Storage

| Table                | Holds                                                       |
| -------------------- | ----------------------------------------------------------- |
| `route_rules`        | One row per rule; `steps` is a JSON array of area IDs       |
| `route_rule_firings` | One row per rule and arrival that fired it; the key dedupes |

Both live in the same store as the areas: SQLite through the Drizzle migrations
in `drizzle/`, or Postgres through `PostgresLocationRepository.migrate()`.

## Routes

| Route                              | Purpose                                                               |
| ---------------------------------- | --------------------------------------------------------------------- |
| `GET /fragments/rules?userId=&tz=` | HTMX fragment: the user's rules and the new-rule form                 |
| `POST /rules`                      | Create a rule: `userId`, `name`, `steps`, `maxStops`, `withinMinutes` |
| `PATCH /rules/:userId/:ruleId`     | Change `name`, `steps`, `maxStops`, `withinMinutes` or `isEnabled`    |
| `DELETE /rules/:userId/:ruleId`    | Delete a rule and its firings                                         |

`steps` is 2 to 10 of the user's own area IDs, never the same area twice in a
row; a form sends one `steps` field per step, and blank ones are dropped.
`maxStops` is 0 to 10. `withinMinutes` is 1 to 10,080 (a week); sent blank, it
removes the limit. Like the category routes, `Accept: application/json` gets JSON
and the conventional status codes; the page gets the panel back, with the reason
for a rejected change above it and a rejected new rule filled back in.
