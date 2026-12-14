import { useState, useSyncExternalStore } from "react";
import { labels, replayTrial, type createTrialRecorder } from "../vision/trial";
import type { Tuning } from "../vision/virtual-sensor";
import type { EventSettings } from "../timer/palm-events";
import { camera, initialTimer, type Pair } from "../timer/engine";
import { sensors } from "./geometry";

function replayTiming(rows: ReturnType<typeof replayTrial>, cameraHold: number, tuning: EventSettings) {
  let timer = initialTimer();
  const events: string[] = [];
  const pair: Partial<Pair> = {};
  for (const { time, age, placement, sensor, decision, fresh, aspect, feature } of rows) {
    pair[sensor] = {
      raw: decision?.raw ?? "unknown", stable: decision?.stable ?? "unknown", phase: decision?.phase,
      fresh, placement, motion: decision?.motion, feature: feature ?? undefined, observedAtMs: time, evidenceAtMs: decision?.evidenceAtMs ?? null, confirmedAtMs: decision?.confirmedAtMs ?? null,
    };
    if (sensor !== "right" || pair.left?.observedAtMs !== time) continue;
    const next = camera(timer, { left: pair.left, right: pair.right! }, "standard", time, time + age, cameraHold, aspect, tuning);
    if (next.phase !== timer.phase) {
      const event = next.phase === "running" ? next.start : next.phase === "stopped" ? next.stop : null;
      events.push(Math.round(event?.evidence ?? time) + " ms " + next.phase + (event ? " (confirmed " + Math.round(event.confirmed) + " ms)" : next.reason ? " (" + next.reason + ")" : ""));
    }
    timer = next;
  }
  if (!rows.some(row => row.placement)) return " · Timer replay needs a trial with posture data";
  return " · Timer replay · " + (events.slice(0, 12).join(", ") || "idle");
}

export function TrialControls({ trial, settings, available, cameraHold, timing }: {
  timing: EventSettings;
  cameraHold: number;
  trial: ReturnType<typeof createTrialRecorder>; settings: Tuning; available: boolean;
}) {
  const status = useSyncExternalStore(trial.subscribe, trial.snapshot, trial.snapshot);
  const [label, setLabel] = useState(labels[0]);
  const [report, setReport] = useState("");
  const busy = status === "Recording" || status.startsWith("Starting");
  function download() {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([JSON.stringify(trial.data())], { type: "application/json" }));
    link.download = "sensor-trial.json";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
  function replay(json: string) {
    try {
      const rows = replayTrial(json, settings);
      setReport(rows[0].label + " · " + sensors.map(sensor => {
        const side = rows.filter(row => row.sensor === sensor);
        const changes = side.filter((row, i) => row.stable !== side[i - 1]?.stable);
        return sensor + " · " + side.filter(row => row.original !== row.stable).length + " changed samples · " +
          changes.slice(0, 12).map(row => Math.round(row.time) + " ms " + row.stable).join(", ") + (changes.length > 12 ? " …" : "");
      }).join(" / ") + replayTiming(rows, cameraHold, timing));
    } catch { setReport("Invalid or unsupported trial."); }
  }
  return <>
    {busy && <strong role="status">{status} · local sensor trial</strong>}
    <details>
      <summary>Record or replay a trial</summary>
      <p>Local numerical features only. Choose one action per trial. Recording stops after 30 seconds or when settings change.</p>
      <label>Trial label <select value={label} disabled={busy} onChange={event => setLabel(event.target.value)}>
        {labels.map(name => <option key={name}>{name}</option>)}
      </select></label>
      {busy ? <button type="button" onClick={trial.stop}>Stop trial</button> :
        status === "Ready" ? <>
          <button type="button" onClick={download}>Export JSON</button>
          <button type="button" onClick={() => replay(JSON.stringify(trial.data()))}>Replay with current settings</button>
          <button type="button" onClick={() => { trial.discard(); setReport(""); }}>Discard trial</button>
        </> : <button type="button" disabled={!available} onClick={() => { setReport(""); trial.begin(performance.now(), label); }}>Start trial</button>}
      <label>Replay local JSON <input type="file" accept=".json" style={{ maxWidth: "100%" }} onChange={async event => {
        const file = event.target.files?.[0];
        event.target.value = "";
        if (!file) return;
        try {
          if (file.size > 3000000) throw Error();
          replay(await file.text());
        } catch { setReport("Cannot read this trial."); }
      }} /></label>
      {report && <p role="status">{report}</p>}
    </details>
  </>;
}
