import { useMemo, useState, useSyncExternalStore } from "react";
import { labels, maxBytes, parseTrial, scenarios, timedHolds, type Mark, type Trial, type createTrialRecorder } from "../vision/trial";
import { measurements, reliability, replayTiming, score } from "../vision/benchmark";
import type { Tuning } from "../vision/virtual-sensor";
import type { EventSettings } from "../timer/palm-events";
import { sensors } from "./geometry";

function number(value?: number | null) {
  return value == null ? "—" : value.toFixed(1);
}

function timeline(marks: Mark[]) {
  let start: number | undefined;
  return marks.filter(m => m.kind !== "paint").slice(0, 30).map(m => {
    const event = m.evidence ?? m.at;
    if (m.phase === "running") start = event;
    const delay = m.confirmed != null ? " +" + number(m.confirmed - event) + " ms confirmation" : "";
    const duration = m.phase === "stopped" && start != null ? " · solve " + number(event - start) + " ms" : "";
    return number(event) + " ms " + m.phase + delay + duration + (m.reason ? " · " + m.reason : "");
  }).join(", ") || "idle";
}

function comparison(trial: Trial, settings: Tuning, cameraHold: number, tuning: EventSettings) {
  const { rows, marks, accepted, rejected, starts, arrivals } = replayTiming(trial, settings, cameraHold, tuning);
  const changes = sensors.map(sensor => {
    const side = rows.filter(row => row.sensor === sensor);
    return sensor + " · " + side.filter(row => row.original !== row.stable).length + " changed samples · " +
      side.filter((row, i) => row.stable !== side[i - 1]?.stable).slice(0, 12).map(row => Math.round(row.time) + " ms " + row.stable).join(", ");
  });
  const summary = trial.label + " · " + changes.join(" / ");
  if (!rows.some(row => row.placement)) return summary + " · Timer replay needs posture data";
  const original = trial.rows.filter(r => r.timing);
  const before = original.filter(r => r.timing?.issue === "").length;
  const startCount = original.filter(r => r.timing?.leftCandidate === r.time || r.timing?.rightCandidate === r.time).length;
  const arrivalCount = original.filter(r => r.timing?.arrival === r.time).length;
  const outcomes = (events: Mark[]) => Object.entries(score(trial.label, events)).filter(([k, v]) => v && /Missed|False|Duplicate|Interrupted/.test(k)).map(([k]) => k).join(", ") || "none";
  return summary + " · Recorded → replayed · eligible frames " + before + " → " + accepted + " · rejected " +
    (original.length - before) + " → " + rejected + " · start candidates " + startCount + " → " + starts +
    " · arrival candidates " + arrivalCount + " → " + arrivals + " · Timer replay · " + timeline(marks) +
    (trial.verified && trial.marks ? " · Failures " + outcomes(trial.marks) + " → " + outcomes(marks) : "");
}

function PerformanceReport({ data }: { data: Trial }) {
  const metrics = useMemo(() => measurements(data), [data]);
  return <details>
    <summary>Recorded performance and timeline</summary>
    <p>Requested {data.requested ?? "—"} · {data.width} × {data.height} · FPS negotiated / delivered / processed · {number(metrics.negotiated)} / {number(metrics.delivered)} / {number(metrics.processed)}</p>
    <p>Skipped callbacks {metrics.skipped ?? "—"} · gaps over 250 ms {metrics.gaps ?? "—"}</p>
    <p>Milliseconds · count / mean / median / min / max / p95 / SD</p>
    {Object.entries(metrics.distributions).map(([key, s]) => <p key={key}>{key} · {s ? [s.count, ...[s.mean, s.median, s.min, s.max, s.p95, s.sd].map(number)].join(" / ") : "—"}</p>)}
    <p>Recorded · {timeline(data.marks ?? [])}</p>
    <p>Paint callbacks approximate presentation. Camera exposure and physical contact times are unknown.</p>
  </details>;
}

type Entry = { label: string; verified: true; marks: Mark[] };

