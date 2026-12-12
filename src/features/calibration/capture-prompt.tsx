import type { CalibrationState } from "./calibration-controller";
import styles from "./calibration.module.css";

export function CapturePrompt({ state }: { state: CalibrationState }) {
  if (state.stage === "idle" || state.capturePhase === "idle") return null;
  const title = state.capturePhase === "preparing" ? `Get ready · ${state.countdown}` : state.capturePhase === "waiting" ? "Waiting for hands" : state.capturePhase === "holding" ? "Hold still" : state.capturePhase === "moving" ? "MOVE NOW" : state.capturePhase === "paused" ? "Tracking uncertain" : state.capturePhase === "recording" ? "Recording" : state.capturePhase === "success" ? "Reference captured" : "Capture stopped";
  return <div className={styles.prompt} data-phase={state.capturePhase} role="status" aria-label="Camera capture prompt">
    <strong>{title}</strong>
    {state.message !== title && <span>{state.message}</span>}
    {["holding", "recording", "moving", "paused"].includes(state.capturePhase) && <progress aria-label="Reference collection progress" value={state.progress} max={1} />}
  </div>;
}
