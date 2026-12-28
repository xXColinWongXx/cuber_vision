import { useEffect, useRef, useState } from "react";
import { thresholds } from "../vision/placement-diagnostics";
import { createPortal } from "react-dom";
import { anatomy, areaOptions, placementIssue, tiltLimit } from "../vision/placement";
import { useCaptureAudio } from "./use-capture-audio";
import type { CalibrationState, createCalibrationController } from "./calibration-controller";
import { sensors, type Region } from "./geometry";
import styles from "./calibration.module.css";

import type { SensorSettings } from "./sensor-settings";
import { TrialControls } from "./trial-controls";
import type { createTrialRecorder } from "../vision/trial";
import { virtualLimits, presets, type Sensitivity } from "../vision/virtual-sensor";
import { compareReferences } from "../vision/contact";
import { delay, type Snapshot } from "../vision/use-contact";

import type { EventSettings } from "../timer/palm-events";

type Props = {
  timing: EventSettings;
  cameraHold: number;
  trial: ReturnType<typeof createTrialRecorder>;
  polygon: boolean;
  onPolygon: (visible: boolean) => void;
  onSettings: (settings: Partial<SensorSettings>) => void;
  onSetup: () => void;
  cameraChanged: boolean;
  contact: Snapshot | null;
  advanced: HTMLDivElement | null; locked: boolean;
  state: CalibrationState;
  controller: ReturnType<typeof createCalibrationController>;
  cameraReady: boolean;
  onDelete: () => void;
};
const instructions = {
  setup: "Position the camera securely so the surface, both hands and movement toward the cube stay visible. Keep the camera fixed after saving.",
  regions: "Drag and resize the sensor regions to match your resting positions, or use the percentage fields below. Labels identify sensors, not anatomical handedness.",
  rest: "Rest both hands on the solving surface, one in each sensor. Start preparation, then hold still when recording begins.",
  hover: "Lift both hands slightly above their resting positions, remaining within the sensor regions. Start preparation, then hold still when recording begins. Height and physical contact are not measured.",
  release: "Begin with both hands resting in their sensors. Start preparation, settle both hands, then move toward the cube when MOVE NOW appears.",
  review: "Review the captured references before saving. These are your labeled poses, not verified surface contact.",
};
const titles = { setup: "Camera setup", regions: "Adjust sensors", rest: "Resting reference", hover: "Hovering reference", release: "Release movement", review: "Review calibration" };
export function CalibrationControls({ advanced, locked, timing, cameraHold, trial, polygon, onPolygon, onSettings, onSetup, cameraChanged, contact, state, controller, cameraReady, onDelete }: Props) {
  const stage = state.stage;
  const { mode, sensitivity } = state.settings;
  const standard = mode === "standard";
  const active = standard ? "active" : "contact";
  const both = contact && sensors.every(sensor => contact.reading[sensor].stable === active);
  const audio = useCaptureAudio(state);
  const referenceStage = stage === "rest" || stage === "hover" || stage === "release";
  const profile = stage === "review" ? controller.profile() : stage === "idle" && !state.mismatch ? state.saved : null;
  if (stage === "flat") return null;
  return <section className={`${styles.controls} ${stage === "idle" ? styles.idle : ""}`} aria-labelledby="calibration-heading">
    <h3 id="calibration-heading" className="sr-only">{standard ? "Virtual sensors" : "Calibration"}</h3>
    {stage === "idle" && <label>Detection mode<select aria-label="Detection mode" value={mode} onChange={event => {
      if (locked && !window.confirm("Interrupt timing and change detection mode?")) return;
      onSettings({ mode: event.target.value as SensorSettings["mode"] });
    }}>
      <option value="standard">Standard</option>
      <option value="precision">Precision · experimental</option>
    </select></label>}
    {state.settingsMessage && <p role="status">{state.settingsMessage}</p>}
    {standard ? <>
      {cameraReady && stage === "idle" && <>
        <fieldset disabled={locked}><label>Release Sensitivity <select value={sensitivity} onChange={event => onSettings({ sensitivity: event.target.value as Sensitivity })}>
          {Object.keys(presets).map(key => <option key={key} value={key}>{key[0].toUpperCase() + key.slice(1)}</option>)}
        </select></label>
        {sensitivity !== "balanced" && <button type="button" onClick={() => onSettings({ sensitivity: "balanced" })}>Reset sensitivity</button>}
        <details>
          <summary>Placement and motion</summary>
          <label>Minimum palm area <select value={state.settings.placement ?? virtualLimits.placement} onChange={event => onSettings({ placement: Number(event.target.value) })}>
            {areaOptions.map(value => <option key={value} value={value}>{value * 100}%</option>)}
          </select></label>
          <label>Settling tolerance <select value={state.settings.tolerance ?? virtualLimits.tolerance} onChange={event => onSettings({ tolerance: Number(event.target.value) })}>
            {[0.08, 0.1, 0.12].map(value => <option key={value} value={value}>{value} palm widths</option>)}
          </select></label>
          <label><input type="checkbox" checked={polygon} onChange={event => onPolygon(event.target.checked)} /> Show palm polygons</label>
          <button type="button" onClick={() => onSettings({ sensitivity: "balanced", placement: undefined, tolerance: undefined })}>Reset detector</button>
        </details></fieldset>
        {cameraChanged && <p>Camera changed. Check sensor placement before use.</p>}
        <p>Still palms can activate while hovering.</p>

      </>}
    </> : <>
    {(stage === "idle" || state.storageMessage.includes("invalid")) && <p>{state.storageMessage}</p>}
    {state.mismatch && <p role="status">Camera configuration differs from the saved profile. Recalibrate before using these references.</p>}
    {profile && sensors.map(sensor => {
      const issue = compareReferences(profile.references.rest[sensor], profile.references.hover[sensor], profile.camera.height / profile.camera.width).issue;
      return issue && <p key={sensor}>{sensor === "left" ? "Left" : "Right"} sensor unavailable. {issue}</p>;
    })}
    </>}
    {cameraReady && stage === "idle" && (standard || profile) && <strong role="status" aria-label="Sensor test">
      {both ? standard ? "Both sensors active" : "Both sensors estimate contact" : sensors.map(sensor =>
        (sensor === "left" ? "Left " : "Right ") + (contact?.reading[sensor].stable ?? "unknown")).join(" · ")}
    </strong>}
    {advanced && createPortal(<>
      {standard && <TrialControls timing={timing} cameraHold={cameraHold} trial={trial} settings={state.settings} available={Boolean(!locked && contact && !contact.capturing && contact.stage !== "testing" && stage === "idle")} />}
      {contact && stage === "idle" && <Diagnostics contact={contact} sensitivity={sensitivity} />}
    </>, advanced)}
    {stage === "idle" ? <div className={styles.actions}>
      {standard ? <button disabled={!cameraReady || locked} onClick={onSetup}>Edit sensor positions</button> : <>
        {!cameraReady && <button disabled>Calibrate sensors</button>}
        {state.saved && <button disabled={locked} type="button" onClick={onDelete}>Delete saved calibration</button>}
      </>}
      <p>{standard ? "Standard uses a flat-hand reference. Repeat capture if you move your camera." : "Precision also requires rest, hover and release calibration."}</p>
    </div> : <>
      {stage !== "regions" && <h4>{titles[stage]}</h4>}
      {stage !== "regions" && <p>{instructions[stage]}</p>}
      {stage === "regions" && <>
        <details className={styles.numeric}><summary>Numeric sensor editing</summary><div className={styles.fields}>
          {sensors.map((sensor) => <fieldset key={sensor}>
            <legend>{sensor === "left" ? "Left sensor" : "Right sensor"}</legend>
            {([ ["x", "Horizontal"], ["y", "Vertical"], ["width", "Width"], ["height", "Height"] ] as [keyof Region, string][]).map(([key, label]) => <label key={key}>{label} %
              <input aria-label={`${sensor} sensor ${label.toLowerCase()} percent`} type="number" min={key === "x" || key === "y" ? 0 : 12} max="100" step="1" value={Number((state.regions[sensor][key] * 100).toFixed(1))} onChange={(event) => { if (event.target.value !== "") controller.setRegions({ ...state.regions, [sensor]: { ...state.regions[sensor], [key]: event.target.valueAsNumber / 100 } }); }} />
            </label>)}
          </fieldset>)}
        </div></details>

        <button type="button" onClick={controller.resetRegions}>Reset sensor regions</button>
      </>}
      {referenceStage && <>
        {!state.collecting && <p>{state.assignment}</p>}
        <div className={styles.captureSettings}>
          <label>Preparation <select aria-label="Preparation delay" value={state.preparationMs} disabled={state.collecting} onChange={(event) => controller.setPreparation(Number(event.target.value))}><option value={3000}>3 seconds</option><option value={5000}>5 seconds</option><option value={8000}>8 seconds</option></select></label>
          <label>Capture duration <select value={state.durationMs} disabled={state.collecting} onChange={(event) => controller.setDuration(Number(event.target.value))}><option value={1500}>1.5 seconds</option><option value={2500}>2.5 seconds</option><option value={4000}>4 seconds</option></select></label>
        </div>
        <label className={styles.audio}><input type="checkbox" checked={audio.enabled} onChange={(event) => void audio.enable(event.target.checked)} /> Audible cues</label>
        {audio.message && <p>{audio.message}</p>}
        {state.collecting ? <><p>{state.capturePhase === "preparing" ? `Preparation: ${state.countdown} seconds` : state.capturePhase === "waiting" ? "Waiting for placement" : state.capturePhase === "holding" ? "Establishing a stable resting position" : `${state.count} observations`}</p><button type="button" onClick={controller.stopCollection}>Cancel capture</button></> : <button type="button" className={state.references[stage] ? "" : "primary"} onClick={controller.collect}>{state.references[stage] ? "Repeat capture" : "Capture reference"}</button>}

      </>}
      {stage === "review" && <>
        <dl className={styles.review}>{(["rest", "hover", "release"] as const).map((kind) => <div key={kind}><dt>{titles[kind]}</dt><dd>{state.references[kind]?.count} observations · {((state.references[kind]?.durationMs ?? 0) / 1000).toFixed(1)} s</dd><button type="button" onClick={() => controller.repeat(kind)}>Repeat {kind}</button></div>)}</dl>
        <details><summary>Reference quality</summary><p>Position variation relative to palm width; lower values indicate a steadier pose.</p>{(["rest", "hover"] as const).map((kind) => <p key={kind}>{kind}: left {state.references[kind]?.left.stability.toFixed(3)}, right {state.references[kind]?.right.stability.toFixed(3)}</p>)}<p>Release displacement and velocity use palm widths and seconds, not physical distance.</p></details>
      </>}
      <div className={styles.actions}>
        {stage === "review" ? <button className="primary" disabled={!profile || sensors.some(key => compareReferences(profile.references.rest[key], profile.references.hover[key], profile.camera.height / profile.camera.width).issue)} onClick={() => profile && controller.flat(profile)}>Continue to flat hands</button> :
          !state.collecting && (!referenceStage || state.references[stage]) && <button className="primary" onClick={standard ? () => controller.flat() : controller.next} disabled={stage === "regions" && (!contact?.fit || !!state.message)}>Continue</button>}
      </div>
    </>}
    <p role="status" aria-label="Calibration status">{state.message}</p>
  </section>;
}

