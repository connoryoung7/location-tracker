/**
 * Map layers and list behaviour for the Moves between areas panel: each move
 * the user makes from one area to another, drawn as a curved arrow from the
 * first area's centre to the second's, thicker the more often it is made.
 * Kept apart from app.js like the places panel: it owns its source, layers and
 * fragment handling, and only needs the map and a few hooks into the page.
 */

const SOURCE_ID = 'area-moves';
export const MOVES_LINE_LAYER_ID = 'moves-lines';
export const MOVES_ARROW_LAYER_ID = 'moves-arrows';
/** An invisible, wider copy of the lines, so a thin line is still easy to click. */
export const MOVES_HIT_LAYER_ID = 'moves-hit';
const ROUTE_SOURCE_ID = 'area-trip-route';
/** The route a picked trip's fixes show, over the arrows, in runs that join up. */
export const TRIP_ROUTE_LAYER_ID = 'trip-route';
export const ARROW_IMAGE_ID = 'move-arrow';
const EMPTY_COLLECTION = { type: 'FeatureCollection', features: [] };
/** Used if the stylesheet has no `--move-color`. */
const FALLBACK_COLOR = '#334155';

/**
 * Pixel size of the arrowhead image, and how far its signed distance field
 * reaches either side of the edge. MapLibre draws an SDF icon's edge where the
 * alpha is 0.75, which is what `arrowImage` puts on the triangle's outline.
 */
const ARROW_SIZE = 32;
const SDF_RADIUS = 8;

/**
 * An upward-pointing triangle as a signed distance field, for `addImage` with
 * `{ sdf: true }`: one image the map can recolour with `icon-color`, so the
 * arrows follow the colour scheme without being redrawn. Built here rather than
 * on a canvas so it needs no 2D context (and so it can be tested).
 */
export function arrowImage(size = ARROW_SIZE) {
  const pad = SDF_RADIUS / 2;
  const top = [size / 2, pad];
  const right = [size - pad, size - pad];
  const left = [pad, size - pad];
  // Clockwise on screen (y down), so each edge's inside is on its right.
  const edges = [
    [top, right],
    [right, left],
    [left, top],
  ];

  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const px = x + 0.5;
      const py = y + 0.5;
      // Signed distance to the triangle: positive inside. Taking the nearest
      // edge line is exact inside and close enough just outside.
      let distance = Number.POSITIVE_INFINITY;
      for (const [[ax, ay], [bx, by]] of edges) {
        const length = Math.hypot(bx - ax, by - ay);
        const inside = ((bx - ax) * (py - ay) - (by - ay) * (px - ax)) / length;
        distance = Math.min(distance, inside);
      }
      const alpha = Math.max(0, Math.min(1, 0.75 + distance / SDF_RADIUS));
      const offset = (y * size + x) * 4;
      data[offset] = 255;
      data[offset + 1] = 255;
      data[offset + 2] = 255;
      data[offset + 3] = Math.round(alpha * 255);
    }
  }
  return { width: size, height: size, data };
}

function moveColor(root) {
  const color = root.defaultView
    ?.getComputedStyle(root.documentElement)
    .getPropertyValue('--move-color')
    .trim();
  return color || FALLBACK_COLOR;
}

/**
 * @param map The MapLibre map.
 * @param options.Popup MapLibre's Popup class.
 * @param options.showPopup Opens a popup as the page's one open popup, so a user switch closes it.
 * @param options.isDrawing Whether a click is placing a new area instead.
 * @param options.isCurrentUser Whether a user ID is the one selected now.
 * @param options.beforeLayerId The layer the moves are drawn under, if it exists.
 * @param options.colorScheme The `prefers-color-scheme: dark` media query, to follow.
 */
