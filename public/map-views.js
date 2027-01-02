/**
 * The map's two views and the time frame they share.
 *
 * - Trips: the user's moves between their areas, with the area events and
 *   visited places. Its panel and layers belong to area-moves.js and app.js;
 *   this module only shows and hides them.
 * - Points: every stored location fix in the time frame, as dots shaded from
 *   older to newer over a faint line joining them. This module owns its source,
 *   layers and fragment.
 *
 * The view and time frame live in the URL, so a reload or a shared link shows
 * the same thing. The server renders the controls from it; this module keeps it
 * up to date as they change.
 */

const SOURCE_ID = 'location-points';
export const POINTS_LINE_LAYER_ID = 'points-path';
export const POINTS_DOT_LAYER_ID = 'points-dots';
const EMPTY_COLLECTION = { type: 'FeatureCollection', features: [] };
/** Used if the stylesheet has no `--points-old` / `--points-new`. */
const FALLBACK_COLORS = { old: '#c4b5fd', new: '#5b21b6' };
/** How often the points reload while the time frame reaches today; like the other panels. */
const POLL_MS = 30_000;
/** The time frame the server falls back to, left out of the URL. */
const DEFAULT_RANGE = '7d';
/** How many days "Custom" starts with, today included, when its dates are blank. */
const CUSTOM_DEFAULT_DAYS = 7;

/** `YYYY-MM-DD` for a date in the browser's own calendar. */
export function localDateKey(date) {
  return [
    date.getFullYear(),
    String(date.getMonth() + 1).padStart(2, '0'),
    String(date.getDate()).padStart(2, '0'),
  ].join('-');
}

/** The view and time frame the controls show now. */
export function readMapScope(root) {
  const checked = [...root.querySelectorAll('#map-view input[name="view"]')].find(
    (input) => input.checked,
  );
  return {
    view: checked?.value === 'points' ? 'points' : 'trips',
    range: root.getElementById('map-range').value,
    from: root.getElementById('map-from').value,
    to: root.getElementById('map-to').value,
  };
}

/**
 * Writes the view and time frame into the URL, leaving the defaults out and
 * every other parameter (such as `?user=`) as it is. `replaceState`, so
 * changing them doesn't fill the back button.
 */
export function writeMapScopeToUrl(window, scope) {
  const url = new URL(window.location.href);
  const set = (name, value) =>
    value ? url.searchParams.set(name, value) : url.searchParams.delete(name);
  set('view', scope.view === 'points' ? 'points' : '');
  set('range', scope.range === DEFAULT_RANGE ? '' : scope.range);
  set('from', scope.range === 'custom' ? scope.from : '');
  set('to', scope.range === 'custom' ? scope.to : '');
  if (url.href !== window.location.href) {
    window.history.replaceState(window.history.state, '', url.href);
  }
}

/** Whether the time frame reaches today, so new points can still arrive in it. */
export function reachesToday(scope, todayKey) {
  if (scope.range === 'yesterday') return false;
  if (scope.range === 'custom') return scope.to >= todayKey;
  return true;
}

function pointColors(root) {
  const style = root.defaultView?.getComputedStyle(root.documentElement);
  const read = (name) => style?.getPropertyValue(name).trim();
  return {
    old: read('--points-old') || FALLBACK_COLORS.old,
    new: read('--points-new') || FALLBACK_COLORS.new,
  };
}

function dotColorExpression(colors) {
  return ['interpolate', ['linear'], ['get', 'age'], 0, colors.old, 1, colors.new];
}

/**
 * @param map The MapLibre map.
 * @param options.tripLayerIds The layers that belong to the Trips view, hidden in the Points view.
 * @param options.isCurrentUser Whether a user ID is the one selected now.
 * @param options.getUserId The user selected now.
 * @param options.colorScheme The `prefers-color-scheme: dark` media query, to follow.
 * @param options.refreshPoints Reloads the points fragment; htmx by default.
 * @param options.now The current time, so tests can fix it.
 */
