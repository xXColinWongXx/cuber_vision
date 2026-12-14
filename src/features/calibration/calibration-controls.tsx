import { openHand, placementIssue, tiltLimit, minimumArea } from "../vision/placement";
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
  onSaveStandard: () => void;
  cameraChanged: boolean;
  contact: Snapshot | null;
  captureFlat: () => void; locked: boolean;
  state: CalibrationState;
  controller: ReturnType<typeof createCalibrationController>;
  cameraReady: boolean;
  onSave: () => void;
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
export function CalibrationControls({ captureFlat, locked, timing, cameraHold, trial, polygon, onPolygon, onSettings, onSetup, onSaveStandard, cameraChanged, contact, state, controller, cameraReady, onSave, onDelete }: Props) {
  const stage = state.stage;
  const { mode, sensitivity } = state.settings;
  const standard = mode === "standard";
  const active = standard ? "active" : "contact";
  const both = contact && sensors.every(sensor => contact.reading[sensor].stable === active);
  const audio = useCaptureAudio(state);
  const referenceStage = stage === "rest" || stage === "hover" || stage === "release";
  const profile = stage === "review" ? controller.profile() : stage === "idle" && !state.mismatch ? state.saved : null;
  return <section className={`${styles.controls} ${stage === "idle" ? styles.idle : ""}`} aria-labelledby="calibration-heading">
    <h3 id="calibration-heading">{standard ? "Virtual sensors" : "Calibration"}</h3>
    {stage === "idle" && <select aria-label="Detection mode" value={mode} onChange={event => onSettings({ mode: event.target.value as SensorSettings["mode"] })}>
      <option value="standard">Standard</option>
      <option value="precision">Precision · experimental</option>
    </select>}
    {state.settingsMessage && <p role="status">{state.settingsMessage}</p>}
    {standard ? <>
      {cameraReady && <>
        <label>Release Sensitivity <select value={sensitivity} onChange={event => onSettings({ sensitivity: event.target.value as Sensitivity })}>
          {Object.keys(presets).map(key => <option key={key} value={key}>{key[0].toUpperCase() + key.slice(1)}</option>)}
        </select></label>
        {sensitivity !== "balanced" && <button type="button" onClick={() => onSettings({ sensitivity: "balanced" })}>Reset sensitivity</button>}
        <details>
          <summary>Placement and motion</summary>
          <label>Minimum palm area <select value={state.settings.placement ?? virtualLimits.placement} onChange={event => onSettings({ placement: Number(event.target.value) })}>
            {[0.9, 0.93, 0.95].map(value => <option key={value} value={value}>{value * 100}%</option>)}
          </select></label>
          <label>Settling tolerance <select value={state.settings.tolerance ?? virtualLimits.tolerance} onChange={event => onSettings({ tolerance: Number(event.target.value) })}>
            {[0.08, 0.1, 0.12].map(value => <option key={value} value={value}>{value} palm widths</option>)}
          </select></label>
          <label><input type="checkbox" checked={polygon} onChange={event => onPolygon(event.target.checked)} /> Show palm polygons</label>
          <button type="button" onClick={() => onSettings({ sensitivity: "balanced", placement: undefined, tolerance: undefined })}>Reset detector</button>
        </details>
        {cameraChanged && <p>Camera changed. Check sensor placement before use.</p>}
        <p>Still palms can activate while hovering.</p>
        {!contact && stage !== "idle" && <p>Open Camera &amp; tracking controls to enable tracking.</p>}
      </>}
    </> : <>
    <p>{state.storageMessage}</p>
    {state.mismatch && <p role="status">Camera configuration differs from the saved profile. Recalibrate before using these references.</p>}
    {profile && sensors.map(sensor => {
      const issue = compareReferences(profile.references.rest[sensor], profile.references.hover[sensor], profile.camera.height / profile.camera.width).issue;
      return issue && <p key={sensor}>{sensor === "left" ? "Left" : "Right"} sensor unavailable. {issue}</p>;
    })}
    </>}
    {cameraReady && (standard || (stage === "idle" && profile)) && <strong role="status" aria-label="Sensor test">
      {both ? standard ? "Both sensors active" : "Both sensors estimate contact" : sensors.map(sensor =>
        (sensor === "left" ? "Left " : "Right ") + (contact?.reading[sensor].stable ?? "unknown")).join(" · ")}
    </strong>}
    {contact && stage === "idle" && <>
      <button type="button" disabled={locked} onClick={captureFlat}>
        {contact.capturing ? "Cancel flat capture" : contact.calibrated ? "Recapture flat hands" : "Capture flat hands"}
      </button>
      {contact.warning && <p>{contact.warning}</p>}
      {contact.capturing ? <p role="status">Rest both palms face down in separate sensors. Keep fingers open and still for half a second.</p>
        : !contact.calibrated && <p>Capture both hands flat before camera timing. Repeat if the camera moves.</p>}
    </>}
    {standard && <TrialControls timing={timing} cameraHold={cameraHold} trial={trial} settings={state.settings} available={Boolean(contact && !contact.capturing)} />}
    {contact && <Diagnostics contact={contact} sensitivity={sensitivity} />}
    {stage === "idle" && standard ? <button type="button" disabled={!cameraReady} onClick={onSetup}>Set up sensors</button> : stage === "idle" ? <div className={styles.actions}>
      <button type="button" onClick={controller.begin} disabled={!cameraReady}>{state.saved ? "Recalibrate" : "Calibrate sensors"}</button>
      {state.saved && <button type="button" onClick={onDelete}>Delete saved calibration</button>}
    </div> : <>
      <h4>{titles[stage]}</h4>
      <p>{standard ? "Frame both hands and the cube. Drag or resize each sensor. Enable tracking and rest your palms, reach toward the cube, then return. Check both labels before saving." : instructions[stage]}</p>
      {stage === "regions" && <>
        <details className={styles.numeric}><summary>Numeric sensor editing</summary><div className={styles.fields}>
          {sensors.map((sensor) => <fieldset key={sensor}>
            <legend>{sensor === "left" ? "Left sensor" : "Right sensor"}</legend>
            {([ ["x", "Horizontal"], ["y", "Vertical"], ["width", "Width"], ["height", "Height"] ] as [keyof Region, string][]).map(([key, label]) => <label key={key}>{label} %
              <input aria-label={`${sensor} sensor ${label.toLowerCase()} percent`} type="number" min={key === "x" || key === "y" ? 0 : 12} max="100" step="1" value={Number((state.regions[sensor][key] * 100).toFixed(1))} onChange={(event) => { if (event.target.value !== "") controller.setRegions({ ...state.regions, [sensor]: { ...state.regions[sensor], [key]: event.target.valueAsNumber / 100 } }); }} />
            </label>)}
          </fieldset>)}
        </div></details>
        <p>Percentages refer to the unmirrored camera image. Sensors need a gap and at least 12% width and height.</p>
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
        {state.collecting ? <><p>{state.capturePhase === "preparing" ? `Preparation: ${state.countdown} seconds` : state.capturePhase === "waiting" ? "Waiting for placement" : state.capturePhase === "holding" ? "Establishing a stable resting position" : `${state.count} observations`}</p><button type="button" onClick={controller.stopCollection}>Cancel capture</button></> : <button type="button" onClick={controller.collect}>{state.references[stage] ? "Repeat capture" : "Capture reference"}</button>}

      </>}
      {stage === "review" && <>
        <dl className={styles.review}>{(["rest", "hover", "release"] as const).map((kind) => <div key={kind}><dt>{titles[kind]}</dt><dd>{state.references[kind]?.count} observations · {((state.references[kind]?.durationMs ?? 0) / 1000).toFixed(1)} s</dd><button type="button" onClick={() => controller.repeat(kind)}>Repeat {kind}</button></div>)}</dl>
        <details><summary>Reference quality</summary><p>Position variation relative to palm width; lower values indicate a steadier pose.</p>{(["rest", "hover"] as const).map((kind) => <p key={kind}>{kind}: left {state.references[kind]?.left.stability.toFixed(3)}, right {state.references[kind]?.right.stability.toFixed(3)}</p>)}<p>Release displacement and velocity use palm widths and seconds, not physical distance.</p></details>
      </>}
      <div className={styles.actions}>
        {standard ? <>
          <button type="button" onClick={onSaveStandard} disabled={!cameraReady}>Save sensors</button>
          <button type="button" onClick={controller.finishStandard}>Cancel setup</button>
        </> : <>
        {stage === "review" ? <button type="button" onClick={onSave}>Save calibration</button> : <button type="button" onClick={controller.next} disabled={state.collecting || (referenceStage && !state.references[stage])}>Continue</button>}
        <button type="button" onClick={controller.begin}>Restart calibration</button>
        <button type="button" onClick={controller.cancel}>Cancel calibration</button>
        </>}
      </div>
    </>}
    <p role="status" aria-label="Calibration status">{state.message}</p>
  </section>;
}

