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
  when the user left and arrived, and how long it took. Clicking one frames its
  areas and opens its arrow's popup. The list keeps the latest 200 and says how
  many there are in all.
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
For a time frame that ended in the past, the moves are worked out from the events
up to its end, and the position separately from the newest 500 events.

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
  still counts as one move from A to B, with a long travel time.
- **History.** The graph is built from the user's newest 5,000 events, which is
  years of a few a day. Past that, "All time" means those 5,000. The first move in
  the history can be missed if the user's exit from the previous area is older
  than that.
- **Accuracy follows the events.** Change an area and the events made before it no
  longer match it; **Recompute events** rebuilds them, and the moves with them.

## How it fits together

```text
GET /fragments/moves?userId=&range=&from=&to=&tz=
        │
        ├─► listAreaEvents(user, newest 5,000      AreaEventRepository
        │     before the time frame's end)
        ├─► listAreas(user)                         AreaRepository
        ▼
buildAreaMoveGraph      AreaMoveTracker over every event;     src/application/build-area-move-graph.ts
        │               edges and trips from moves in the time frame
        ├─► confirmRoundTrips: listLocations(user,   LocationHistoryRepository
        │     each short round trip's minutes)
        ▼
buildAreaMoveView       names, times, curved lines, arrows    src/application/build-area-move-view.ts
        │
        ▼
list markup + moves-data JSON ──► public/area-moves.js ──► MapLibre source `area-moves`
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

| Route                                               | Purpose                                                 |
| --------------------------------------------------- | ------------------------------------------------------- |
| `GET /fragments/moves?userId=&range=&from=&to=&tz=` | HTMX fragment: position, moves list, trips, map arrows  |

`range` is the map's time frame: `today`, `yesterday`, `7d`, `30d`, `90d`, `all`,
or `custom` with `from` and `to` dates (`YYYY-MM-DD`, both included). It defaults
to `7d`. The older `days` (`7`, `30`, `90` or `all`) still works when `range` is
missing, so saved links load. `tz` is the viewer's IANA time zone, sent by the
page's user form, and falls back to UTC.
