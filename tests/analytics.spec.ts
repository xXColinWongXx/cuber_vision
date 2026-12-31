import { test, expect } from "@playwright/test";
import { activity, achievement, describe, histogram, localDay, monday, prepare, sample, select, within } from "../src/features/analytics/metrics";
import { statistics, type Statistic } from "../src/features/solves/statistics";
import { fixture } from "./support/history";

function attempts(...times: (number | null)[]) {
  return prepare(fixture(times.length).sessions[0].solves.map((s,i) =>
    ({ ...s, rawMs: times[i], penalty: times[i] === null ? "DNF" : "none" })));
}

test("linear percentiles, population spread, penalties, extrema and even and odd medians", () => {
  const rows = attempts(0, 1000, 3000, 4000, null);
  rows[0].penalty = "+2";
  const result = describe(rows, true);
  expect(result).toMatchObject({ mean: 2500, median: 2500, best: 1000, worst: 4000, p10: 1300,
    p25: 1750, p75: 3250, p90: 3700, iqr: 1500, validRate: .8, plus: 1, dnfs: 1 });
  expect(result.deviation).toBeCloseTo(1118.033989);
  expect(result.variation).toBeCloseTo(.4472136);
  expect(result.averages[1].current).toBe(3000);
  expect(rows[0].rawMs).toBe(0);
  expect(describe(attempts(1000, 2000, 7000)).median).toBe(2000);
});

test("empty, all DNF, zero, invalid, identical and insufficient results stay distinct", () => {
  expect(describe([])).toMatchObject({ validRate: undefined, best: undefined, deviation: undefined });
  expect(describe(attempts(null, null, null, null, null), true)).toMatchObject({ best: null, median: undefined, validRate: 0, bins: [] });
  expect(describe(attempts(0))).toMatchObject({ variation: undefined, deviation: 0, mean: 0 });
  expect(describe(attempts(2, 2, 2), true)).toMatchObject({ variation: 0, iqr: 0, bins: [{ count: 3 }] });
  expect(describe(attempts(3)).averages[1].current).toBeUndefined();
  expect(attempts(-1, NaN, Infinity, 1.5, 100)).toHaveLength(1);
});

test("rolling windows agree with independent sorted slices, ties and DNF thresholds", () => {
  const rows = attempts(...Array.from({length: 310}, (_, i) => i % 19 === 0 ? null : 1000 + i * 157 % 1900));
  const summary = describe(rows, true);
  for (const [size, cut] of [[5,1], [12,1], [50,3], [100,5]]) {
    let best = Infinity, bestIndex = -1;
    const results = summary.series.get(size)!;
    expect(results[size - 2]).toBeUndefined();
    for (let i = size - 1; i < rows.length; i++) {
      const sorted = rows.slice(i - size + 1, i + 1).map(r => r.rawMs ?? Infinity).sort((a,b) => a-b);
      const kept = sorted.slice(cut, size - cut);
      const reference = kept.reduce((a,b) => a+b, 0) / kept.length;
      expect(results[i]).toBe(Number.isFinite(reference) ? reference : null);
      if (reference < best) { best = reference; bestIndex = i; }
    }
    expect(summary.averages.find(a => a.size === size)).toMatchObject({ best: best === Infinity ? null : best, bestIndex });
    const times = Array(size).fill(1500);
    times.fill(null, 0, cut);
    expect(describe(attempts(...times)).averages.find(a => a.size === size)?.current).toBe(1500);
    times[cut] = null;
    expect(describe(attempts(...times)).averages.find(a => a.size === size)?.current).toBeNull();
  }
  expect(describe(attempts(3000, null, 2000, 4000, 1000), true).series.get(0)).toEqual([3000,3000,2000,2000,1000]);
});

test("target equality, penalties and DNF break streaks, histogram conserves counts", () => {
  const rows = attempts(11000, 9999, 9900, 10000, 3000, null, 9000, 7000, 5000);
  rows[6].penalty = "+2";
  expect(achievement(rows, 10000)).toEqual({ hits: 5, rate: 5/9, current: 2, longest: 2 });
  expect(achievement([], 20000).rate).toBeUndefined();
  const values = Array.from({length: 10001}, (_,i) => i * 51);
  const bins = histogram(values);
  expect(bins).toHaveLength(16);
  for (const bin of bins) expect(bin.count).toBe(values.filter(v => v >= bin.low && v <= bin.high).length);
  expect(bins.reduce((sum,b) => sum + b.count, 0)).toBe(10001);
});

test("calendar boundaries, Monday weeks, recorded time and current streaks", () => {
  const sun = localDay(new Date(2026, 2, 8, 23, 59));
  const mon = localDay(new Date(2026, 2, 9));
  expect(mon - sun).toBe(1);
  expect(monday(sun)).toBe(mon - 7);
  expect(monday(mon)).toBe(mon);
  const rows = attempts(1000, 2000, null, 3000, 4000, 5000);
  rows.forEach((r,i) => r.day = sun + [-1,0,1,1,4,5][i]);
  rows[1].penalty = "DNF";
  const result = activity(rows, sun + 6);
  expect(result).toMatchObject({ current: 2, longest: 3, elapsed: 15000, average: 1.2 });
  expect(result.weeks.get(mon)).toBe(4);
  expect(result.days.get(mon)).toBe(2);
  expect(activity(rows, sun+7).current).toBe(0);
  expect(within(rows,{start: sun, end: mon})).toHaveLength(3);
});

test("puzzle, session, method, penalty and deterministic time sorting", () => {
  const rows = attempts(2000, 1000, null, 3000);
  rows[1].puzzle = "222";
  rows[3].sessionId = "other";
  rows[3].method = "camera";
  const ordered = prepare(rows.reverse());
  expect(ordered.map(s => s.position)).toEqual([3,0,1,2]);
  const filter = { puzzle: "333" as const, session: "practice", method: "keyboard", penalty: "" };
  expect(select(ordered, filter).map(s => s.position)).toEqual([0,2]);
  expect(select(ordered, { ...filter, penalty: "DNF" })).toHaveLength(1);
});

for (const count of [100,1000,10000,50000]) test("analytics computation at " + count + " solves", () => {
  const input = fixture(count + 1).sessions[0].solves;
  const last = input.pop()!;
  const start = performance.now();
  const rows = prepare(input);
  const report = describe(rows, true);
  const initial = performance.now();
  statistics(rows);
  const rolling = performance.now();
  const subset = select(rows, { puzzle: "333", session: "practice", method: "keyboard", penalty: "none" });
  describe(subset, true);
  const filter = performance.now();
  const points = Array.from(report.series.values(), (values: Statistic[]) => sample(values, 450));
  const chart = performance.now();
  describe(prepare([...rows, last]), true);
  const updated = performance.now();
  expect(subset).toHaveLength(count - 1);
  expect(points.every(series => series.length <= 1351)).toBeTruthy();
  expect(report.valid).toBe(count);
  console.log("Compute ms", count, [initial-start, rolling-initial, filter-rolling, chart-filter, updated-chart].map(v => +v.toFixed(2)));
});
