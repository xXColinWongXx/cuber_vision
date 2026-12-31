import { effective, type Result } from "./practice";

export const windows = [3, 5, 12, 50, 100];
export type Statistic = number | null | undefined;
type Value = Pick<Result, "penalty" | "rawMs">;

function rolling(times: (number | null)[], size: number, series?: Statistic[]) {
  const trim = size === 3 ? 0 : Math.ceil(size / 20);
  let current: Statistic, best: Statistic, record = false;
  const sorted: number[] = [];
  let bestIndex = -1;
  for (let i = 0; i < times.length; i++) {
    const value = times[i] ?? Infinity;
    if (i >= size) sorted.splice(sorted.indexOf(times[i - size] ?? Infinity), 1);
    const index = sorted.findIndex(t => t > value);
    sorted.splice(index < 0 ? sorted.length : index, 0, value);
    if (i + 1 < size) continue;
    let sum = 0;
    for (let j = trim; j < size - trim; j++) sum += sorted[j];
    current = Number.isFinite(sum) ? sum / (size - 2 * trim) : null;
    record = current != null && best != null && current < best;
    if (series) series[i] = current;
    if (best === undefined || (current !== null && (best === null || record))) {
      best = current;
      if (current !== null) bestIndex = i;
    }
  }
  return { size, current, best, record, bestIndex };
}

export function chronological(a: Result, b: Result) {
  if (a.completedAt !== b.completedAt) return a.completedAt < b.completedAt ? -1 : 1;
  if (a.sessionId !== b.sessionId) return a.sessionId < b.sessionId ? -1 : 1;
  return a.position - b.position || (a.id === b.id ? 0 : a.id < b.id ? -1 : 1);
}

export function statistics(solves: Value[], series?: Map<number, Statistic[]>) {
  const times = solves.map(effective);
  const valid = times.filter((v): v is number => v !== null);
  const mean = valid.length ? valid.reduce((a, b) => a + b, 0) / valid.length : undefined;
  const deviation = mean === undefined ? undefined : Math.sqrt(valid.reduce((a, b) => a + (b - mean) ** 2, 0) / valid.length);
  const latest = times.at(-1);
  const singleRecord = latest != null && valid.length > 1 && valid.slice(0, -1).every(t => latest < t);
  series?.set(1, times);
  const averages = windows.map(size => {
    const values = series ? new Array<Statistic>(times.length) : undefined;
    if (values) series?.set(size, values);
    return rolling(times, size, values);
  });
  const records = averages.filter(a => a.record && (a.size === 5 || a.size === 12)).map(a => "Ao" + a.size);
  if (singleRecord) records.unshift("single");
  return { count: times.length, valid: valid.length, dnfs: times.length - valid.length,
    dnfRate: times.length ? 1 - valid.length / times.length : undefined, latest, mean, deviation, averages, records,
    best: valid.length ? valid.reduce((a, b) => Math.min(a, b)) : times.length ? null : undefined,
    worst: valid.length ? valid.reduce((a, b) => Math.max(a, b)) : undefined };
}
