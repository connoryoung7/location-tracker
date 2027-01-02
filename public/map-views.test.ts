import { describe, expect, mock, test } from 'bun:test';
import { Window } from 'happy-dom';

import {
  attachMapViews,
  localDateKey,
  POINTS_DOT_LAYER_ID,
  POINTS_LINE_LAYER_ID,
  reachesToday,
  writeMapScopeToUrl,
} from '@/../public/map-views.js';

type Handler = (event?: unknown) => void;

const TRIP_LAYERS = ['events-points', 'places-points', 'moves-lines'];

/** The controls and panels as the server renders them for `view` and `range`. */
function page({ view = 'trips', range = '7d', from = '', to = '' } = {}) {
  const option = (value: string) =>
    `<option value="${value}"${value === range ? ' selected' : ''}>${value}</option>`;
  return `
    <fieldset id="map-view">
      <input type="radio" name="view" value="trips" id="view-trips"${view === 'trips' ? ' checked' : ''} />
      <input type="radio" name="view" value="points" id="view-points"${view === 'points' ? ' checked' : ''} />
    </fieldset>
    <form id="map-scope">
      <select id="map-range" name="range">${['today', 'yesterday', '7d', 'all', 'custom'].map(option).join('')}</select>
      <div id="map-custom-range"${range === 'custom' ? '' : ' hidden'}>
        <input type="date" name="from" id="map-from" value="${from}" />
        <input type="date" name="to" id="map-to" value="${to}" />
      </div>
    </form>
    <p id="map-scope-notice">That time frame couldn't be used.</p>
    <section id="moves-panel"></section>
    <section id="points-panel"><div id="points"></div></section>`;
}

function fakeMap() {
  const handlers: Record<string, Handler[]> = {};
  const source = { setData: mock((_data: { features: unknown[] }) => {}) };
  const layers = new Set(TRIP_LAYERS);
  const visibility: Record<string, string> = {};
  return {
    source,
    visibility,
    on(event: string, handler: Handler) {
      (handlers[event] ??= []).push(handler);
    },
    fire(event: string) {
      for (const handler of handlers[event] ?? []) handler();
    },
    addSource: mock(() => {}),
    addLayer: mock((layer: { id: string }) => {
      layers.add(layer.id);
    }),
    getLayer: (id: string) => (layers.has(id) ? { id } : undefined),
    setLayoutProperty: mock((id: string, _property: string, value: string) => {
      visibility[id] = value;
    }),
    setPaintProperty: mock(() => {}),
    getSource: () => source,
    fitBounds: mock((_bounds: unknown, _options: unknown) => {}),
  };
}

/** 2026-11-22, midday local time. */
const NOW = new Date(2026, 10, 22, 12);

function setup(options: Parameters<typeof page>[0] = {}, { userId = 'AB' } = {}) {
  const window = new Window({ url: 'http://localhost/?user=AB' });
  const document = window.document;
  document.body.innerHTML = page(options);
  // happy-dom misreads a parsed `selected` option, so the value is set as a browser would read it.
  (document.getElementById('map-range') as unknown as { value: string }).value =
    options.range ?? '7d';
  const map = fakeMap();
  const refreshPoints = mock(() => {});
  let poll: () => void = () => {};
  const views = attachMapViews(map, {
    tripLayerIds: TRIP_LAYERS,
    isCurrentUser: (id: string) => id === userId,
    getUserId: () => userId,
    colorScheme: new EventTarget(),
    root: document,
    refreshPoints,
    now: () => NOW,
    setInterval: (callback: () => void) => {
      poll = callback;
    },
  });

  const element = <T>(id: string) => document.getElementById(id) as unknown as T;
  const choose = (view: 'trips' | 'points') => {
    element<{ checked: boolean }>(`view-${view}`).checked = true;
    document
      .getElementById('map-view')!
      .dispatchEvent(new window.Event('change', { bubbles: true }));
  };
  const pickRange = (range: string) => {
    const select = document.getElementById('map-range')!;
    (select as unknown as { value: string }).value = range;
    select.dispatchEvent(new window.Event('change', { bubbles: true }));
  };
  /** What htmx does when a points fragment arrives. */
  const swapPoints = (html: string) => {
    const list = document.getElementById('points')!;
    list.innerHTML = html;
    list.dispatchEvent(new window.CustomEvent('htmx:afterSwap', { bubbles: true }));
  };
  const isHidden = (id: string) => element<{ hidden: boolean }>(id).hidden;

  return {
    window,
    document,
    map,
    views,
    refreshPoints,
    poll: () => poll(),
    choose,
    pickRange,
    swapPoints,
    isHidden,
    element,
  };
}