export function TrialControls({ trial, settings, available, cameraHold, timing }: {
  timing: EventSettings;
  cameraHold: number;
  trial: ReturnType<typeof createTrialRecorder>; settings: Tuning; available: boolean;
}) {
  const status = useSyncExternalStore(trial.subscribe, trial.snapshot, trial.snapshot);
  const [label, setLabel] = useState(labels[0]);
  const [report, setReport] = useState("");
  const [entries, setEntries] = useState<Entry[]>([]);
  const results = useMemo(() => reliability(entries), [entries]);
  const busy = status === "Recording" || status.startsWith("Starting");
  const data = status === "Ready" ? trial.data() : null;
  function verify() {
    if (!data?.marks || !trial.verify()) return;
    const entry: Entry = { label: data.label, verified: true, marks: data.marks.filter(m => m.kind !== "paint") };
    setEntries(previous => [...previous.slice(-99), entry]);
  }
  function download() {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([JSON.stringify(data)], { type: "application/json" }));
    link.download = "sensor-trial.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
  function replay(json: string) {
    try {
      const source = parseTrial(json);
      setReport(comparison(source, settings, cameraHold, timing) + (source.marks ? " · Recorded · " + timeline(source.marks) : ""));
    } catch { setReport("Invalid or unsupported trial."); }
  }
  return <>
    {busy && <strong role="status">{status} · local sensor trial</strong>}
    <details>
      <summary>Record or replay a trial</summary>
      <p>Local features only. Calibrate flat hands for scoring. Start with hands away. {timedHolds.includes(label) ? "Hold the test pose until recording ends automatically at 10 s." : "Stop after the action. Sensor clips last up to 30 s, solve trials up to 120 s."}</p>
      <label>Trial label <select value={label} disabled={busy} onChange={event => setLabel(event.target.value)}>
        {labels.map(name => <option key={name}>{name}</option>)}
      </select></label>
      {busy ? <button type="button" onClick={trial.stop}>Stop trial</button> :
        data ? <>
          <button type="button" onClick={download}>Export JSON</button>
          <button type="button" onClick={() => replay(JSON.stringify(data))}>Replay with current settings</button>
          <button type="button" onClick={() => { trial.discard(); setReport(""); }}>Discard trial</button>
          <PerformanceReport data={data} />
          {data.truncated ? <p>Recording limit reached · excluded from scoring</p> :
            data.calibrated && scenarios.includes(data.label) && data.rows.every(r => r.sensor === "right" || r.timing) && !data.verified ?
              <button type="button" onClick={verify}>Confirm hardware action · {data.label}</button> :
              <span>{data.verified ? "Manually labeled" : "Unlabeled"}</span>}
        </> : <button type="button" disabled={!available} onClick={() => { setReport(""); trial.begin(performance.now(), label); }}>Start trial</button>}
      <label>Replay local JSON <input type="file" accept=".json" style={{ maxWidth: "100%" }} onChange={async event => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (!file) return;
        try {
          if (file.size > maxBytes) throw Error();
          replay(await file.text());
        } catch { setReport("Cannot read this trial."); }
      }} /></label>
      <p>Replay uses fixed assigned features. Imported and synthetic trials stay outside the live benchmark.</p>
      {report && <p role="status">{report}</p>}
      <details>
        <summary>Hardware benchmark · {results.count} labeled trials</summary>
        <p>Confirm the physical action even if timing failed. Discard incomplete attempts. Counts use applicable trials from the latest 100 confirmations.</p>
        {[...results.results].map(([key, value]) => <p key={key}>{key} · {value.hits} / {value.total}</p>)}
        {entries.slice(-5).reverse().map((entry, i) => <p key={i}>{entry.label} · {timeline(entry.marks)}</p>)}
        <button type="button" disabled={busy} onClick={() => { setEntries([]); setReport(""); trial.discard(); }}>Clear benchmark and trial</button>
      </details>
    </details>
  </>;
}
