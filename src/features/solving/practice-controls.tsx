import { storageMessage } from "./data-settings";
import Link from "next/link";
import { Icon } from "./icon";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { effective, events, type Practice, type Puzzle, type Result } from "../solves/practice";
import { chronological, statistics } from "../solves/statistics";
import { formatTime } from "../timer/engine";
import styles from "./solving-workspace.module.css";

type Book = ReturnType<Practice["snapshot"]>;
type Props = { practice: Practice; book: Book };
const puzzles = {
  "222": "2x2x2", "333": "3x3x3", "444": "4x4x4", "555": "5x5x5", "666": "6x6x6", "777": "7x7x7",
  minx: "megaminx", pyram: "pyraminx", skewb: "skewb", sq1: "square1", clock: "clock",
} as const;

function Diagram({ current }: { current: NonNullable<Book["current"]> }) {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const container = host.current!;
    let active = true;
    void import("cubing/twisty").then(({ TwistyPlayer }) => {
      if (!active) return;
      const player = new TwistyPlayer({ puzzle: puzzles[current.puzzle], experimentalSetupAlg: current.text,
        visualization: "2D", controlPanel: "none", background: "none", viewerLink: "none", experimentalDragInput: "none" });
      player.style.width = "100%";
      player.style.height = "100%";
      container.replaceChildren(player);
    }).catch(() => { if (active) container.textContent = "Diagram unavailable"; });
    return () => { active = false; container.replaceChildren(); };
  }, [current]);
  return <div ref={host} role="img" aria-label={events[current.puzzle] + " scramble diagram"} className={styles.diagram}>Drawing…</div>;
}

function SessionEditor({ practice, book }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [name, setName] = useState(book.active.name);
  function close() { dialog.current?.close(); }
  return <>
    <button disabled={book.locked} onClick={() => { setName(book.active.name); dialog.current?.showModal(); }} title="Manage sessions" aria-label="Manage"><Icon name="edit" /></button>
    <dialog ref={dialog} className={styles.editor} aria-label="Manage sessions">
      <h2>{events[book.active.puzzle]} sessions</h2>
      <p>{storageMessage(book)}</p>
      <label>Session name<input maxLength={60} value={name} onChange={e => setName(e.target.value)} /></label>
      <button disabled={book.locked || !name.trim()} onClick={() => { practice.rename(name); close(); }}>Rename</button>
      <button disabled={book.locked || !name.trim()} onClick={() => { practice.create(name); close(); }}>Create session</button>
      <button disabled={book.locked} onClick={() => {
        if (window.confirm("Delete “" + book.active.name + "” and its " + book.active.solves.length + " solves?")) {
          practice.deleteSession();
          close();
        }
      }}>Delete session</button>
      <button onClick={close}>Close</button>
    </dialog>
  </>;
}