const POINTS = {
  userId: 'AB',
  bounds: [-71.06, 42.36, -71.05, 42.37],
  featureCollection: {
    type: 'FeatureCollection',
    features: [
      {
        type: 'Feature',
        geometry: { type: 'Point', coordinates: [-71.06, 42.36] },
        properties: { tst: 1, isoTime: '2026-11-22T12:00:00.000Z', age: 1, acc: 12.4 },
      },
    ],
  },
};
const pointsFragment = (view: unknown) =>
  `<button class="points-frame" data-bounds='${JSON.stringify(POINTS.bounds)}'>Show all</button>
   <script type="application/json" id="points-data">${JSON.stringify(view)}</script>`;

describe('attachMapViews', () => {
  test('the Trips view shows the trip layers and moves panel, and loads no points', () => {
    const { map, refreshPoints, isHidden } = setup();
    map.fire('load');

    expect(isHidden('moves-panel')).toBe(false);
    expect(isHidden('points-panel')).toBe(true);
    for (const id of TRIP_LAYERS) expect(map.visibility[id]).toBe('visible');
    expect(map.visibility[POINTS_DOT_LAYER_ID]).toBe('none');
    expect(map.visibility[POINTS_LINE_LAYER_ID]).toBe('none');
    expect(refreshPoints).not.toHaveBeenCalled();
  });

  test('switching to Points hides the trip layers, loads the points once, and writes the URL', () => {
    const { window, map, refreshPoints, choose, isHidden } = setup();
    map.fire('load');

    choose('points');

    expect(isHidden('moves-panel')).toBe(true);
    expect(isHidden('points-panel')).toBe(false);
    for (const id of TRIP_LAYERS) expect(map.visibility[id]).toBe('none');
    expect(map.visibility[POINTS_DOT_LAYER_ID]).toBe('visible');
    expect(refreshPoints).toHaveBeenCalledTimes(1);
    expect(window.location.search).toBe('?user=AB&view=points');

    // Back and forth with the same time frame: nothing to reload.
    choose('trips');
    choose('points');
    expect(refreshPoints).toHaveBeenCalledTimes(1);
    expect(window.location.search).toBe('?user=AB&view=points');
  });

  test('a page opened on the Points view loads its points straight away', () => {
    const { refreshPoints, isHidden } = setup({ view: 'points' });

    expect(refreshPoints).toHaveBeenCalledTimes(1);
    expect(isHidden('moves-panel')).toBe(true);
  });

  test('a new time frame reloads the points in the Points view, and only marks them stale in Trips', () => {
    const { window, refreshPoints, choose, pickRange, element } = setup();

    pickRange('today');
    expect(refreshPoints).not.toHaveBeenCalled();
    expect(window.location.search).toBe('?user=AB&range=today');
    expect(element<{ textContent: string }>('map-scope-notice').textContent).toBe('');

    choose('points');
    expect(refreshPoints).toHaveBeenCalledTimes(1);
    pickRange('all');
    expect(refreshPoints).toHaveBeenCalledTimes(2);
  });

  test('Custom shows its dates, starting at the last 7 days, and puts them in the URL', () => {
    const { window, pickRange, isHidden, element } = setup();

    pickRange('custom');

    expect(isHidden('map-custom-range')).toBe(false);
    expect(element<{ value: string }>('map-from').value).toBe('2026-11-16');
    expect(element<{ value: string }>('map-to').value).toBe('2026-11-22');
    expect(window.location.search).toBe('?user=AB&range=custom&from=2026-11-16&to=2026-11-22');

    pickRange('7d');
    expect(isHidden('map-custom-range')).toBe(true);
    expect(window.location.search).toBe('?user=AB');
  });

  test('keeps dates already chosen for a custom range', () => {
    const { element } = setup({ range: 'custom', from: '2026-11-01', to: '2026-11-07' });

    expect(element<{ value: string }>('map-from').value).toBe('2026-11-01');
  });

  test('polls the points only in the Points view and only when the time frame reaches today', () => {
    const today = setup({ view: 'points', range: '7d' });
    today.refreshPoints.mockClear();
    today.poll();
    expect(today.refreshPoints).toHaveBeenCalledTimes(1);

    const past = setup({ view: 'points', range: 'custom', from: '2026-11-01', to: '2026-11-07' });
    past.refreshPoints.mockClear();
    past.poll();
    expect(past.refreshPoints).not.toHaveBeenCalled();

    const trips = setup({ view: 'trips' });
    trips.poll();
    expect(trips.refreshPoints).not.toHaveBeenCalled();
  });

  test('draws the swapped-in points tagged with their user, and frames them on request', () => {
    const { map, swapPoints, document } = setup({ view: 'points' });
    map.fire('load');

    swapPoints(pointsFragment(POINTS));

    const drawn = map.source.setData.mock.calls.at(-1)![0];
    expect(drawn.features).toEqual([
      {
        ...POINTS.featureCollection.features[0],
        properties: { ...POINTS.featureCollection.features[0]!.properties, userId: 'AB' },
      },
    ]);
    (document.querySelector('.points-frame') as unknown as { click(): void }).click();
    expect(map.fitBounds.mock.calls[0]![0]).toEqual(POINTS.bounds);
  });

  test('an error swap keeps the last points drawn', () => {
    const { map, swapPoints } = setup({ view: 'points' });
    map.fire('load');
    swapPoints(pointsFragment(POINTS));
    const calls = map.source.setData.mock.calls.length;

    swapPoints('<p class="notice">Could not load points. Please retry.</p>');

    expect(map.source.setData.mock.calls.length).toBe(calls);
  });

  test('a user switch drops the points and reloads them for the new user in the Points view', () => {
    const { map, views, swapPoints, refreshPoints } = setup({ view: 'points' });
    map.fire('load');
    swapPoints(pointsFragment(POINTS));
    refreshPoints.mockClear();

    views.userChanged();

    expect(map.source.setData.mock.calls.at(-1)![0].features).toEqual([]);
    expect(refreshPoints).toHaveBeenCalledTimes(1);
  });

  test("describes a point for the hover tooltip, but not a previous user's", () => {
    const { views } = setup();
    const properties = POINTS.featureCollection.features[0]!.properties;

    expect(views.describeDot({ ...properties, userId: 'AB' })).toEqual(
      expect.objectContaining({ label: 'Location (within 12 m)', isoTime: properties.isoTime }),
    );
    expect(views.describeDot({ ...properties, userId: 'CD' })).toBeNull();
  });

  test('says when a point comes after a gap, or is too inaccurate to be on the line', () => {
    const { views } = setup();
    const properties = { ...POINTS.featureCollection.features[0]!.properties, userId: 'AB' };

    expect(views.describeDot({ ...properties, gapLabel: '9 h 35 min' })!.label).toBe(
      'After a 9 h 35 min gap',
    );
    expect(views.describeDot({ ...properties, acc: 900, isReliable: false })!.label).toBe(
      'Inaccurate (within 900 m)',
    );
  });
});

test('reachesToday', () => {
  expect(reachesToday({ range: '7d' }, '2026-11-22')).toBe(true);
  expect(reachesToday({ range: 'yesterday' }, '2026-11-22')).toBe(false);
  expect(reachesToday({ range: 'custom', to: '2026-11-22' }, '2026-11-22')).toBe(true);
  expect(reachesToday({ range: 'custom', to: '2026-11-21' }, '2026-11-22')).toBe(false);
});

test('writeMapScopeToUrl leaves the defaults and other parameters alone', () => {
  const window = new Window({ url: 'http://localhost/?user=AB&view=points&range=today' });
  writeMapScopeToUrl(window, { view: 'trips', range: '7d', from: '2026-11-01', to: '2026-11-07' });
  expect(window.location.search).toBe('?user=AB');
});

test('localDateKey uses the local calendar', () => {
  expect(localDateKey(new Date(2026, 0, 5, 23, 59))).toBe('2026-01-05');
});
