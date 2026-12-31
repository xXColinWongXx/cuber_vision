import { useMemo, useState } from "react";
import type { Header } from "../solves/repository";
import { achievement, dayLabel, describe, within, type Attempt, type Period } from "./metrics";
import { seconds, percent } from "./charts";
import styles from "./analytics.module.css";

type Props = {
  rows: Attempt[]; pool: Attempt[]; sessions: Header[]; period: Period; target: number;
};

function delta(a: number | undefined | null, b: number | undefined | null, unit: string) {
  if (a == null || b == null) return "—";
  const change = b - a;
  const sign = change > 0 ? "+" : "";
  if (unit === "rate") return sign + (change * 100).toFixed(1) + " pp";
  const difference = unit === "time" ? (change / 1000).toFixed(2) + "s" : String(change);
  return sign + difference + (a ? " (" + sign + (change / a * 100).toFixed(1) + "%)" : "");
}

export function Comparison({ rows, pool, sessions, period, target }: Props) {
  const [mode, setMode] = useState("recent");
  const [left, setLeft] = useState("");
  const [right, setRight] = useState("");
  const first = left || sessions[0]?.id, second = right || sessions[1]?.id;
  const pair = useMemo(() => {
    if (mode === "period") {
      const previous = { start: period.start - (period.end - period.start + 1), end: period.start - 1 };
      return { a: within(pool, previous), b: rows, from: dayLabel(previous.start) + " – " + dayLabel(previous.end),
        to: dayLabel(period.start) + " – " + dayLabel(period.end) };
    }
    if (mode === "session") return { a: rows.filter(r => r.sessionId === first), b: rows.filter(r => r.sessionId === second),
      from: sessions.find(s => s.id === first)?.name, to: sessions.find(s => s.id === second)?.name };
    if (mode === "method") return { a: rows.filter(r => r.method === "keyboard"), b: rows.filter(r => r.method === "camera"),
      from: "Keyboard", to: "Camera" };
    const half = Math.floor(rows.length / 2);
    return { a: rows.slice(0, half), b: rows.slice(rows.length - half), from: "First " + half, to: "Latest " + half };
  }, [mode, first, second, rows, sessions, pool, period]);
  const [a,b] = useMemo(() => [describe(pair.a), describe(pair.b)], [pair]);
  const picker = (label: string, value: string, set: (s: string) => void) =>
    <select aria-label={label} value={value} onChange={e => set(e.target.value)}>
      {!sessions.some(s => s.id === value) && <option value={value}>Unavailable</option>}
      {sessions.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
    </select>;
  function metric(label: string, left: number | undefined | null, right: number | undefined | null, unit = "time") {
    const format = (v: typeof left) => unit === "time" ? seconds(v) : unit === "rate" ? percent(v ?? undefined) : v;
    return <tr key={label}><th>{label}</th><td>{format(left)}</td><td>{format(right)}</td><td>{delta(left, right, unit)}</td></tr>;
  }
  return <section>
    <h2>Compare performance</h2>
    <div className={styles.controls}>
      <select aria-label="Comparison" value={mode} onChange={e => setMode(e.target.value)}>
        <option value="recent">Earlier vs recent</option>
        <option value="period">Previous vs selected dates</option>
        <option value="session">Two sessions</option>
        <option value="method">Timing methods</option>
      </select>
      {mode === "session" && <>{picker("First session", first, setLeft)}{picker("Second session", second, setRight)}</>}
    </div>
    {mode === "method" && <p>Observed performance only. Timing method differences do not measure camera latency.</p>}
    {mode === "recent" && <p>Equal groups of attempts in chronological order. An unmatched middle attempt is excluded.</p>}
    {!a.count || !b.count || (mode === "session" && first === second) ?
      <p className={styles.notice}>Both groups need attempts. {mode === "session" ? "Choose All sessions above and two different sessions here." :
        mode === "method" ? "Include both methods in the filters." : "Try a broader history or a different date range."}</p> : <>
      <p>Lower times and spread are preferable. Higher success rates are preferable. Changes are descriptive. pp = percentage points.</p>
      <table><thead><tr><th>Metric</th><th>{pair.from}</th><th>{pair.to}</th><th>Change</th></tr></thead>
        <tbody>
          {metric("Attempts", a.count, b.count, "count")}
          {metric("Valid ↑", a.validRate, b.validRate, "rate")}
          {metric("Best ↓", a.best, b.best)}
          {metric("Mean ↓", a.mean, b.mean)}
          {metric("Median ↓", a.median, b.median)}
          {metric("SD ↓", a.deviation, b.deviation)}
          {a.averages.slice(1, 3).map((v,i) => metric("Latest Ao" + v.size + " ↓", v.current, b.averages[i + 1].current))}
          {a.averages.slice(1).map((v,i) => metric("Best Ao" + v.size + " ↓", v.best, b.averages[i + 1].best))}
          {metric("DNF ↓", a.dnfRate, b.dnfRate, "rate")}
          {metric("+2 ↓", a.plusRate, b.plusRate, "rate")}
          {metric("Target ↑", achievement(pair.a, target).rate, achievement(pair.b, target).rate, "rate")}
        </tbody>
      </table>
    </>}
  </section>;
}
