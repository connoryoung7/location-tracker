# Moves Between Areas

The **Moves between areas** panel in the map UI shows how a user gets from one of
their areas to another: a directed graph whose nodes are their areas and whose edges
are the moves between them, such as "Home → Work, 8 moves, usually 25 min".

It is also what [route rules](route-rules.md) are built on: notifications that
depend on where a user has already been ("they reached Work, having left Home"),
not only on the area they just entered. Each row's **Notify me** sets one up,
except on a round trip, which never completes a rule.

## What you see

- **Where the user is now**, at the top of the panel: _At Work since Sun, Dec 6,
  11:48 AM_, or _Between areas since leaving Home, …_ when they are in none.
- **One row per edge**, busiest first: how many moves, how long the move usually
  takes (the median, from leaving to arriving), and when it last happened. A row
  frames both areas on the map and opens the move's popup.
- **Trips**, each single move in the time frame, newest first: where from and to,
  when the user left and arrived, how long it took, and what the fixes on the way
  show (see [Trips and their routes](#trips-and-their-routes)): the distance when
  they cover the whole way, or why not, such as _Incomplete · distance unknown ·
  9 min unseen · a gap in the fixes_. A trip still under way comes first, going to
  _Under way_. Clicking a trip whose fixes were seen draws its route on the map and
  frames it; clicking any other frames its areas and opens its arrow's popup. The
  list keeps the latest 200 and says how many there are in all.
- **Arrows on the map**, from one area's centre to the other's. Busier moves draw
  thicker. Each arrow bows to the right of the way it goes, so Home → Work and
  Work → Home sit side by side like two lanes instead of on top of each other.
  A round trip, Home → Home, is a loop out of the area's centre and back, reaching
  three radii to the north-east and turning right like the other arrows. Clicking
  a line or its arrowhead says what the move is.

This is the map's **Trips** view. It counts only the moves that arrived in the
map's time frame (see [Map views](area-map-ui.md#map-views)), including one that
left before the time frame began. The position ignores the time frame: someone who
has been at Home for two weeks is still at Home when you look at last Tuesday.
The trips are worked out from every one of the user's area events, whatever the
time frame, so each stay is named after all its areas; the position comes from the
newest 500.

The panel polls with the events, every 30 seconds, and reloads after a recompute or
an area change, since it is built from the events and named after the areas.

## What counts as a move

Moves are worked out from the user's stored area events (`area.entered` and
`area.exited`), so only saved areas are nodes. Inferred
[visited places](visited-places.md) are not: they are worked out on request, not
live, so they could not drive notifications.

`AreaMoveTracker` (`src/application/track-area-moves.ts`) reads the events in time
order and records a move in one of two ways:

- **Via the outside.** The user exits their last area, which leaves them in none,
  and then enters one. If it is one of the areas they just left, the move is a
  [round trip](#round-trips).
- **Handed over.** The user exits A while still inside B, and they entered B after
  A. Exits wait out the [geofence cushion](geofencing.md) (60 s by default), so
  walking between two areas close together usually enters B before A's exit is
  confirmed. If B was entered _before_ A instead, A sat inside B (a "Home" inside a
  "Neighbourhood"): the user is simply back in B, and that is not a move. Going from
  a court back out to the club around it is no trip.

The events of one location fix share a timestamp, and are applied together: exits
before enters, innermost area first, and every area the fix enters arrives at
once. So a fix that leaves two nested areas at once is one departure, never a move
from one to the other.

A move's `leftAt` is when leaving was _confirmed_, so it runs up to the cushion late.
For a handed-over move it is capped at the arrival time.

### Stays and what they are called

A move goes from one **stay** to the next: every area the user was in from
arriving until leaving, such as both Home and the Neighbourhood around it. A stay
is named after its **smallest area**, then its lowest area ID, so:

- Leaving Home for Work is Home → Work, however many areas around Home the user
  left on the way, and whether they left them in one fix or over ten minutes.
- Walking from Work into the Neighbourhood and on into Home is Work → Home.
- Areas of the same size always resolve the same way, by ID, whatever order the
  events were stored in. Areas with no known size, such as deleted ones, name a
  stay only when nothing else can.

The graph names every move as the whole history shows it. A stay the user is still
in gains each area they enter, so a live `area.moved` event, published on
arriving, is named as the stay stood then: Work → Neighbourhood, where the Trips
view later says Work → Home. Where the user is now is the smallest area they are
inside at the moment, since they entered it.

### Round trips

Leaving an area and coming back to it, such as a walk around the block, is a round
trip: Home → Home, a loop on the map. Coming back into only the Neighbourhood
around Home is a return to the same stay, so it is still Home → Home. GPS drifting
over the edge while the phone sits still looks the same to the geofence, so
`confirmRoundTrips` (`src/application/confirm-round-trips.ts`) keeps a round trip
only when one of these holds:

- it lasted **longer than 5 minutes**, from leaving to coming back; or
- a reliable fix on the way, with accuracy of 200 m or better as for
  [visited places](visited-places.md), was **more than 100 m past the edge** of
  every area of the stay, even allowing for that accuracy: farther than
  `radius + 100 m + acc` from each centre.

Only round trips of 5 minutes or less read fixes, and only their own minutes of
them. Without fixes, only the time rule can keep one. A round trip that doesn't
count changes nothing else: the user never left the stay, so the moves around it
are named and chained as if it hadn't happened. Round trips never complete a
[route rule](route-rules.md), and never count as a stop on one.

### Known limitations

- **Live names.** An `area.moved` event is named as its stays stood when it was
  published, so it can name the Neighbourhood where the Trips view names Home (see
  above).
- **Drift that lasts.** Until the boundary margin in #79, a phone sitting just
  inside an edge whose fixes stay outside for more than 5 minutes makes a round
  trip. The exit times are confirmed ones, so a round trip can also read up to a
  cushion shorter than it was.
- **Deleted areas.** Moves to or from a stay whose areas all no longer exist are
  left out, since there is no circle to draw them from. They still break the
  chain, so Work → (deleted) → Home never becomes Work → Home.
- **Gaps.** A phone that goes quiet after leaving A and reappears in B days later
  still counts as one move from A to B, with a long travel time. Its trip says it
  is incomplete and has no distance.
- **Accuracy follows the events.** Change an area and the events made before it no
  longer match it; **Recompute events** rebuilds them, and the moves with them.

## Trips and their routes

Each move is also a **trip** (`readAreaTrips`; `Trip` in `src/domain/types.ts`):
the same move, with the route the user's fixes show between leaving and arriving.
Area trips are the only trips. The graph, the Trips list, route rules and departure
times all count the same ones, and the [Day timeline](day-timeline.md) calls its
stop-to-stop pieces legs.

- **Route.** The fixes from leaving to arriving, oldest first, in segments. Two
  fixes more than 5 minutes apart, or further apart than 100 m/s (360 km/h) could
  cover, are not joined. Fixes less accurate than 200 m are left out, as for
  visited places. `measurePath` traces it, for the Day timeline's legs too.
- **Status.** `complete` when the segments join up all the way. `incomplete` when
  a gap or a jump breaks them, when the history starts part-way through the stay
  it left, or when the user hasn't arrived anywhere yet. `estimated` when no fix
  was reported on the way, so the trip is known only from the area events.
- **Distance.** Along the segments, for a complete trip only. Otherwise it is
  `null`: never a straight line between the areas.
- **Time.** `elapsedSeconds` from leaving to arriving, split into the
  `observedSeconds` the segments cover and the `unknownSeconds` they don't. An
  edge's travel time is still the median over all its trips, as before, so a phone
  that reports sparsely keeps one, and an odd outage barely moves it.
- **Reasons.** Why the route is not one clean run: `gap`, `jump`, `low-accuracy`,
  `missing-origin`, `missing-destination` and `no-path`, each at most once.
- **Visits.** Each end names the area its stay is named after, and the
  `area.entered` event that began the user's visit there. Recomputing a user's
  events gives those events new IDs.
- **Version.** `algorithmVersion` goes up whenever these rules change what a trip
  says, so trips stored later (#78) can tell they are stale.

A trip still under way, when the user has left an area and not arrived anywhere
yet, comes last. It has no destination or arrival, and its elapsed time runs to the
latest fix.

Nothing stores trips: they are worked out when asked for. Every one of the user's
area events is read, a few a day, through the `(user_id, tst)` index, so each stay
is named after all its areas whatever the period. Fixes are read, through the
`(tid, tst)` index, only for the trips asked for, so **All time** reads the fixes of
every trip the user has made. Storing trips is #78, if that gets slow.

## How it fits together

```text
GET /fragments/moves?userId=&range=&from=&to=&tz=
        │
        ├─► listAreas(user)                          AreaRepository
        ├─► listAreaEvents(user, newest 500)         AreaEventRepository: where they are now
        ▼
readAreaTrips           AreaMoveTracker over every event;     src/application/read-area-trips.ts
        │               the trips that arrived in the time frame
        ├─► streamAreaEvents(user)                   VisitRepository
        ├─► confirmRoundTrips, then each trip's       LocationHistoryRepository
        │     fixes: listLocations(user, its minutes)
        ▼
buildAreaTripGraph      edges from those trips                src/application/build-area-move-graph.ts
        │
        ▼
buildAreaMoveView       names, times, curved lines, arrows,   src/application/build-area-move-view.ts
        │               each trip's route and what it shows
        ▼
list markup + moves-data JSON ──► public/area-moves.js ──► MapLibre sources `area-moves`, `area-trip-route`
```

Like the other panels, one response carries both the list and a
`<script type="application/json" id="moves-data">` block that
`public/area-moves.js` pushes into the map. An error carries no data block, so the
map keeps the last arrows; the "no user selected" prompt carries `null`, which
clears them.

The curves and bearings are computed on the server, in Web Mercator, so they look
right on the map and are covered by `bun test`. The arrowhead is a signed distance
field generated in `public/area-moves.js`, so the map can recolour it for the light
and dark basemaps (`--move-color` in `public/app.css`) without a sprite or a font
glyph from the basemap.

## Live, for route rules

`AreaMoveTracker` is incremental: `applyFix(events)` takes one fix's events and
returns the moves they complete. Ingestion uses it on every fix that enters or
exits an area, replaying the user's recent events first. It publishes each new move
as an `area.moved` event, a round trip only once `confirmRoundTrips` keeps it, and
checks the user's [route rules](route-rules.md). Because the graph and the rules go
through the same tracker, they always agree on what a move is.

## Route

| Route                                               | Purpose                                                        |
| --------------------------------------------------- | -------------------------------------------------------------- |
| `GET /fragments/moves?userId=&range=&from=&to=&tz=` | HTMX fragment: position, moves list, trips, map arrows         |
| `GET /trips?userId=&from=&to=`                      | JSON: the user's trips that set off in `[from, to)`, as `Trip` |

`range` is the map's time frame: `today`, `yesterday`, `7d`, `30d`, `90d`, `all`,
or `custom` with `from` and `to` dates (`YYYY-MM-DD`, both included). It defaults
to `7d`. The older `days` (`7`, `30`, `90` or `all`) still works when `range` is
missing, so saved links load. `tz` is the viewer's IANA time zone, sent by the
page's user form, and falls back to UTC.

`GET /trips` takes `from` and `to` as whole Unix epoch seconds, `from` before `to`,
and answers `{ "trips": [...] }`, each as described in
[Trips and their routes](#trips-and-their-routes). A trip that set off in the range
is there whole, however late it arrived, so one across midnight is never cut in two.
