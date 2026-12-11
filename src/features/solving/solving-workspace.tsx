import { CameraPreview } from "@/features/camera/camera-preview";
import styles from "./solving-workspace.module.css";

export function SolvingWorkspace() {
  return (
    <main id="workspace" className={styles.workspace} tabIndex={-1}>
      <div className={styles.context}>
        <h1>Solving workspace</h1>
        <dl className={styles.contextDetails}>
          <div>
            <dt>Puzzle</dt>
            <dd>3×3</dd>
          </div>
          <div>
            <dt>Session</dt>
            <dd>Not available yet</dd>
          </div>
        </dl>
      </div>

      <div className={styles.practiceSurface}>
        <section className={styles.timer} aria-labelledby="timer-heading">
          <h2 id="timer-heading">Timer</h2>
          <p className={styles.time}>
            <span aria-hidden="true">—.—</span>
            <span className="sr-only">No recorded time</span>
          </p>
          <p className={styles.supportingText}>Timing is not available yet.</p>
        </section>

        <CameraPreview />
      </div>

      <section className={styles.statistics} aria-labelledby="statistics-heading">
        <h2 id="statistics-heading">Session statistics</h2>
        <p className={styles.supportingText}>
          Session history and statistics are not available yet.
        </p>
      </section>
    </main>
  );
}
