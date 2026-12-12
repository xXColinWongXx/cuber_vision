import { useCaptureAudio } from "./use-capture-audio";
import type { CalibrationState, createCalibrationController } from "./calibration-controller";
import { sensors, type Region } from "./geometry";
import styles from "./calibration.module.css";

type Props = { state: CalibrationState; controller: ReturnType<typeof createCalibrationController>; cameraReady: boolean; onSave: () => void; onDelete: () => void };
const instructions = {
  setup: "Position the camera securely so the surface, both hands and movement toward the cube stay visible. Keep the camera fixed after saving.",
  regions: "Drag and resize the sensor regions to match your resting positions, or use the percentage fields below. Labels identify sensors, not anatomical handedness.",
  rest: "Rest both hands on the solving surface, one in each sensor. Start preparation, then hold still when recording begins.",
  hover: "Lift both hands slightly above their resting positions, remaining within the sensor regions. Start preparation, then hold still when recording begins. Height and physical contact are not measured.",
  release: "Begin with both hands resting in their sensors. Start preparation, settle both hands, then move toward the cube when MOVE NOW appears.",
  review: "Review the captured references before saving. These are your labeled poses, not verified surface contact.",
};
const titles = { setup: "Camera setup", regions: "Adjust sensors", rest: "Resting reference", hover: "Hovering reference", release: "Release movement", review: "Review calibration" };
export function CalibrationControls({ state, controller, cameraReady, onSave, onDelete }: Props) {
  const stage = state.stage;
  const audio = useCaptureAudio(state);
  const referenceStage = stage === "rest" || stage === "hover" || stage === "release";
  const similar = state.references.rest && state.references.hover && sensors.every((sensor) => {
    const a = state.references.rest![sensor], b = state.references.hover![sensor];
    return Math.abs(a.mean[2] - b.mean[2]) / a.mean[2] < 0.1 && Math.abs(a.mean[0] - b.mean[0]) < 0.03 && Math.abs(a.mean[1] - b.mean[1]) < 0.03;
  });
  return <section className={`${styles.controls} ${stage === "idle" ? styles.idle : ""}`} aria-labelledby="calibration-heading">
    <h3 id="calibration-heading">Calibration</h3>
    <p>{state.storageMessage}</p>
    {state.mismatch && <p role="status">Camera configuration differs from the saved profile. Recalibrate before using these references.</p>}
    {stage === "idle" ? <div className={styles.actions}>
      <button type="button" onClick={controller.begin} disabled={!cameraReady}>{state.saved ? "Recalibrate" : "Calibrate sensors"}</button>
      {state.saved && <button type="button" onClick={onDelete}>Delete saved calibration</button>}
    </div> : <>
      <h4>{titles[stage]}</h4>
      <p>{instructions[stage]}</p>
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
        {similar && <p>Resting and hovering have similar position and scale. These references may not distinguish contact; review your setup or repeat before saving.</p>}
        <details><summary>Reference quality</summary><p>Position variation relative to palm width; lower values indicate a steadier pose.</p>{(["rest", "hover"] as const).map((kind) => <p key={kind}>{kind}: left {state.references[kind]?.left.stability.toFixed(3)}, right {state.references[kind]?.right.stability.toFixed(3)}</p>)}<p>Release displacement and velocity use palm widths and seconds, not physical distance.</p></details>
      </>}
      <div className={styles.actions}>
        {stage === "review" ? <button type="button" onClick={onSave}>Save calibration</button> : <button type="button" onClick={controller.next} disabled={state.collecting || (referenceStage && !state.references[stage])}>Continue</button>}
        <button type="button" onClick={controller.begin}>Restart calibration</button>
        <button type="button" onClick={controller.cancel}>Cancel calibration</button>
      </div>
    </>}
    <p role="status" aria-label="Calibration status">{state.message}</p>
  </section>;
}
