import type { TrackingDiagnostics, TrackingState } from "./tracking-session";
import styles from "./tracking-controls.module.css";

type Props = {
  available: boolean;
  enabled: boolean;
  state: TrackingState | null;
  diagnostics: TrackingDiagnostics | null;
  overlay: boolean;
  onStart: () => void;
  onStop: () => void;
  onOverlay: (visible: boolean) => void;
};

export function TrackingControls({ available, enabled, state, diagnostics, overlay, onStart, onStop, onOverlay }: Props) {
  const error = state?.status === "error" || state?.status === "unavailable";
  const measured = (value: number | null | undefined, suffix = "") => value == null ? "Unavailable" : `${value.toFixed(1)}${suffix}`;
  return (
    <div className={styles.tracking}>
      <div className={styles.actions}>
        <button type="button" disabled={!available} onClick={enabled && !error ? onStop : onStart}>
          {enabled && !error ? "Stop tracking" : error ? "Retry tracking" : "Enable tracking"}
        </button>
        <label><input type="checkbox" checked={overlay} onChange={(event) => onOverlay(event.target.checked)} /> Show landmarks</label>
      </div>
      <p role="status" aria-label="Tracking status" className={styles.status}>
        {!available ? "Enable the camera to track hands." : state?.message ?? "Hand tracking is off."}
      </p>
      {enabled && state?.status === "active" && <details className={styles.diagnostics}>
        <summary>Tracking diagnostics</summary>
        <dl>
          <div><dt>{diagnostics?.observationSource === "playback-time" ? "Playback updates/s" : "Observed video FPS"}</dt><dd>{measured(diagnostics?.observedFps)}</dd></div>
          <div><dt>Processed tracking FPS</dt><dd>{measured(diagnostics?.processedFps)}</dd></div>
          <div><dt>Inference execution</dt><dd>{measured(diagnostics?.inferenceMs, " ms")}</dd></div>
          <div><dt>Inference p95 (2 s)</dt><dd>{measured(diagnostics?.inferenceP95Ms, " ms")}</dd></div>
          <div><dt>Callback-to-result p95 (2 s)</dt><dd>{measured(diagnostics?.latencyP95Ms, " ms")}</dd></div>
          <div><dt>Detected hands</dt><dd>{diagnostics?.hands ?? "Unavailable"}</dd></div>
          <div><dt>Skipped opportunities</dt><dd>{diagnostics?.skipped ?? "Unavailable"}</dd></div>
          <div><dt>Presentation gaps</dt><dd>{diagnostics?.presentationGaps ?? "Unavailable"}</dd></div>
        </dl>
        <p>Local CPU worker · up to 30 inferences/s. Detection order is not hand identity.</p>
      </details>}
    </div>
  );
}
