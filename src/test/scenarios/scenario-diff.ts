import type { ScenarioExpectation, ScenarioOutcome } from '@/test/scenarios/scenario.ts';

/** One line of a diff: kept (` `), expected but missing (`-`), or unexpected (`+`). */
export type ScenarioDiffLine = { op: ' ' | '-' | '+'; line: string };

/** The sections of an outcome that differ from what was expected, as line diffs. */
export type ScenarioDiff = { section: keyof ScenarioExpectation; lines: ScenarioDiffLine[] }[];

/**
 * Compares an outcome with an expectation, section by section. A section the
 * expectation leaves out isn't checked.
 */
export function diffOutcome(expected: ScenarioExpectation, actual: ScenarioOutcome): ScenarioDiff {
  const sections: [keyof ScenarioExpectation, string[] | undefined, string[]][] = [
    ['areaEvents', expected.areaEvents, actual.areaEvents],
    ['moves', expected.moves, actual.moves],
    [
      'storedFixes',
      expected.storedFixes && renderCounts(expected.storedFixes),
      renderCounts(actual.storedFixes),
    ],
    ['trips', expected.trips, actual.trips],
    ['visits', expected.visits, actual.visits],
    ['totals', expected.totals?.lines, actual.totals],
  ];
  const diff: ScenarioDiff = [];
  for (const [section, wanted, got] of sections) {
    if (!wanted) continue;
    const lines = diffLines(wanted, got);
    if (lines.some(({ op }) => op !== ' ')) diff.push({ section, lines });
  }
  return diff;
}

/** A readable rendering of a diff, for the terminal. */
export function formatDiff(diff: ScenarioDiff): string {
  return diff
    .map(({ section, lines }) =>
      [`  ${section}`, ...lines.map(({ op, line }) => `  ${op} ${line}`)].join('\n'),
    )
    .join('\n');
}

function renderCounts(counts: Record<string, number>): string[] {
  return Object.entries(counts)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([device, count]) => `${device} ${count}`);
}

/** A longest-common-subsequence diff, so one wrong line shows as one change. */
export function diffLines(expected: string[], actual: string[]): ScenarioDiffLine[] {
  const common: number[][] = Array.from({ length: expected.length + 1 }, () =>
    Array<number>(actual.length + 1).fill(0),
  );
  for (let i = expected.length - 1; i >= 0; i -= 1) {
    for (let j = actual.length - 1; j >= 0; j -= 1) {
      common[i]![j] =
        expected[i] === actual[j]
          ? common[i + 1]![j + 1]! + 1
          : Math.max(common[i + 1]![j]!, common[i]![j + 1]!);
    }
  }
  const lines: ScenarioDiffLine[] = [];
  let [i, j] = [0, 0];
  while (i < expected.length || j < actual.length) {
    if (i < expected.length && j < actual.length && expected[i] === actual[j]) {
      lines.push({ op: ' ', line: expected[i]! });
      i += 1;
      j += 1;
    } else if (
      j < actual.length &&
      (i === expected.length || common[i]![j + 1]! >= common[i + 1]![j]!)
    ) {
      lines.push({ op: '+', line: actual[j]! });
      j += 1;
    } else {
      lines.push({ op: '-', line: expected[i]! });
      i += 1;
    }
  }
  return lines;
}