export function attachMapViews(
  map,
  {
    tripLayerIds,
    isCurrentUser,
    getUserId,
    colorScheme,
    root = document,
    refreshPoints = () => root.defaultView?.htmx?.trigger('#points', 'refresh'),
    now = () => new Date(),
    setInterval = (callback, ms) => root.defaultView.setInterval(callback, ms),
  },
) {
  const window = root.defaultView;
  const scopeForm = root.getElementById('map-scope');
  const viewSwitch = root.getElementById('map-view');
  const rangeSelect = root.getElementById('map-range');
  const customRange = root.getElementById('map-custom-range');
  const pointsList = root.getElementById('points');
  let isLoaded = false;
  /** Latest points view from the server, held until the style finishes loading. */
  let pendingView = null;
  /** What the drawn points were last asked for: the user and time frame. */
  let requestedKey = null;

  const scopeKey = () => {
    const { range, from, to } = readMapScope(root);
    return JSON.stringify([getUserId(), range, from, to]);
  };

  map.on('load', () => {
    map.addSource(SOURCE_ID, { type: 'geojson', data: EMPTY_COLLECTION });
    const colors = pointColors(root);
    map.addLayer({
      id: POINTS_LINE_LAYER_ID,
      type: 'line',
      source: SOURCE_ID,
      filter: ['==', ['geometry-type'], 'LineString'],
      layout: { 'line-join': 'round', 'line-cap': 'round' },
      paint: { 'line-color': colors.new, 'line-width': 1.5, 'line-opacity': 0.35 },
    });
    map.addLayer({
      id: POINTS_DOT_LAYER_ID,
      type: 'circle',
      source: SOURCE_ID,
      filter: ['==', ['geometry-type'], 'Point'],
      paint: {
        'circle-radius': 4,
        'circle-color': dotColorExpression(colors),
        'circle-stroke-color': '#ffffff',
        'circle-stroke-width': 1,
      },
    });
    isLoaded = true;
    show(pendingView);
    applyView(readMapScope(root).view);
  });

  colorScheme?.addEventListener('change', () => {
    const colors = pointColors(root);
    if (map.getLayer(POINTS_DOT_LAYER_ID)) {
      map.setPaintProperty(POINTS_DOT_LAYER_ID, 'circle-color', dotColorExpression(colors));
    }
    if (map.getLayer(POINTS_LINE_LAYER_ID)) {
      map.setPaintProperty(POINTS_LINE_LAYER_ID, 'line-color', colors.new);
    }
  });

  function show(view) {
    if (!isLoaded) return;
    // Each dot carries its user, so one still drawn just after a switch can be told apart.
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
  }

  function loadPoints() {
    if (!getUserId()) return;
    requestedKey = scopeKey();
    refreshPoints();
  }

  /** Loads the points if what they were last asked for is no longer what's chosen. */
  function loadPointsIfStale() {
    if (requestedKey !== scopeKey()) loadPoints();
  }

  /** Shows one view's panel and layers and hides the other's. */
  function applyView(view) {
    const isPoints = view === 'points';
    root.getElementById('moves-panel').hidden = isPoints;
    root.getElementById('points-panel').hidden = !isPoints;
    if (isLoaded) {
      const setVisible = (layerId, isVisible) => {
        if (map.getLayer(layerId)) {
          map.setLayoutProperty(layerId, 'visibility', isVisible ? 'visible' : 'none');
        }
      };
      for (const layerId of tripLayerIds) setVisible(layerId, !isPoints);
      for (const layerId of [POINTS_LINE_LAYER_ID, POINTS_DOT_LAYER_ID]) {
        setVisible(layerId, isPoints);
      }
    }
    if (isPoints) loadPointsIfStale();
  }

  /** Shows the custom dates only for a custom range, starting them at the last 7 days. */
  function syncCustomRange() {
    const isCustom = rangeSelect.value === 'custom';
    customRange.hidden = !isCustom;
    if (!isCustom) return;
    const from = root.getElementById('map-from');
    const to = root.getElementById('map-to');
    const today = now();
    if (!to.value) to.value = localDateKey(today);
    if (!from.value) {
      const first = new Date(today);
      first.setDate(first.getDate() - (CUSTOM_DEFAULT_DAYS - 1));
      from.value = localDateKey(first);
    }
  }

  viewSwitch.addEventListener('change', () => {
    const scope = readMapScope(root);
    writeMapScopeToUrl(window, scope);
    applyView(scope.view);
  });

  // On the select itself, so the dates are filled in before htmx, listening on
  // the form, sends the moves request this same change triggers.
  rangeSelect.addEventListener('change', syncCustomRange);

  scopeForm.addEventListener('change', () => {
    const scope = readMapScope(root);
    writeMapScopeToUrl(window, scope);
    // A notice about an unusable time frame in the URL is answered by choosing one.
    const notice = root.getElementById('map-scope-notice');
    if (notice) notice.textContent = '';
    if (scope.view === 'points') loadPointsIfStale();
  });

  pointsList.addEventListener('click', (event) => {
    const button = event.target.closest('.points-frame');
    if (!button) return;
    map.fitBounds(JSON.parse(button.dataset.bounds), { padding: 60, maxZoom: 16 });
  });

  root.body.addEventListener('htmx:afterSwap', (event) => {
    if (event.target !== pointsList) return;
    // An error swap has no data block: keep showing the last good result.
    const dataElement = root.getElementById('points-data');
    if (!dataElement) return;
    pendingView = JSON.parse(dataElement.textContent);
    show(pendingView);
  });

  // A past time frame can't change, so only one that reaches today is polled.
  setInterval(() => {
    const scope = readMapScope(root);
    if (scope.view === 'points' && reachesToday(scope, localDateKey(now()))) loadPoints();
  }, POLL_MS);

  syncCustomRange();
  // The points fragment only loads on request. htmx sets it up on DOMContentLoaded,
  // after this module runs, so the first view (and its first request) waits for that.
  const loadInitialView = () => applyView(readMapScope(root).view);
  if (root.readyState === 'loading') {
    root.addEventListener('DOMContentLoaded', () => setTimeout(loadInitialView));
  } else {
    loadInitialView();
  }

  return {
    /** The view showing now. */
    view: () => readMapScope(root).view,

    /** A tooltip entry for one of the points, or null for one left over from the previous user. */
    describeDot(properties) {
      if (!isCurrentUser(properties.userId)) return null;
      const colors = pointColors(root);
      const accuracy =
        typeof properties.acc === 'number' ? ` (within ${Math.round(properties.acc)} m)` : '';
      // Short, as the tooltip cuts a long label off: the gap first, as the line
      // breaks there, and an inaccurate fix says why it sits off the line.
      const label =
        typeof properties.gapLabel === 'string'
          ? `After a ${properties.gapLabel} gap`
          : `${properties.isReliable === false ? 'Inaccurate' : 'Location'}${accuracy}`;
      return {
        key: `point:${properties.tst}:${properties.isoTime}`,
        color: properties.age >= 0.5 ? colors.new : colors.old,
        label,
        isoTime: properties.isoTime,
      };
    },

    /**
     * Drops the points, for when the selected user changes, and reloads them for
     * the new user if the Points view is showing.
     */
    userChanged() {
      pendingView = null;
      requestedKey = null;
      show(null);
      if (readMapScope(root).view === 'points') loadPoints();
    },
  };
}
