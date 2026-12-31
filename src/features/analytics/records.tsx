import { useRef, useState } from "react";
import { effective } from "../solves/practice";
import type { Attempt, Summary } from "./metrics";
import { seconds } from "./charts";
import styles from "./analytics.module.css";

function records(stats: Summary, rows: Attempt[]) {
  return [{ size: 1, current: stats.latest, best: stats.best,
    bestIndex: stats.best == null ? -1 : rows.findIndex(row => effective(row) === stats.best) }, ...stats.averages.slice(1)];
}

export function Records({ summary, rows, all, lifetime }: {
  summary: Summary; rows: Attempt[]; all: Attempt[]; lifetime: Summary;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [selection, setSelection] = useState({ index: 0, global: false });
  const filtered = records(summary, rows), overall = records(lifetime, all);
  const record = (selection.global ? overall : filtered)[selection.index];
  const attempts = record.bestIndex < 0 ? [] : (selection.global ? all : rows).slice(record.bestIndex - record.size + 1, record.bestIndex + 1);
  function best(index: number, global: boolean) {
    const value = (global ? overall : filtered)[index].best;
    return value == null ? seconds(value) :
      <button className={styles.value} onClick={() => {
        setSelection({ index, global });
        dialog.current?.showModal();
      }}>{seconds(value)}</button>;
  }
  return <section>
    <h2>Personal records</h2>
    <table><thead><tr><th>Result</th><th>Current</th><th>Filtered best</th><th>All time</th></tr></thead>
      <tbody>{filtered.map((entry,i) => <tr key={entry.size}>
        <th>{i ? "Ao" + entry.size : "Single"}</th><td>{seconds(entry.current)}</td>
        <td>{best(i, false)}</td><td>{best(i, true)}</td>
      </tr>)}</tbody>
    </table>
    <p>Choose a best time to see its attempts. All time includes every session for this puzzle.</p>
    <details><summary>How averages work</summary>
      <p>AoN needs N attempts. Remove the fastest and slowest 5% each, rounded up. Ao5 and Ao12 drop one from each end, Ao50 drops three, Ao100 drops five. Any DNF left makes the result DNF.</p>
    </details>
    <dialog ref={dialog} aria-label="Record attempts">
      <h2>{selection.global ? "All-time" : "Filtered"} best {record.size === 1 ? "single" : "Ao" + record.size} · {seconds(record.best)}</h2>
      <form method="dialog"><button>Close</button></form>
      {attempts.map(s => <details key={s.id}><summary>{seconds(effective(s))} · {new Date(s.completedAt).toLocaleString()}</summary>
        <p>{s.method} · Raw {seconds(s.rawMs ?? undefined)} · Penalty {s.penalty}</p><p>{s.scramble}</p>
      </details>)}
    </dialog>
  </section>;
}
