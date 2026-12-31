"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { browserPractice } from "../../lib/storage/practice";
import { useIdentity } from "../account/use-identity";
import { historyCsv } from "../solves/backup";
import { events, type Puzzle } from "../solves/practice";
import { header, type Header } from "../solves/repository";
import { synchronize } from "../solves/sync";
import { activity, achievement, dayLabel, describe, localDay, prepare, select, within, type Attempt } from "./metrics";
import { Calendar, Distribution, percent, Progression, seconds } from "./charts";
import { Comparison } from "./comparison";
import { Records } from "./records";
import styles from "./analytics.module.css";

type History = { sessions: Header[]; active: Puzzle; rows: Attempt[] };

export function Analytics() {
  const { identity } = useIdentity();
  const owner = identity?.user?.id ?? null;
  return <main id="analytics" tabIndex={-1}>
    <header className="app-header-inner">
      <nav aria-label="Main navigation" className={styles.nav}>
        <Link href="/" replace className="wordmark" aria-label="Workspace">Cuber Vision</Link>
        <Link href="/" replace>Timer</Link>
        <Link href="/analytics" aria-current="page">Analytics</Link>
      </nav>
    </header>
    <div className={styles.page}>
      {identity ? <HistoryView key={owner ? "account:" + owner : "guest"} owner={owner}/> : <p role="status">Checking account…</p>}
    </div>
  </main>;
}

function HistoryView({ owner }: { owner: string | null }) {
  const [data, setData] = useState<History>();
  const [error, setError] = useState(false);
  const [sync, setSync] = useState("");
  useEffect(() => {
    const repository = browserPractice(owner);
    let stopped = false, sequence = 0;
    let cloud: ReturnType<typeof synchronize> | undefined;
    async function load() {
      const token = ++sequence;
      try {
        const library = await repository.open();
        if (stopped || token !== sequence) return;
        const sessions = library?.sessions ?? [];
        await Promise.all(sessions.map(async s => {
          if (s.count !== s.solves.length) s.solves = await repository.history(s);
        }));
        if (stopped || token !== sequence) return;
        setData({ active: sessions.find(s => s.id === library?.activeId)?.puzzle ?? "333", sessions: sessions.map(header),
          rows: prepare(sessions.flatMap(s => s.solves)) });
        setError(false);
        if (owner && repository.cloud && !cloud) cloud = synchronize(owner, repository.cloud, load, setSync);
      } catch {
        if (!stopped && token === sequence) setError(true);
      } finally { if (stopped) repository.close(); }
    }
    void load();
    const refresh = () => { if (!cloud) void load(); };
    window.addEventListener("focus", refresh);
    return () => {
      stopped = true;
      setData(undefined);
      cloud?.stop();
      repository.close();
      window.removeEventListener("focus", refresh);
    };
  }, [owner]);
  if (error) return <p role="alert">Could not read local history. <button onClick={() => location.reload()}>Try again</button></p>;
  if (!data) return <p role="status">Reading local history…</p>;
  return <Report data={data} owner={owner} sync={sync}/>;
}

function download(rows: Attempt[], sessions: Header[]) {
  const groups = new Map(sessions.map(session => [session.id, { ...session, solves: [] as Attempt[] }]));
  for (const row of rows) groups.get(row.sessionId)?.solves.push(row);
  const csv = historyCsv({ sessions: [...groups.values()] });
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  link.download = "filtered-solves.csv";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}

function targetFor(key: string, puzzle: Puzzle) {
  try {
    const saved = Number(localStorage.getItem(key));
    if (saved > 0 && saved <= 86400) return saved;
  } catch {}
  return ({ "222": 5, "333": 20, "444": 60, "555": 120, "666": 240, "777": 360, pyram: 10, skewb: 10, clock: 15, sq1: 30, minx: 120 })[puzzle];
}

