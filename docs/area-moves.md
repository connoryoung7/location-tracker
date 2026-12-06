# Moves Between Areas

The **Moves between areas** panel in the map UI shows how a user gets from one of
their areas to another: a directed graph whose nodes are their areas and whose edges
are the moves between them, such as "Home → Work, 8 moves, usually 25 min".

It is the groundwork for notifications that depend on where a user has already been
("they reached Work, having left Home"), not only on the area they just entered.
Nothing notifies yet; see [Towards notifications](#towards-notifications).

## What you see

- **Where the user is now**, at the top of the panel: _At Work since Sun, Dec 6,
  11:48 AM_, or _Between areas since leaving Home, …_ when they are in none.
- **One row per edge**, busiest first: how many moves, how long the move usually
  takes (the median, from leaving to arriving), and when it last happened. A row
  frames both areas on the map and opens the move's popup.
- **Latest moves**, the last five, oldest first: the path that led to where the
  user is.
- **Arrows on the map**, from one area's centre to the other's. Busier moves draw
  thicker. Each arrow bows to the right of the way it goes, so Home → Work and
  Work → Home sit side by side like two lanes instead of on top of each other.
  Clicking a line or its arrowhead says what the move is.

Pick a period (7, 30 or 90 days, or all time) to count only the moves that arrived
in it. The position ignores the period: someone who has been at Home for two weeks
is still at Home when you look at the last 7 days.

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
  area they enter is B. Coming straight back into A is not a move.
- **Handed over.** The user exits A while still inside B, and they entered B after
  A. Exits wait out the [geofence cushion](geofencing.md) (60 s by default), so
  walking between two areas close together usually enters B before A's exit is
  confirmed. If B was entered _before_ A instead, A sat inside B (a "Home" inside a
  "Neighbourhood"): the user is simply back in B, and that is not a move.

The events of one location fix share a timestamp, and are applied together: exits
before enters, innermost area first. So a fix that leaves two nested areas at once
is one departure from the outer area, never a move from one to the other.

A move's `leftAt` is when leaving was _confirmed_, so it runs up to the cushion late.
For a handed-over move it is capped at the arrival time.

### Known limitations

- **Overlapping areas.** A move out of nested areas comes from the outer one: leave
  "Home" inside "Neighbourhood" for Work, and the edge is Neighbourhood → Work.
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
GET /fragments/moves?userId=&days=&tz=
        │
        ├─► listAreaEvents(user, newest 5,000)     AreaEventRepository
        ├─► listAreas(user)                         AreaRepository
        ▼
buildAreaMoveGraph      AreaMoveTracker over every event;     src/application/build-area-move-graph.ts
        │               edges counted from moves in the period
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

## Towards notifications

The pieces a notification rule needs are already separate from the UI:

- `AreaMoveTracker` is incremental: `applyFix(events)` takes one fix's events and
  returns the moves they complete, and `position` says where the user is. It is
  built to be fed live events from the ingestion path as well as history, so the
  graph and any future notification always agree on what a move is.
- `AreaMove` and `AreaPosition` live in `src/domain/types.ts`, ready to become an
  `area.moved` event or to be stored per user.

A rule such as "notify when they reach Work, having come from Home", or an ordered
route like Home → Gym → Work, can then be checked against the user's latest moves
each time a fix completes one.

## Route

| Route                                    | Purpose                                                       |
| ---------------------------------------- | ------------------------------------------------------------- |
| `GET /fragments/moves?userId=&days=&tz=` | HTMX fragment: position, moves list, latest moves, map arrows |

`days` is `7`, `30`, `90` or `all`, and defaults to `30`. `tz` is the viewer's IANA
time zone, sent by the page's user form, and falls back to UTC.
