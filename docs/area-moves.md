# Moves Between Areas

The **Moves between areas** panel in the map UI shows how a user gets from one of
their areas to another: a directed graph whose nodes are their areas and whose edges
are the moves between them, such as "Home → Work, 8 moves, usually 25 min".

It is also what [route rules](route-rules.md) are built on: notifications that
depend on where a user has already been ("they reached Work, having left Home"),
not only on the area they just entered. Each row's **Notify me** sets one up.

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
  Clicking a line or its arrowhead says what the move is.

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
order and records a move from A to B in one of two ways:

- **Via the outside.** The user exits A, which leaves them in no area, and the next
  area they enter is B. A return to A counts after more than five minutes outside, or when a stored fix
  with accuracy at most 200 m (or unspecified) is more than 100 m beyond the radius.
  Long stationary drift can meet the time threshold. The map draws these returns as loops;
  they do not advance route rules.
- **Handed over.** The user exits A while still inside B, and they entered B after
  A. Exits wait out the [geofence cushion](geofencing.md) (60 s by default), so
  walking between two areas close together usually enters B before A's exit is
  confirmed. If B was entered _before_ A instead, A sat inside B (a "Home" inside a
  "Neighbourhood"): the user is simply back in B, and that is not a move.

The events of one location fix share a timestamp, and are applied together: exits
before enters. Among endpoints on the same fix, use the most recently entered area,
then the lexicographically smallest area ID for a tie. Exiting several areas together
creates a single departure. Leaving a court while still inside its older club creates no trip.

A move's `leftAt` is when leaving was _confirmed_, so it runs up to the cushion late.
For a handed-over move it is capped at the arrival time.

### Known limitations

- **Deleted areas.** Moves to or from an area that no longer exists are left out,
  since there is no circle to draw them from. They still break the chain, so
  Work → (deleted) → Home never becomes Work → Home.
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
exits an area, replaying the user's recent events first, publishes each new move
as an `area.moved` event and checks the user's [route rules](route-rules.md).
Because the graph and the rules go through the same tracker, they always agree on
what a move is.

## Route

| Route                                               | Purpose                                                 |
| --------------------------------------------------- | ------------------------------------------------------- |
| `GET /fragments/moves?userId=&range=&from=&to=&tz=` | HTMX fragment: position, moves list, trips, map arrows  |

`range` is the map's time frame: `today`, `yesterday`, `7d`, `30d`, `90d`, `all`,
or `custom` with `from` and `to` dates (`YYYY-MM-DD`, both included). It defaults
to `7d`. The older `days` (`7`, `30`, `90` or `all`) still works when `range` is
missing, so saved links load. `tz` is the viewer's IANA time zone, sent by the
page's user form, and falls back to UTC.