export function attachAreaMoves(
  map,
  { Popup, showPopup, isDrawing, isCurrentUser, beforeLayerId, colorScheme, root = document },
) {
  /** Latest view from the server, held until the style finishes loading. */
  let pendingView = null;
  let isLoaded = false;
  /** Whose trip the drawn route is, so another user's view clears it. */
  let routeUserId = null;
  const list = root.getElementById('moves');

  function addArrowImage() {
    if (!map.hasImage(ARROW_IMAGE_ID)) map.addImage(ARROW_IMAGE_ID, arrowImage(), { sdf: true });
  }

  map.on('load', () => {
    addArrowImage();
    map.addSource(SOURCE_ID, { type: 'geojson', data: EMPTY_COLLECTION });
    const before = map.getLayer(beforeLayerId) ? beforeLayerId : undefined;
    const color = moveColor(root);
    const isLine = ['==', ['geometry-type'], 'LineString'];
    map.addLayer(
      {
        id: MOVES_LINE_LAYER_ID,
        type: 'line',
        source: SOURCE_ID,
        filter: isLine,
        layout: { 'line-cap': 'round' },
        paint: {
          'line-color': color,
          // Busier moves draw thicker; `weight` is a share of the busiest.
          'line-width': ['interpolate', ['linear'], ['get', 'weight'], 0, 1.5, 1, 6],
          'line-opacity': 0.8,
        },
      },
      before,
    );
    map.addLayer(
      {
        id: MOVES_HIT_LAYER_ID,
        type: 'line',
        source: SOURCE_ID,
        filter: isLine,
        paint: { 'line-color': color, 'line-width': 16, 'line-opacity': 0 },
      },
      before,
    );
    map.addLayer(
      {
        id: MOVES_ARROW_LAYER_ID,
        type: 'symbol',
        source: SOURCE_ID,
        filter: ['==', ['geometry-type'], 'Point'],
        layout: {
          'icon-image': ARROW_IMAGE_ID,
          'icon-rotate': ['get', 'bearing'],
          // Bearings are from north, so they turn with the map, not the screen.
          'icon-rotation-alignment': 'map',
          'icon-allow-overlap': true,
          'icon-ignore-placement': true,
          'icon-size': ['interpolate', ['linear'], ['get', 'weight'], 0, 0.5, 1, 0.85],
        },
        paint: { 'icon-color': color },
      },
      before,
    );
    map.addSource(ROUTE_SOURCE_ID, { type: 'geojson', data: EMPTY_COLLECTION });
    map.addLayer(
      {
        id: TRIP_ROUTE_LAYER_ID,
        type: 'line',
        source: ROUTE_SOURCE_ID,
        layout: { 'line-cap': 'round', 'line-join': 'round' },
        paint: { 'line-color': color, 'line-width': 4, 'line-opacity': 0.9 },
      },
      before,
    );
    isLoaded = true;
    show(pendingView);
  });

  // A basemap switch that has to rebuild the style drops images added at runtime.
  map.on('styleimagemissing', (event) => {
    if (event.id === ARROW_IMAGE_ID) addArrowImage();
  });

  colorScheme?.addEventListener('change', () => {
    const color = moveColor(root);
    for (const [layerId, property] of [
      [MOVES_LINE_LAYER_ID, 'line-color'],
      [MOVES_ARROW_LAYER_ID, 'icon-color'],
      [TRIP_ROUTE_LAYER_ID, 'line-color'],
    ]) {
      if (map.getLayer(layerId)) map.setPaintProperty(layerId, property, color);
    }
  });

  function show(view) {
    if (!isLoaded) return;
    // Each feature carries its user, so a click on one still drawn just after a
    // switch can be told apart.
    const data = view
      ? {
          ...view.featureCollection,
          features: view.featureCollection.features.map((feature) => ({
            ...feature,
            properties: { ...feature.properties, userId: view.userId },
          })),
        }
      : EMPTY_COLLECTION;
    // Optional: the source is briefly missing if a basemap switch has to rebuild the style.
    map.getSource(SOURCE_ID)?.setData(data);
    if (view?.userId !== routeUserId) showRoute(null);
  }

  /** Draws `trip`'s route, or clears it when there is none. */
  function showRoute(trip, userId = null) {
    routeUserId = trip ? userId : null;
    const features = (trip?.segments ?? []).map((coordinates) => ({
      type: 'Feature',
      geometry: { type: 'LineString', coordinates },
      properties: {},
    }));
    map.getSource(ROUTE_SOURCE_ID)?.setData({ type: 'FeatureCollection', features });
  }

  /** The popup for one edge: where from and to, how often, how long, and when last. */
  function openEdgePopup(row, lngLat) {
    // Area names are untrusted, so the popup is built with textContent.
    const container = root.createElement('div');
    container.className = 'pico popup';
    const title = root.createElement('p');
    title.className = 'popup-label';
    title.textContent = `${row.fromLabel} → ${row.toLabel}`;
    const detail = root.createElement('p');
    detail.className = 'popup-detail';
    detail.textContent = `${row.count} ${row.count === 1 ? 'move' : 'moves'} · ${row.travelLabel} · last ${row.lastArrivedLabel}`;
    container.append(title, detail);
    showPopup(new Popup().setLngLat(lngLat).setDOMContent(container));
  }

  function rowFor(edgeId) {
    return pendingView?.rows.find((row) => row.edgeId === edgeId);
  }

  for (const layerId of [MOVES_HIT_LAYER_ID, MOVES_ARROW_LAYER_ID]) {
    map.on('click', layerId, (event) => {
      if (isDrawing()) return;
      const feature = event.features?.[0];
      // setData applies asynchronously, so the previous user's arrows stay drawn,
      // and clickable, for a moment after a switch.
      if (!feature || !isCurrentUser(feature.properties.userId)) return;
      const row = rowFor(feature.properties.edgeId);
      if (row) openEdgePopup(row, event.lngLat);
    });
    map.on('mouseenter', layerId, () => {
      map.getCanvas().style.cursor = 'pointer';
    });
    map.on('mouseleave', layerId, () => {
      map.getCanvas().style.cursor = '';
    });
  }

  // A row, or one of its trips, frames both areas and opens the move's popup on its arrow.
  list.addEventListener('click', (event) => {
    const button = event.target.closest('.move-locate, .trip-locate');
    if (!button) return;

    // A trip whose fixes were seen: draw its route and frame that, not the arrow.
    const trip = pendingView?.trips?.[button.dataset.tripIndex];
    if (trip?.segments?.length && isLoaded) {
      showRoute(trip, pendingView.userId);
      map.fitBounds(boundsOf(trip.segments.flat()), { padding: 80, maxZoom: 16 });
      return;
    }
    showRoute(null);
    const row = rowFor(button.dataset.edgeId);
    if (!row) return;
    map.fitBounds(row.bounds, { padding: 80, maxZoom: 16 });
    const arrow = pendingView?.featureCollection.features.find(
      (feature) => feature.geometry.type === 'Point' && feature.properties.edgeId === row.edgeId,
    );
    if (arrow) openEdgePopup(row, arrow.geometry.coordinates);
  });

  root.body.addEventListener('htmx:afterSwap', (event) => {
    if (event.target !== list) return;
    // An error swap has no data block: keep showing the last good result.
    const dataElement = root.getElementById('moves-data');
    if (!dataElement) return;
    pendingView = JSON.parse(dataElement.textContent);
    show(pendingView);
  });

  return {
    /** Drops the arrows, for when the selected user changes; the panel reloads itself. */
    clear() {
      pendingView = null;
      show(null);
    },
  };
}

/** `[west, south, east, north]` around `[lon, lat]` positions. */
function boundsOf(positions) {
  const bounds = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [lon, lat] of positions) {
    bounds[0] = Math.min(bounds[0], lon);
    bounds[1] = Math.min(bounds[1], lat);
    bounds[2] = Math.max(bounds[2], lon);
    bounds[3] = Math.max(bounds[3], lat);
  }
  return bounds;
}