function Report({ data, owner, sync }: { data: History; owner: string | null; sync: string }) {
  const [puzzle, setPuzzle] = useState(data.active);
  const [session, setSession] = useState("");
  const [method, setMethod] = useState("");
  const [penalty, setPenalty] = useState("");
  const [range, setRange] = useState("all");
  const [today, setToday] = useState(() => localDay(new Date()));
  const [from, setFrom] = useState(dayLabel(today - 29)), [to, setTo] = useState(dayLabel(today));
  useEffect(() => {
    const tick = setInterval(() => setToday(localDay(new Date())), 60000);
    return () => clearInterval(tick);
  }, []);
  const key = "cuber_vision.target." + (owner ? "user." + owner : "guest") + ".";
  const [target, setTarget] = useState(() => targetFor(key + puzzle, puzzle));
  const [failed, setFailed] = useState(false);
  const sessions = useMemo(() => data.sessions.filter(s => s.puzzle === puzzle), [data, puzzle]);
  const all = useMemo(() => data.rows.filter(s => s.puzzle === puzzle), [data, puzzle]);
  const lifetime = useMemo(() => describe(all, true), [all]);
  const pool = useMemo(() => select(all, { puzzle, session, method, penalty }), [all, puzzle, session, method, penalty]);
  const period = useMemo(() => {
    if (range === "custom") return { start: Date.parse(from) / 86400000, end: Date.parse(to) / 86400000 };
    if (range === "all") return { start: pool[0]?.day ?? today, end: pool.at(-1)?.day ?? today };
    return { start: today - Number(range) + 1, end: today };
  }, [range, from, to, today, pool]);
  const rows = useMemo(() => within(pool, period), [pool, period]);
  const summary = useMemo(() => rows.length === all.length ? lifetime : describe(rows, true), [rows, all, lifetime]);
  const practice = useMemo(() => activity(rows, today), [rows, today]);
  const goal = useMemo(() => achievement(rows, Math.round(target * 1000)), [rows, target]);
  function save(value: number) {
    setTarget(value);
    try { localStorage.setItem(key + puzzle, String(value)); setFailed(false); }
    catch { setFailed(true); }
  }
  return <>
    <div className={styles.heading}>
      <div><h1>Solve analytics</h1><small>{owner ? "Account history" : "Guest history"} · {sync || "Saved in this browser"}</small></div>
      <button disabled={!rows.length} onClick={() => download(rows, sessions)}>Export filtered CSV</button>
    </div>
    <div className={styles.filters}>
      <label>Puzzle<select value={puzzle} onChange={e => {
        const next = e.target.value as Puzzle;
        setPuzzle(next); setSession(""); setTarget(targetFor(key + next, next)); setFailed(false);
      }}>{Object.entries(events).map(([id, label]) => <option value={id} key={id}>{label}</option>)}</select></label>
      <label>Session<select value={session} onChange={e => setSession(e.target.value)}>
        <option value="">All sessions</option>
        {session && !sessions.some(s => s.id === session) && <option value={session}>Unavailable session</option>}
        {sessions.map(s => <option key={s.id} value={s.id}>{s.name} ({s.count})</option>)}
      </select></label>
      <label>Date range<select value={range} onChange={e => setRange(e.target.value)}>
        <option value="all">All time</option>
        {[7,30,90].map(n => <option key={n} value={n}>Last {n} days</option>)}
        <option value="custom">Custom dates</option>
      </select></label>
      <label>Timing method<select value={method} onChange={e => setMethod(e.target.value)}>
        <option value="">Both methods</option><option value="keyboard">Keyboard</option><option value="camera">Camera</option>
      </select></label>
      <label>Penalty<select value={penalty} onChange={e => setPenalty(e.target.value)}>
        <option value="">All attempts</option><option value="none">No penalty</option><option>+2</option><option>DNF</option>
      </select></label>
      {range === "custom" && <>
        <label>From<input type="date" value={from} onChange={e => setFrom(e.target.value)}/></label>
        <label>Through<input type="date" value={to} onChange={e => setTo(e.target.value)}/></label>
      </>}
    </div>
    {!(period.start <= period.end) ? <p role="alert">Choose a start date on or before the end date.</p> :
      !rows.length ? <section className={styles.empty}>
        <h2>{data.rows.length ? "No attempts match these filters" : "No solves recorded yet"}</h2>
        <p>{data.rows.length ? "Try another puzzle, session or date range." : "Complete a solve to see your times, records and practice activity."}</p>
        <Link href="/" replace className="action">Go to timer</Link>
      </section> : <>
      <dl className={styles.strip}>
        <div><dt>Attempts</dt><dd>{rows.length.toLocaleString()}</dd></div>
        <div><dt>Valid solves</dt><dd>{summary.valid.toLocaleString()}</dd></div>
        <div><dt>Best single</dt><dd>{seconds(summary.best)}</dd></div>
        <div><dt>Mean</dt><dd>{seconds(summary.mean)}</dd></div>
        <div><dt>Median</dt><dd>{seconds(summary.median)}</dd></div>
        <div><dt>Current Ao5</dt><dd>{seconds(summary.averages[1].current)}</dd></div>
      </dl>
      {rows.length < 5 && <p>{5 - rows.length} more {rows.length === 4 ? "attempt" : "attempts"} needed for Ao5. Longer averages require the full window.</p>}
      <div className={styles.grid}>
        <Progression rows={rows} summary={summary}/>
        <Records rows={rows} summary={summary} lifetime={lifetime} all={all}/>
        <Distribution summary={summary}/>
        <section>
          <h2>Consistency <small>{summary.valid} valid solves</small></h2>
          <dl className={styles.metrics}>
            <div><dt>Standard deviation</dt><dd>{seconds(summary.deviation)}</dd></div>
            <div><dt>Interquartile range</dt><dd>{seconds(summary.iqr)}</dd></div>
            <div><dt>Coefficient of variation</dt><dd>{percent(summary.variation)}</dd></div>
            <div><dt>Valid rate</dt><dd>{percent(summary.validRate)}</dd></div>
            <div><dt>Min / max</dt><dd>{seconds(summary.best ?? undefined)} / {seconds(summary.worst)}</dd></div>
            <div><dt>DNF / +2</dt><dd>{summary.dnfs} / {summary.plus}</dd></div>
          </dl>
          <dl className={styles.quantiles}>{[summary.p10, summary.p25, summary.median, summary.p75, summary.p90].map((value,i) =>
            <div key={i}><dt>P{[10,25,50,75,90][i]}</dt><dd>{seconds(value)}</dd></div>)}</dl>
          <details><summary>Reading the spread</summary><p>SD measures variation around the mean. IQR spans the middle half (P75 − P25). Variation divides SD by mean. Lower spread means more consistent times. Compare median separately for speed. Valid rate excludes DNFs from successes.</p></details>
        </section>
        <Calendar key={period.start + ":" + period.end} data={practice} start={period.start} end={period.end}/>
        <section>
          <h2>Practice volume</h2>
          <dl className={styles.metrics}>
            <div><dt>Active days</dt><dd>{practice.days.size}</dd></div>
            <div><dt>Attempts / active day</dt><dd>{practice.average?.toFixed(1)}</dd></div>
            <div><dt>Current streak</dt><dd>{practice.current} days</dd></div>
            <div><dt>Longest streak</dt><dd>{practice.longest} days</dd></div>
            <div><dt>Recorded solving time</dt><dd>{practice.elapsed === undefined ? "—" : (practice.elapsed / 60_000).toFixed(2) + " min"}</dd></div>
          </dl>
          <p>Raw timing only, including timed DNFs. Excludes inspection, scrambling and breaks. Current streak ends today or yesterday.</p>
        </section>
        <Comparison key={puzzle} rows={rows} pool={pool} period={period} sessions={sessions} target={Math.round(target * 1000)}/>
        <section>
          <h2>Sub-{target} <small>{events[puzzle]} target</small></h2>
          <form className={styles.controls} key={key + puzzle + target} onSubmit={e => {
            e.preventDefault();
            save(Number(new FormData(e.currentTarget).get("target")));
          }}>
            <label>Target in seconds<input name="target" type="number" min=".001" max="86400" step=".001" required defaultValue={target}/></label>
            <button>Set target</button>
          </form>
          {puzzle === "333" && <div className={styles.controls}>{[10,15,20,30].map(n =>
            <button key={n} aria-pressed={target === n} onClick={() => save(n)}>Sub-{n}</button>)}</div>}
          {failed && <p role="alert">Target could not be saved on this device.</p>}
          <progress max={rows.length} value={goal.hits} aria-label="Target achievement"/>
          <dl className={styles.metrics}>
            <div><dt>Under target</dt><dd>{goal.hits} / {rows.length} · {percent(goal.rate)}</dd></div>
            <div><dt>Current run</dt><dd>{goal.current} attempts</dd></div>
            <div><dt>Longest run</dt><dd>{goal.longest} attempts</dd></div>
          </dl>
          <p>Effective time must be strictly below the target. A DNF breaks the run. Targets stay on this device.</p>
        </section>
      </div>
    </>}
  </>;
}
