import { useMemo, useState } from "react";
import { activity, dayLabel, monday, sample, type Attempt, type Summary } from "./metrics";
import type { Statistic } from "../solves/statistics";
import styles from "./analytics.module.css";

export const seconds = (ms: Statistic) => ms === undefined ? "—" : ms === null ? "DNF" : (Math.floor(ms / 10) / 100).toFixed(2) + "s";
export const percent = (ratio?: number) => ratio === undefined ? "—" : (ratio * 100).toFixed(1) + "%";

const lines = [
  [1, "Single", "#a4afc8"], [5, "Ao5", "#bbafff"], [12, "Ao12", "#55dbcc"],
  [50, "Ao50", "#f2a8cf"], [100, "Ao100", "#83baff"], [0, "Best", "#f6c367"],
] as const;

function plot(series: Summary["series"], visible: number[]) {
  let low = Infinity, high = -Infinity;
  const selected = lines.filter(([key]) => visible.includes(key)).map(([key, name, color]) => {
    const values = series.get(key)!;
    const indices = sample(values, 450);
    for (const i of indices) {
      const value = values[i];
      if (value != null) { low = Math.min(low, value); high = Math.max(high, value); }
    }
    return { key, name, color, indices, values };
  });
  if (!Number.isFinite(low)) return null;
  const pad = Math.max(20, (high - low) * .08);
  low = Math.max(0, low - pad);
  high += pad;
  const y = (time: number) => 16 + (high - time) / (high - low) * 190;
  const x = (i: number, n: number) => n === 1 ? 500 : 8 + 984 * i / (n - 1);
  const paths = selected.map(({ key, color, indices, values }) => {
    let path = "", start = true, dnfs = "";
    for (const i of indices) {
      const time = values[i], position = x(i, values.length).toFixed(2);
      if (time == null) {
        if (time === null && key === 1) dnfs += "M" + position + " 219v5";
        start = true;
        continue;
      }
      path += (start ? "M" : key === 0 ? "H" : "L") + position + (key === 0 && !start ? "V" : " ") + y(time).toFixed(2);
      if (start) path += "h0.1";
      start = false;
    }
    return { key, color, path, dnfs };
  });
  return { low, high, paths, x };
}

export function Progression({ rows, summary }: { rows: Attempt[]; summary: Summary }) {
  const [visible, setVisible] = useState([1, 5, 12, 0]);
  const [point, setPoint] = useState<number>();
  const chart = useMemo(() => plot(summary.series, visible), [summary, visible]);
  const index = Math.min(point ?? rows.length - 1, rows.length - 1);
  const row = rows[index];
  return <section>
    <h2>Progression <small>Seconds by attempt</small></h2>
    <div className={styles.legend}>{lines.map(([key, name, color]) =>
      <label key={key}><input type="checkbox" checked={visible.includes(key)} style={{ accentColor: color }}
        onChange={e => setVisible(e.target.checked ? [...visible, key] : visible.filter(k => k !== key))}/>{name}</label>)}</div>
    {chart ? <>
      <div className={styles.plot}>
        {[0, 1, 2, 3, 4].map(t => <span key={t} style={{ top: 16 + t * 47.5 }}>{((chart.high - (chart.high - chart.low) * t / 4) / 1000).toFixed(2)}</span>)}
        <svg viewBox="0 0 1000 228" preserveAspectRatio="none" role="img" aria-label="Effective solve time by attempt. Use the slider to inspect values."
          onPointerMove={event => {
            const box = event.currentTarget.getBoundingClientRect();
            setPoint(Math.round(Math.min(1, Math.max(0, ((event.clientX - box.left) / box.width - .008) / .984)) * (rows.length - 1)));
          }}>
          {[0, 1, 2, 3, 4].map(t => <path key={t} d={"M0 " + (16 + t * 47.5) + "h1000"} stroke="var(--border)"/>)}
          {chart.paths.map(({ key, color, path, dnfs }) => <g key={key}>
            <path d={path} stroke={color} opacity={key === 1 ? .62 : 1} strokeWidth={key === 1 ? 1.25 : 2}
              strokeDasharray={key === 0 ? "5 4" : undefined} vectorEffect="non-scaling-stroke" strokeLinecap="round" fill="none"/>
            <path d={dnfs} stroke="var(--error)" strokeWidth="3"/>
          </g>)}
          <path d={"M" + chart.x(index, rows.length) + " 5v211"} stroke="var(--muted)" strokeDasharray="3 4" vectorEffect="non-scaling-stroke"/>
        </svg>
      </div>
      <input className={styles.slider} type="range" aria-label="Inspect attempt" aria-valuetext={"Attempt " + (index + 1) + ", " + seconds(summary.series.get(1)![index])} min={1} max={rows.length} value={index + 1}
        onChange={e => setPoint(Number(e.target.value) - 1)} aria-describedby="point"/>
    </> : <p className={styles.notice}>No finite times for these series. Select a series with enough valid results.</p>}
    <div className={styles.row}>#1 · {dayLabel(rows[0].day)} <span>#{rows.length} · {dayLabel(rows[rows.length - 1].day)}</span></div>
    <output id="point" className={styles.readout}>#{index + 1} · {new Date(row.completedAt).toLocaleString()} · {row.method} {row.penalty !== "none" && row.penalty}
      <span>{lines.filter(([key]) => visible.includes(key)).map(([key, name, color]) =>
        <b key={key} style={{ color }}>{name} {seconds(summary.series.get(key)![index])}</b>)}</span>
    </output>
    {summary.dnfs > 0 && <small>{summary.dnfs} DNF · excluded from the time axis</small>}
    {rows.length > 450 && <small> Chart shows sampled extremes. The slider includes every attempt.</small>}
  </section>;
}