export function PracticeControls({ practice, book, show, setShow, settings, openSettings, account, switching }: Props & {
  switching: boolean; account: ReactNode; show: boolean; setShow: (value: boolean) => void; settings: boolean; openSettings: () => void;
}) {
  const [copied, setCopied] = useState("");
  const { current, locked, active } = book;
  async function copy() {
    if (!current) return;
    try { await navigator.clipboard.writeText(current.text); setCopied("Copied"); }
    catch { setCopied("Select text to copy"); }
    setTimeout(() => setCopied(""), 1800);
  }
  return <>
    <header className="app-header-inner">
      <nav aria-label="Main navigation">
        <Link className="wordmark" href="/" aria-current="page" aria-label="Workspace" onClick={e => { e.preventDefault(); document.getElementById("workspace")?.focus(); }}>
          <svg width="30" height="32" viewBox="0 0 30 32" fill="currentColor" aria-hidden="true">
            <path d="m15 1 13 7-13 7L2 8zM1 10l13 7v14L1 24zM16 17l13-7v14l-13 7z"/>
            <path d="m8 4 14 8v15M22 4 8 12v15M1 17l14 7 14-7" stroke="var(--background)" strokeWidth="1.6" fill="none"/>
          </svg>Cuber Vision
        </Link>
      </nav>
    {!switching && <div className={styles.selection}>
      <select aria-label="Puzzle" value={active.puzzle} disabled={locked} onChange={e => practice.puzzle(e.target.value as Puzzle)}>
        {Object.entries(events).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select>
      <select aria-label="Practice session" value={active.id} disabled={locked} onChange={e => practice.select(e.target.value)}>
        {book.loading ? <option value={active.id}>Loading…</option> : book.sessions.map(s => <option key={s.id} value={s.id}>{s.name} · {events[s.puzzle]} ({s.count})</option>)}
      </select>
      <SessionEditor key={active.id} practice={practice} book={book} />
    </div>}
      <button id="workspace-settings" aria-expanded={settings} aria-controls="preferences" onClick={openSettings} className={styles.settingsLink}><Icon name="settings" /> Settings</button>
      {account}
    </header>
    {!switching && <div className={styles.context}>
    <h1 className="sr-only">Solving workspace</h1>
    <div className={styles.scramble}>
      <span className={styles.kicker}><Icon name="shuffle" /> Scramble</span>
      <p data-scramble aria-live="polite">{book.loading ? "Loading practice…" : current?.text ?? (book.error ? "Scramble unavailable" : "Generating scramble…")}</p>
      <div className={styles.tools}>
        <button disabled={locked || !book.previous} title="Previous scramble" aria-label="Previous" onClick={practice.previous}><Icon name="previous"/></button>
        <button disabled={!current} title="Copy scramble" aria-label={copied || "Copy"} onClick={copy}>{copied || <Icon name="copy"/>}</button>
        <button disabled={locked || (!current && !book.error)} title="New scramble" onClick={practice.next}><Icon name="next"/><span>{book.error ? "Retry scramble" : "New scramble"}</span></button>
        <button disabled={!current} aria-pressed={show} onClick={() => setShow(!show)} title="Scramble diagram"><Icon name="cube"/><span className="sr-only">{show ? "Hide diagram" : "Diagram"}</span></button>
      </div>
    </div>
    {show && current && <Diagram current={current} />}
  </div>}</>;
}

function display(value?: number | null) {
  return value === undefined ? "—" : value === null ? "DNF" : formatTime(value);
}

function result(solve: Result) {
  return display(effective(solve)) + (solve.penalty === "+2" ? " (+2)" : "");
}

export function SessionHistory({ practice, book, busy }: Props & { busy: boolean }) {
  const solves = useMemo(() => book.active.solves.slice().sort(chronological), [book.active.solves]);
  const stats = useMemo(() => statistics(solves), [solves]);
  const latest = solves.at(-1);
  const [offset, setOffset] = useState(0);
  const page = Math.min(offset, Math.max(0, Math.floor((solves.length - 1) / 20) * 20));
  const end = solves.length - page;
  if (book.loading) return <section className={styles.statistics} role="status">Loading practice…</section>;
  return <section className={styles.statistics} aria-labelledby="statistics-heading">
    <div className={styles.totals}>
      <div><h2 id="statistics-heading">Session statistics</h2><span>{solves.length} {solves.length === 1 ? "solve" : "solves"}</span></div>
      <div><span>Latest</span><b>{latest ? result(latest) : "—"}</b></div>
      <div><span>Best</span><b>{display(stats.best)}</b></div>
      <div><span>Mean</span><b>{display(stats.mean)}</b></div>
      {stats.averages.slice(1, 3).map(a => <div key={a.size}><span>Ao{a.size}</span><b>{display(a.current)}</b></div>)}
    </div>
    <p className="sr-only">{latest ? "Latest · " + result(latest) + " · " + latest.method : "No recorded time"}</p>
    {stats.records.length > 0 && <strong role="status">Session best · {stats.records.join(", ")}</strong>}
    <details className={styles.history} onToggle={event => {
      if (event.currentTarget.open) event.currentTarget.scrollIntoView({ block: "nearest" });
    }}>
      <summary className="action"><Icon name="history" />History &amp; averages</summary>
      <div className={styles.results}>
        <div>
          <p>{stats.count} attempts · {stats.valid} valid · {stats.dnfs} DNF ({stats.dnfRate === undefined ? "—" : (stats.dnfRate * 100).toFixed(1) + "%"})</p>
          <p>Mean {display(stats.mean)} · SD {display(stats.deviation)} · Worst {display(stats.worst)}</p>
          <table><thead><tr><th>Result</th><th>Current</th><th>Best</th></tr></thead>
            <tbody><tr><th>Single</th><td>{display(stats.latest)}</td><td>{display(stats.best)}</td></tr>
              {stats.averages.map(a => <tr key={a.size}><th>{a.size === 3 ? "Mo3" : "Ao" + a.size}</th><td>{display(a.current)}</td><td>{display(a.best)}</td></tr>)}
            </tbody>
          </table>
        </div>
        <div>
          {!solves.length && <p>No solves in this session yet.</p>}
          {book.undo && <button disabled={book.locked} onClick={practice.restore}>Undo deletion</button>}
          {solves.slice(Math.max(0, end - 20), end).reverse().map((s, i) => <details key={s.id}>
            <summary>#{end - i} · {result(s)} · {s.method} · {new Date(s.completedAt).toLocaleTimeString()}</summary>
            <p>{s.scramble}</p>
            <p>Raw {s.rawMs === null ? "—" : s.rawMs + " ms"} · {s.detection ?? "manual"} · {s.inspectionMs === null ? "No inspection" : "Inspection " + s.inspectionMs + " ms · " + s.inspectionPenalty}</p>
            {s.rawMs !== null && (["none", "+2", "DNF"] as const).map(p => <button key={p} disabled={book.locked} aria-pressed={p === s.penalty}
              onClick={() => practice.penalize(s.id, p)}>{p === "none" ? "No penalty" : p}</button>)}
            <button disabled={book.locked} onClick={() => practice.remove(s.id)}>Delete solve</button>
          </details>)}
          {end > 20 && <button onClick={() => setOffset(page + 20)}>Older</button>}
          {page > 0 && <button onClick={() => setOffset(page - 20)}>Newer</button>}
        </div>
      </div>
    </details>
    {busy || book.locked || book.storage !== "local"
      ? <span aria-disabled="true" className={styles.inactive}>Analytics</span>
      : <Link className="action" href="/analytics" replace>Analytics</Link>}
    <small>{storageMessage(book)}</small>
  </section>;
}
