import { effective, type Puzzle, type Result } from "../solves/practice";
import { chronological, statistics, type Statistic } from "../solves/statistics";

const dayMs = 86400000;
export function localDay(date: Date) {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / dayMs;
}
export const dayLabel = (day: number) => new Date(day * dayMs).toISOString().slice(0, 10);
export const monday = (day: number) => day - ((day + 3) % 7 + 7) % 7;

export type Attempt = Result & { day: number };
export type Filters = { puzzle: Puzzle; session: string; method: string; penalty: string };
export type Period = { start: number; end: number };

export function prepare(rows: Result[]) {
  return rows.flatMap(row => {
    const day = localDay(new Date(row.completedAt));
    if (!Number.isFinite(day) || !row.valid || (row.rawMs === null ? row.penalty !== "DNF" :
      !Number.isSafeInteger(row.rawMs) || row.rawMs < 0 || row.rawMs > Number.MAX_SAFE_INTEGER - 2000)) return [];
    return [{ ...row, day }];
  }).sort(chronological);
}

export function select(rows: Attempt[], filters: Filters) {
  return rows.filter(s => s.puzzle === filters.puzzle && (!filters.session || s.sessionId === filters.session) &&
    (!filters.method || s.method === filters.method) && (!filters.penalty || s.penalty === filters.penalty));
}

export function within(rows: Attempt[], period: Period) {
  return rows.filter(s => s.day >= period.start && s.day <= period.end);
}

export function percentile(sorted: number[], fraction: number) {
  if (!sorted.length) return undefined;
  const index = (sorted.length - 1) * fraction;
  const low = Math.floor(index);
  return sorted[low] + (sorted[Math.ceil(index)] - sorted[low]) * (index - low);
}

export function histogram(sorted: number[]) {
  if (!sorted.length) return [];
  const min = sorted[0], max = sorted[sorted.length - 1];
  const count = Math.min(16, Math.ceil(Math.sqrt(sorted.length)), max - min + 1);
  const width = Math.ceil((max - min + 1) / count);
  const bins = Array.from({ length: Math.ceil((max - min + 1) / width) }, (_, i) => ({
    low: min + i * width, high: Math.min(max, min + (i + 1) * width - 1), count: 0,
  }));
  for (const value of sorted) bins[Math.floor((value - min) / width)].count++;
  return bins;
}

export function achievement(rows: Attempt[], target: number) {
  let hits = 0, current = 0, longest = 0;
  for (const row of rows) {
    const time = effective(row);
    if (time !== null && time < target) {
      hits++;
      current++;
      longest = Math.max(longest, current);
    } else current = 0;
  }
  return { hits, current, longest, rate: rows.length ? hits / rows.length : undefined };
}

export function activity(rows: Attempt[], today: number) {
  const days = new Map<number, number>(), weeks = new Map<number, number>();
  let elapsed = 0, measured = 0;
  for (const row of rows) {
    days.set(row.day, (days.get(row.day) ?? 0) + 1);
    const week = monday(row.day);
    weeks.set(week, (weeks.get(week) ?? 0) + 1);
    if (row.rawMs !== null) { elapsed += row.rawMs; measured++; }
  }
  let previous: number | undefined, run = 0, longest = 0, current = 0;
  for (const day of [...days.keys()].sort((a,b) => a - b)) {
    run = previous === day - 1 ? run + 1 : 1;
    longest = Math.max(longest, run);
    if (day === today || day === today - 1) current = run;
    previous = day;
  }
  return { days, weeks, current, longest, elapsed: measured ? elapsed : undefined,
    average: days.size ? rows.length / days.size : undefined };
}

export function describe(rows: Attempt[], chart = false) {
  const series = new Map<number, Statistic[]>();
  const stats = statistics(rows, chart ? series : undefined);
  const sorted = rows.map(effective).filter((v): v is number => v !== null).sort((a,b) => a - b);
  const [p10, p25, median, p75, p90] = [.1, .25, .5, .75, .9].map(p => percentile(sorted, p));
  const plus = rows.filter(s => s.penalty === "+2").length;
  if (chart) {
    let best: number | undefined;
    series.set(0, series.get(1)!.map(time => {
      if (time != null && (best === undefined || time < best)) best = time;
      return best;
    }));
  }
  return { ...stats, p10, p25, median, p75, p90, series, plus,
    bins: chart ? histogram(sorted) : [],
    iqr: p75 === undefined || p25 === undefined ? undefined : p75 - p25,
    variation: stats.mean && stats.deviation !== undefined ? stats.deviation / stats.mean : undefined,
    validRate: stats.count ? stats.valid / stats.count : undefined,
    plusRate: stats.count ? plus / stats.count : undefined };
}

export type Summary = ReturnType<typeof describe>;

export function sample(values: Statistic[], limit: number) {
  const stride = Math.max(1, Math.ceil(values.length / limit));
  const indices: number[] = [];
  for (let i = 0; i < values.length; i += stride) {
    let min = i, max = i, gap = -1;
    for (let j = i; j < Math.min(i + stride, values.length); j++) {
      const value = values[j];
      if (value == null) gap = j;
      else {
        if (value < (values[min] ?? Infinity)) min = j;
        if (value > (values[max] ?? -Infinity)) max = j;
      }
    }
    const points = new Set([min, max]);
    if (gap >= 0) points.add(gap);
    if (i + stride >= values.length) points.add(values.length - 1);
    indices.push(...[...points].sort((a,b) => a - b));
  }
  return indices;
}
