# Data Model: What Is Stored, What Is Derived, and Which Record Wins

The rules the visit, trip and replay work (M1–M3) builds on. Each section says what the code does today (`main` @
`c3826fb`, after the visit dashboard and late-fix replay in #97) and, where a choice was needed, the decision.
Decisions marked _proposed_ are defaults chosen to unblock later tickets; change them here, not in the ticket that
uses them.

## Stores

`POSTGRES_PASSWORD` picks the backend for everything at once: when it is set (even blank), locations, areas and rules
all live in Postgres; otherwise in one SQLite file at `DB_PATH` (`src/entrypoints/http.ts`, `openAreaStore` in
`src/entrypoints/app.ts`). Redis holds only derived state and the current geofence membership.

| Backend  | Driver         | Schema changes                                                                                                                                    |
| -------- | -------------- | ------------------------------------------------------------------------------------------------------------------------------------------------- |
| SQLite   | `bun:sqlite`   | Drizzle migrations in `drizzle/`, applied on startup and by `just db-migrate`. `geofence_replay_state` is created by `SqliteLocationRepository`.  |
| Postgres | `Bun.sql`      | `PostgresLocationRepository.migrate()` on startup: `CREATE … IF NOT EXISTS`, no migration files.                                                  |
| Redis    | `Bun.redis`    | None. Keys are rebuilt from the store (`SyncingAreaRepository.initialize()`).                                                                     |

The repository contract suites (`src/repository/*/*-repository.contract.ts`) hold both SQL backends to the same
behaviour; `just test-integration` runs them against both.

### Tables

| Table                   | Holds                                                                                                                                                       | Written by                                             | Read by                                                |
| ----------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------ |
| `locations`             | Every OwnTracks `location` as received: `tid`, `tst`, `lat`, `lon`, `acc`, `alt`, `batt`, `vel`, `conn`, `tag`, `topic`; one row per `(tid, tst, lat, lon)` | `handleLocation`                                       | Map, timeline, stops, Recompute events, visit coverage |
| `area_events`           | `area.entered` / `area.exited`, computed on the server; one row per `(user_id, area_id, type, tst)`                                                         | `DbEventPublisher`; Recompute events rewrites a user's | Events panel, moves, route rules, timeline, visits     |
| `areas`                 | Each user's saved circles (`lat`, `lon`, `radius`), with an optional category                                                                               | Map UI, `POST /areas`                                  | Geofence (via Redis), everything that names a place    |
| `area_categories`       | Per-user labels and colours; names unique per user, ignoring case                                                                                           | Map UI                                                 | Map UI                                                 |
| `route_rules`           | Ordered area steps to notify on, with an optional time limit                                                                                                | Map UI                                                 | `handleAreaMoves`                                      |
| `route_rule_firings`    | One row per completed route, so each fires once                                                                                                             | `handleAreaMoves`                                      | Map UI                                                 |
| `geofence_replay_state` | The membership (and newest fix) a replay ended with, handed to ingestion once                                                                               | Recompute events, late-fix replay                      | `handlePayload`, then cleared                          |
| `transitions`           | OwnTracks `transition` payloads: the device's own region enters and leaves                                                                                  | `handleTransition`                                     | Nothing                                                |
| `waypoints`             | OwnTracks `waypoint` payloads: regions defined on the device                                                                                                | `handleWaypoint`                                       | Nothing                                                |
| `addresses`             | Reverse-geocoding results                                                                                                                                   | `handleLocation`                                       | Nothing                                                |

Nothing stores visits, trips, legs or moves; they are worked out when asked for. Visits to areas and time at places
(`pairVisits` and `summarizeTimeAtPlaces`, behind the visit dashboard and `/analytics/summary`) pair `area_events`, and
`VisitRepository` reads them in `[from, to)`. Stops found from fixes alone (`detectVisits`), the day timeline's legs
between them (`buildDayTimeline`) and moves between areas (`AreaMoveTracker`) come from `locations` and `area_events`
the same way; `area.moved` events are published but never stored.

Area trips are the only trips (`readAreaTrips`, see [Moves between areas](area-moves.md#trips-and-their-routes)): each
is a move between areas with the route its fixes show, worked out from all of the user's `area_events` and the
`locations` on the way. The moves graph, the Trips list, route rules and departure times count the same ones. A trip's
ends point at the `area.entered` events that began its visits by ID, so they change when `area_events` are recomputed.

### Redis keys

| Key                                                             | Holds                                                          | If lost                                                                         |
| --------------------------------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| `geo:areas:{user}`, `area:meta:{user}`, `area:maxradius:{user}` | The geofence index: a projection of `areas`                    | Rebuilt from the store                                                          |
| `area:projection-dirty`, `area:projection-dirty-versions`       | Users whose projection needs repair                            | The next full rebuild repairs everyone                                          |
| `area:lock:{user}`                                              | Serializes a user's area writes                                | Nothing                                                                         |
| `geofence:inside:{user}`, `geofence:pending-exit:{user}`        | Current membership and exits waiting out the cushion           | **Not rebuilt.** The next fix inside an area enters it again, a duplicate entry |
| `geofence:last:{user}`                                          | The newest fix evaluated; an older one is late                 | Lateness goes unnoticed until the next replay                                   |
| `geofence:reconcile:{user}`                                     | A late fix was seen; every fix replays until state is restored | Nothing                                                                         |
| `geofence:events` (Pub/Sub channel)                             | Enter and exit events as they happen                           | Nothing; not a store                                                            |

## Decisions

### Server-computed `area_events` are authoritative

The server's `area_events` are the record of when someone entered or left an area. Device `transitions` stay as raw
observations: kept, never used to decide anything. They are worth a diagnostic later (a device crossing with no
matching server event, or the reverse, points at a too-small radius or a bad fix), but nothing depends on them.

Why: the server sees every area, applies one rule set (`geofence.lua.ts` live, `ReplayGeofence` on recompute) and can
recompute history after an area changes. A device only knows the regions configured on it.

### `tid` is one person (_proposed_)

Every table and key uses the OwnTracks tracker ID (`tid`) as the user ID, and this stays: **one `tid` is one person**.
A person with two phones gives them different `tid`s and is, for now, two users; their days are never summed.
`topic` (`owntracks/<user>/<device>`) is stored but unused, and is the natural key if a device-to-person mapping is
ever added.

Why: nothing today needs more, and a mapping table would touch every query. The cost is known: `tid` is two characters
the user chooses, so two people choosing the same one share a history. Revisit before M1 V4 (one person's day across
devices) or multi-user hosting.

### A fix is identified by `(tid, tst, lat, lon)`

Decided in #97: two fixes with the same tracker, time and position are the same fix. The unique `locations_identity`
index keeps the first, and a repeat is acknowledged without being stored or evaluated, so a redelivery is a no-op.
Area events have the same rule, `area_events_identity` on `(user_id, area_id, type, tst)`. Migration `0009` (and
`migrate()` on Postgres) deleted existing copies, keeping the oldest row.

Different positions reported for the same second are both kept. `bun scripts/measure-fixes.ts` counts same-second
and exact repeats separately, so real data can show whether that case matters.

### A late fix replays the user's history

A fix older than the newest one evaluated (`geofence:last:{user}`) is not evaluated on its own: the Lua script flags
the user and `handleLocation` calls `replayAreaHistory`, which replays every stored fix in `tst` order under the
user's lock and replaces their `area_events`. The next fix restores the replayed state. The stored events then come
out as if the fixes had arrived in order.

Replay publishes nothing: moves it finds are not sent to route rules or notifications. A move completed by a batch
uploaded late is in the history but never notified (`offline-sync` scenario).

### Retention is unlimited

Nothing deletes `locations`, `transitions`, `waypoints` or `addresses`, apart from the one-time removal of copies
when the identity indexes were added. Recompute events and late-fix replay replace a user's
`area_events`; deleting an area removes its row and leaves its past events. This is the baseline; a retention policy
is its own ticket (#94).

### Timestamps

`tst` is Unix epoch seconds from the device and is what every query orders by. `created_at` is the server's receive
time: text (`datetime('now')`, UTC) in SQLite, `TIMESTAMPTZ` in Postgres. Rows arrive out of `tst` order after a
phone has been offline; the auto-increment `id` keeps arrival order.

## Sampling and accuracy

Measured with `bun scripts/measure-fixes.ts --db=<file>` or `--postgres-url=<url>`, which prints aggregates only
(intervals moving and still, `acc` percentiles, repeats, late arrivals) and never coordinates, `tid`s or dates.

**Not measured yet on representative data.** The only local store available while writing this held 10 fixes from
the `test-data/` payloads, which say nothing about real cadence. Run the script against the deployed store and record
the output here before M3 picks geofence thresholds or #62 picks its ratio:

| Measure                                  | Value |
| ---------------------------------------- | ----- |
| Interval between fixes, moving (p50/p90) | —     |
| Interval between fixes, still (p50/p90)  | —     |
| `acc` (p50/p90/p99)                      | —     |
| Share of fixes with `acc` over 100 m     | —     |
| Same-second repeats / exact repeats      | —     |
| Fixes that arrived after a newer one     | —     |

Until then the scenario simulator (`just simulate`) assumes a fix every 60 s on the move, every 60–300 s when still,
and 10 m accuracy. Those are assumptions for tests, not measurements.

## Known gaps

Recorded in `src/test/scenarios/` (run `just simulate all`); the first runs as an expected failure until it is fixed:

- **Drift across an edge is an exit** (`boundary-drift`, #79): no margin around the circle.
- **Lost Redis membership** re-enters areas (see Redis keys above).
- **Late moves are not notified** (`offline-sync`): by design for now, see above. The map still lists them as
  trips, worked out from history.