export function Diagnostics({ contact: live, sensitivity, stage }: { contact: Snapshot; sensitivity: Sensitivity; stage?: string }) {
  const [message, setMessage] = useState("");
  const [frozen, setFrozen] = useState<Snapshot | null>(null);
  const [fallback, setFallback] = useState("");
  const [pending, setPending] = useState(false);
  const latest = useRef(live);
  useEffect(() => { latest.current = live; }, [live]);
  useEffect(() => {
    if (!pending) return;
    const timeout = setTimeout(() => {
      setFrozen(latest.current);
      setPending(false);
    }, 3000);
    return () => clearTimeout(timeout);
  }, [pending]);
  const contact = frozen ?? live;
  const { diagnosis, transition } = contact;
  const data = () => JSON.stringify({ stage, diagnosis, transition, thresholds }, (_, value) =>
    typeof value === "number" ? Number(value.toFixed(4)) : value, 2);
  async function copy() {
    try {
      await navigator.clipboard.writeText(data());
      setFallback("");
      setMessage("Snapshot copied");
    } catch {
      setFallback(data());
      setMessage("Clipboard unavailable. Select the snapshot below.");
    }
  }
  const mode = contact.reading.left.mode;
  const standard = mode === "standard";
  return <details className={styles.diagnostics}>
      <summary>{standard ? "Virtual sensor diagnostics" : "Estimated contact diagnostics"}</summary>
      <button type="button" disabled={pending} onClick={() => {
        setMessage("");
        setFallback("");
        if (frozen) setFrozen(null);
        else setPending(true);
      }}>{frozen ? "Resume live readings" : pending ? "Freezing in 3 seconds…" : "Freeze in 3 seconds"}</button>
      <button type="button" disabled={pending} onClick={copy}>Copy diagnostic snapshot</button>
      {message && <span role="status">{message}</span>}
      {fallback && <textarea readOnly aria-label="Diagnostic snapshot" value={fallback}/>}
      <p>Stage · {stage} {diagnosis.stage} · {diagnosis.phase} · hold {diagnosis.holdMs} ms · frame to result {diagnosis.frameToResultMs.toFixed(1)} ms
        <br/>{diagnosis.setupReason || diagnosis.reason || diagnosis.readiness}
        <br/>Palm opposition {diagnosis.opposition?.toFixed(1) ?? "—"}° ≥ {anatomy.opposition}° during capture · {standard ? "drift ≤ settling tolerance" : "step ≤ " + thresholds.captureLimits.step + " widths"}
        <br/>Last transition · {transition?.stage} {transition?.phase} at {transition?.now.toFixed()} ms</p>
      <p>Mode · {mode} {standard && sensitivity}</p>
      {!contact.capturing && <p>Placement · {placementIssue(contact.reading, contact.reading.left.observedAtMs ?? -1, contact.now, diagnosis.phase === "running" ? diagnosis.left.minimumPercent / 100 : undefined) || "eligible pair"}</p>}
      {sensors.map(sensor => {
        const item = contact.reading[sensor], m = item.metrics, p = item.placement;
        const d = diagnosis[sensor];
        return <p key={sensor}>
          <strong>{sensor}</strong> · raw {item.raw} · stable {item.stable} · {item.phase} · {item.reason} · {item.fresh ? "fresh" : "stale or unavailable"} · {m ? "assigned" : "unassigned"}
          {item.candidates?.map(c => <span key={c.id}> · hand #{c.id} hull {(100 * c.area).toFixed(1)}% · centroid {c.inside ? "inside" : "outside"}</span>)}
          {p && item.feature ? <> · hand #{p.id} {p.label} · assignment {p.assigned ? "unique" : "invalid"}
            {" "}· centroid {p.inside ? "inside" : "outside"} · hull {(item.feature.area * 100).toFixed(1)}% ≥ {d.minimumPercent.toFixed()}%
            <br/>{d.space} · normal {d.normal?.map(n => n.toFixed(2)).join(", ")} · signed facing {p.facing.toFixed(2)} ≥ {anatomy.facing} · {p.extended}/4 extended ≥ {anatomy.fingers}
            {d.referenceFacing !== undefined && <> · reference facing {d.referenceFacing.toFixed(2)}</>}
            {p.fingers?.map((f, i) => <span key={i}><br/>{["Index","Middle","Ring","Little"][i]} · {f.extended ? "pass" : "check"}
              {" "}· MCP vs palm {f.mcp.toFixed()}° · PIP/DIP bend {f.pip.toFixed()}°/{f.dip.toFixed()}° · total {p.curls[i].toFixed()}° ≤ {anatomy.curl}°
              {" "}· reach {f.reach.toFixed(2)} ≥ {anatomy.reach} · forward {f.forward.toFixed(2)} ≥ {anatomy.forward}
              {" "}· |depth| {Math.abs(f.depth).toFixed(2)} ≤ {anatomy.depth}</span>)}
            <br/>Reference · {p.deviation === null ? "missing" : p.matched ? "matched hand" : "different hand"} · tilt {p.deviation?.toFixed(1) ?? "—"}° ≤ {tiltLimit}°
            {p.similarity && <> · depth error / tolerance {p.similarity.map(n => n.toFixed(2)).join(" / ")} ≤ 1</>}</> : " · no valid 3D assignment"}
          <br/>Handedness score {d.handednessScore?.toFixed(2) ?? "—"} ≥ {anatomy.handedness} · age limit {d.maxAgeMs} ms · step {d.step?.toFixed(3) ?? "—"}
          {d.capture && <><br/>Capture · {diagnosis.samples} samples ≥ {thresholds.captureLimits.samples} · rotation {d.capture.rotation.toFixed(1)}° ≤ {thresholds.captureLimits.rotation}°
            {d.tolerance && <> · drift {d.capture.drift.toFixed(3)} and peak {d.movementWindow?.toFixed(3)} ≤ {d.tolerance}</>}</>}
          <br/>Placement · {d.blocker || "eligible"} · {d.motion?.reason}
          {d.motion && <> · displacement {d.motion.displacement.toFixed(3)} or expansion {d.motion.expansion.toFixed(3)} ≥ {d.motion.required.toFixed(3)} · retreat {d.motion.retreat.toFixed(3)} ≥ {thresholds.motionLimits.retreat}</>}
          {item.separation !== null && <> · separation {item.separation.toFixed(2)}</>}
          {item.evidenceAtMs !== null && <> · evidence {Math.round(item.evidenceAtMs)} ms</>}
          {item.confirmedAtMs !== null && <> · confirmed {Math.round(item.confirmedAtMs)} ms</>}
          {item.observedAtMs !== null && <> · source {Math.round(item.observedAtMs)} ms · age {Math.round(contact.now - item.observedAtMs)} ms · {delay(item)}</>}
          {m && <> · center ({m.x.toFixed(3)}, {m.y.toFixed(3)}) · width {m.width.toFixed(3)} · angle {m.angle.toFixed(2)} rad · {standard ? "palm area" : "anchor overlap"} {(100 * m.overlap).toFixed(1)}% · speed {m.speed?.toFixed(1) ?? "—"} palms/s · {m.inside ? "inside" : "outside"}
            {item.motion && <>
              · coherent path {item.motion.coherent.toFixed(2)} · scale Δ {(100 * item.motion.scaleChange).toFixed(1)}% · direction {item.motion.direction?.toFixed(2) ?? "—"} rad · smoothed {item.motion.speed.toFixed(2)} palms/s · net {item.motion.net.toFixed(2)} · peak {item.motion.peak.toFixed(2)} · path {item.motion.path.toFixed(2)}
              · entry / retain {(100 * item.motion.entry).toFixed()}% / {(100 * item.motion.retain).toFixed()}% · settle ≤ {item.motion.tolerance} for {virtualLimits.dwell} ms
              · travel {item.motion.travel.toFixed(2)} / {item.motion.departure} palms · baseline {item.motion.baseline ? [item.motion.baseline.x, item.motion.baseline.y, item.motion.baseline.width].map(v => v.toFixed(3)).join(", ") : "unset"}
            </>}
            {m.rest !== undefined && <> · rest {m.rest.toFixed(2)} · hover {m.hover?.toFixed(2)} · enter ≤ {thresholds.contactDefaults.enter}, retain ≤ {thresholds.contactDefaults.hold}, margin ≥ {thresholds.contactDefaults.margin}</>}</>}
        </p>;
      })}
      {contact.history.length > 0 && <strong>Recent changes · page clock</strong>}
      {contact.history.map((entry, index) => <p key={index}>{entry}</p>)}
  </details>;
}