export function Distribution({ summary }: { summary: Summary }) {
  const peak = Math.max(...summary.bins.map(bin => bin.count));
  return <section>
    <h2>Distribution <small>{summary.valid} valid · {summary.dnfs} DNF excluded</small></h2>
    {!summary.valid ? <p className={styles.notice}>A valid solve is needed for a distribution.</p> :
      <div className={styles.bins}>{summary.bins.map(bin => <div key={bin.low}>
        <span>{(bin.low / 1000).toFixed(3)}{bin.high !== bin.low && "–" + (bin.high / 1000).toFixed(3)}s</span>
        <i style={{ width: bin.count / peak * 100 + "%" }}/><b>{bin.count}</b>
      </div>)}</div>}
    <p>Median {seconds(summary.median)} · Mean {seconds(summary.mean)}</p>
  </section>;
}

export function Calendar({ data, start, end }: { data: ReturnType<typeof activity>; start: number; end: number }) {
  const [offset, setOffset] = useState(0);
  const [hover, setHover] = useState<number>();
  const max = Math.floor((monday(end) - monday(start)) / 7);
  const back = Math.min(offset, max);
  const last = monday(end) - 7 * back;
  const first = Math.max(monday(start), last - 25 * 7);
  const day = hover !== undefined && hover >= first && hover < last + 7 && hover <= end && hover >= start ? hover : Math.min(last + 6, end);
  const label = (n: number) => dayLabel(n) + " · " + (data.days.get(n) ?? 0) + " attempts";
  return <section>
    <h2>Activity <small>Local time · Monday start</small></h2>
    <div className={styles.row}><button disabled={first <= monday(start)} onClick={() => setOffset(back + 26)}>Earlier</button>
      {dayLabel(Math.max(start, first))} – {dayLabel(Math.min(end, last + 6))}
      <button disabled={!back} onClick={() => setOffset(Math.max(0, back - 26))}>Later</button></div>
    <div className={styles.calendar}>
      {["M","T","W","T","F","S","S"].map((d,i) => <span key={i}>{d}</span>)}
      {Array.from({ length: last - first + 7 }, (_, i) => {
        const n = first + i, count = data.days.get(n) ?? 0;
        return n < start || n > end ? <span key={n + "blank"}/> :
          <i key={"date" + n} data-level={count >= 50 ? 4 : count >= 20 ? 3 : count >= 5 ? 2 : count ? 1 : 0}
            aria-hidden="true" title={label(n)} onPointerEnter={() => setHover(n)} data-selected={day === n}/>;
      })}
    </div>
    <div className={styles.scale}>{["0","1–4","5–19","20–49","50+"].map((v,i) => <span key={v}><i data-level={i}/>{v}</span>)}</div>
    <input type="range" aria-label="Inspect practice day" className={styles.slider} min={Math.max(start, first)}
      max={Math.min(end, last + 6)} value={day} aria-valuetext={label(day)} onChange={e => setHover(Number(e.target.value))}/>
    <output>{label(day)} · {data.weeks.get(monday(day)) ?? 0} this week</output>
  </section>;
}
