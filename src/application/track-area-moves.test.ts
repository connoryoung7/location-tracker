import { describe, expect, test } from 'bun:test';
import { AreaMoveTracker } from '@/application/track-area-moves.ts';
import type { GeofenceEvent } from '@/domain/events.ts';
import type { AreaMove } from '@/domain/types.ts';

function entered(areaId: string, tst: number): GeofenceEvent {
  return { _type: 'area.entered', userId: 'AB', areaId, lat: 0, lon: 0, tst };
}

function exited(areaId: string, tst: number): GeofenceEvent {
  return { _type: 'area.exited', userId: 'AB', areaId, lat: 0, lon: 0, tst };
}

/** Feeds each event as its own fix and returns every move made. */
function replay(tracker: AreaMoveTracker, events: GeofenceEvent[]) {
  return events.flatMap((event) => tracker.applyFix([event]));
}

/** `home>work 200–900`: where a move went and when, without the stays' other areas. */
function summarize(moves: AreaMove[]): string[] {
  return moves.map(
    (move) => `${move.fromAreaId}>${move.toAreaId} ${move.leftAt}–${move.arrivedAt}`,
  );
}

/** A neighbourhood with a home inside it, and a club with two courts inside it. */
const NESTED = [
  { id: 'neighbourhood', radius: 1_000 },
  { id: 'home', radius: 50 },
  { id: 'club', radius: 300 },
  { id: 'court-1', radius: 60 },
  { id: 'court-2', radius: 40 },
  { id: 'work', radius: 100 },
];