function Diagnostics({ contact, sensitivity }: { contact: Snapshot; sensitivity: Sensitivity }) {
  const mode = contact.reading.left.mode;
  const standard = mode === "standard";
  return <details className={styles.diagnostics}>
      <summary>{standard ? "Virtual sensor diagnostics" : "Estimated contact diagnostics"}</summary>
      <p>Mode · {mode} {standard && sensitivity}</p>
      <p>Placement · {placementIssue(contact.reading, contact.reading.left.observedAtMs ?? -1, contact.now) || "eligible pair"}</p>
      {sensors.map(sensor => {
        const item = contact.reading[sensor], m = item.metrics, p = item.placement;
        return <p key={sensor}>
          <strong>{sensor}</strong> · raw {item.raw} · stable {item.stable} · {item.phase} · {item.reason} · {item.fresh ? "fresh" : "stale or unavailable"} · {m ? "assigned" : "unassigned"}
          {item.candidates?.map(c => <span key={c.id}> · hand #{c.id} hull {(100 * c.area).toFixed(1)}% · centroid {c.inside ? "inside" : "outside"}</span>)}
          {p && item.feature ? <> · hand #{p.id} {p.label} · bilateral {p.assigned ? "unique" : "invalid"}
            {" "}· centroid {p.inside ? "inside" : "outside"} · hull {(item.feature.area * 100).toFixed(1)}% {item.feature.area >= Math.max(minimumArea, item.motion?.entry ?? minimumArea) ? "pass" : "fail"}
            {" "}· reference {p.deviation === null ? "missing" : p.matched ? "matched" : "different hand"} · tilt {p.deviation === null ? "—" : p.deviation.toFixed(1) + "° " + (p.deviation <= tiltLimit ? "pass" : "fail")}
            {" "}· finger curl {p.curls.map(n => n.toFixed()).join("/")}° · {p.extended}/4 extended · {openHand(p) ? "open" : "folded"}</> : " · no valid 3D assignment"}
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
            {m.rest !== undefined && <> · rest {m.rest.toFixed(2)} · hover {m.hover?.toFixed(2)}</>}</>}
        </p>;
      })}
      {contact.history.length > 0 && <strong>Recent changes · page clock</strong>}
      {contact.history.map((entry, index) => <p key={index}>{entry}</p>)}
  </details>;
}