describe('AreaMoveTracker', () => {
  test('leaving one area and entering another is a move between them', () => {
    const tracker = new AreaMoveTracker();
    const moves = replay(tracker, [
      entered('home', 100),
      exited('home', 200),
      entered('work', 900),
    ]);

    expect(moves).toEqual([
      {
        fromAreaId: 'home',
        toAreaId: 'work',
        fromAreaIds: ['home'],
        toAreaIds: ['work'],
        leftAt: 200,
        arrivedAt: 900,
      },
    ]);
  });

  test('chains moves through several areas', () => {
    const tracker = new AreaMoveTracker();
    const moves = replay(tracker, [
      entered('home', 100),
      exited('home', 200),
      entered('gym', 300),
      exited('gym', 400),
      entered('work', 500),
    ]);

    expect(summarize(moves)).toEqual(['home>gym 200–300', 'gym>work 400–500']);
  });

  test('going out and coming back is a round trip to the same place', () => {
    // Whether it counts is for confirmRoundTrips: this may only be GPS drift.
    const tracker = new AreaMoveTracker();
    const moves = replay(tracker, [
      entered('home', 100),
      exited('home', 200),
      entered('home', 300),
    ]);

    expect(summarize(moves)).toEqual(['home>home 200–300']);
    expect(tracker.position).toEqual({ kind: 'at', areaId: 'home', since: 300 });
  });

  test('entering the next area before the last exit is confirmed still counts, arriving first', () => {
    // Exits wait out the cushion, so between nearby areas the enter comes first.
    const tracker = new AreaMoveTracker();
    const moves = replay(tracker, [
      entered('home', 100),
      entered('shop', 150),
      exited('home', 170),
    ]);

    expect(summarize(moves)).toEqual(['home>shop 150–150']);
    expect(moves[0]!.fromAreaIds).toEqual(['home']);
  });

  test('leaving an area nested in another is not a move to the outer one', () => {
    const tracker = new AreaMoveTracker(NESTED);
    const moves = replay(tracker, [
      entered('neighbourhood', 100),
      entered('home', 200),
      exited('home', 300),
    ]);

    expect(moves).toEqual([]);
    expect(tracker.position).toEqual({ kind: 'at', areaId: 'neighbourhood', since: 100 });
  });

  test('leaving nested areas in one fix is a single departure, named after the smaller', () => {
    const tracker = new AreaMoveTracker(NESTED);
    tracker.applyFix([entered('neighbourhood', 100)]);
    tracker.applyFix([entered('home', 200)]);
    // Stored newest first, outer before inner: the order must not matter.
    expect(tracker.applyFix([exited('neighbourhood', 400), exited('home', 400)])).toEqual([]);
    expect(tracker.applyFix([entered('work', 900)])).toEqual([
      {
        fromAreaId: 'home',
        toAreaId: 'work',
        fromAreaIds: ['home', 'neighbourhood'],
        toAreaIds: ['work'],
        leftAt: 400,
        arrivedAt: 900,
      },
    ]);
  });

  test('a stay is named after its smallest area, even one left before the stay ended', () => {
    // Walking out of Home, through the Neighbourhood, and off to Work.
    const tracker = new AreaMoveTracker(NESTED);
    const moves = replay(tracker, [
      entered('neighbourhood', 100),
      entered('home', 200),
      exited('home', 300),
      exited('neighbourhood', 400),
      entered('work', 900),
    ]);

    expect(summarize(moves)).toEqual(['home>work 400–900']);
  });

  test('an arrival is named after the areas reached so far, and after the smallest once inside it', () => {
    const tracker = new AreaMoveTracker(NESTED);
    replay(tracker, [entered('work', 100), exited('work', 200)]);

    // Live, the move is named as it stands when the user reaches the Neighbourhood ...
    expect(summarize(tracker.applyFix([entered('neighbourhood', 900)]))).toEqual([
      'work>neighbourhood 200–900',
    ]);
    // ... and once they walk on into Home, the same move reads as one to Home.
    expect(tracker.applyFix([entered('home', 1_000)])).toEqual([]);
    expect(summarize(tracker.moves)).toEqual(['work>home 200–900']);
    expect(tracker.moves[0]!.toAreaIds).toEqual(['home', 'neighbourhood']);
  });

  test('coming back into only the area around the one left is still a round trip', () => {
    const tracker = new AreaMoveTracker(NESTED);
    const moves = replay(tracker, [
      entered('neighbourhood', 100),
      entered('home', 200),
      exited('home', 300),
      exited('neighbourhood', 400),
      entered('neighbourhood', 1_000),
    ]);

    expect(summarize(moves)).toEqual(['home>home 400–1000']);
  });

  test('areas of the same size go by ID, whatever order one fix stored them in', () => {
    const areas = [
      { id: 'b', radius: 100 },
      { id: 'a', radius: 100 },
    ];
    for (const arrival of [
      [entered('b', 300), entered('a', 300)],
      [entered('a', 300), entered('b', 300)],
    ]) {
      const tracker = new AreaMoveTracker(areas);
      replay(tracker, [entered('home', 100), exited('home', 200)]);

      expect(summarize(tracker.applyFix(arrival))).toEqual(['home>a 200–300']);
      expect(tracker.position).toEqual({ kind: 'at', areaId: 'a', since: 300 });
    }
  });

  test('with no sizes known, areas left and reached together go by ID in either storage order', () => {
    for (const order of [
      ['b', 'a'],
      ['a', 'b'],
    ]) {
      const tracker = new AreaMoveTracker();
      tracker.applyFix(order.map((id) => entered(id, 1)));
      tracker.applyFix(order.map((id) => exited(id, 2)));

      expect(summarize(tracker.applyFix([entered('z', 3), entered('y', 3)]))).toEqual(['a>y 2–3']);
    }
  });

  test('an area with no known size, such as a deleted one, names a stay only when nothing else can', () => {
    const tracker = new AreaMoveTracker([{ id: 'home', radius: 500 }]);
    const moves = replay(tracker, [
      entered('deleted', 100),
      entered('home', 100),
      exited('home', 200),
      exited('deleted', 200),
      entered('other-deleted', 900),
    ]);

    expect(summarize(moves)).toEqual(['home>other-deleted 200–900']);
  });

  test('a handover inside a surrounding area keeps it in both stays', () => {
    // From one court to the next without leaving the club.
    const tracker = new AreaMoveTracker(NESTED);
    const moves = replay(tracker, [
      entered('club', 100),
      entered('court-1', 200),
      entered('court-2', 300),
      exited('court-1', 330),
    ]);

    expect(moves).toEqual([
      {
        fromAreaId: 'court-1',
        toAreaId: 'court-2',
        fromAreaIds: ['court-1', 'club'],
        toAreaIds: ['court-2', 'club'],
        leftAt: 300,
        arrivedAt: 300,
      },
    ]);
  });

  test('an exit and an enter in the same fix are a move, whichever was stored first', () => {
    for (const fix of [
      [entered('work', 500), exited('home', 500)],
      [exited('home', 500), entered('work', 500)],
    ]) {
      const tracker = new AreaMoveTracker();
      tracker.applyFix([entered('home', 100)]);
      expect(summarize(tracker.applyFix(fix))).toEqual(['home>work 500–500']);
    }
  });

  test('areas entered together are not moves between each other', () => {
    const tracker = new AreaMoveTracker();
    tracker.applyFix([entered('a', 100), entered('b', 100)]);

    expect(tracker.applyFix([exited('a', 200)])).toEqual([]);
  });

  test('history that starts part-way through a stay still finds the move out of it', () => {
    const tracker = new AreaMoveTracker();
    const moves = replay(tracker, [exited('home', 200), entered('work', 900)]);

    expect(summarize(moves)).toEqual(['home>work 200–900']);
  });

  test('an exit after the user had left everything means they had not left yet', () => {
    const tracker = new AreaMoveTracker();
    const moves = replay(tracker, [
      entered('home', 100),
      exited('home', 200),
      exited('garden', 250),
      entered('work', 900),
    ]);

    expect(moves).toEqual([
      {
        fromAreaId: 'garden',
        toAreaId: 'work',
        fromAreaIds: ['garden', 'home'],
        toAreaIds: ['work'],
        leftAt: 250,
        arrivedAt: 900,
      },
    ]);
  });

  test('a repeated enter keeps the first arrival', () => {
    const tracker = new AreaMoveTracker();
    replay(tracker, [entered('home', 100), entered('home', 300)]);

    expect(tracker.position).toEqual({ kind: 'at', areaId: 'home', since: 100 });
  });

  describe('position', () => {
    test('is unknown before any event', () => {
      expect(new AreaMoveTracker().position).toEqual({ kind: 'unknown' });
    });

    test('is the smallest area the user is inside, since they entered it', () => {
      const tracker = new AreaMoveTracker(NESTED);
      replay(tracker, [entered('home', 200), entered('neighbourhood', 300)]);

      expect(tracker.position).toEqual({ kind: 'at', areaId: 'home', since: 200 });
    });

    test('is travelling from the stay last left while outside every area', () => {
      const tracker = new AreaMoveTracker(NESTED);
      replay(tracker, [
        entered('neighbourhood', 100),
        entered('home', 150),
        exited('home', 180),
        exited('neighbourhood', 200),
      ]);

      expect(tracker.position).toEqual({ kind: 'travelling', fromAreaId: 'home', since: 200 });
    });
  });
});
