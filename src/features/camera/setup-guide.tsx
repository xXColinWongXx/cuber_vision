import type { ReactNode } from "react";
import type { Snapshot } from "../vision/use-contact";
import type { SetupAction } from "../calibration/timing-setup";
import type { CalibrationStage } from "../calibration/calibration-controller";
import { useCaptureAudio } from "../calibration/use-capture-audio";
import { HandStatus } from "./hand-status";
import styles from "./camera-preview.module.css";

function instruction(s: Snapshot) {
  switch (s.stage) {
    case "countdown": return "Get ready · " + s.countdown;
    case "waiting": return "Waiting for both palms";
    case "sampling": return "Capturing · hold still";
    case "captured": return "Both palms captured";
    case "verify": return "Verify your reference";
    case "failure": return s.calibrated ? "Timing test stopped" : "Capture stopped";
    case "passed": return "Timing test passed";
    case "testing":
      switch (s.test.phase) {
        case "priming": return "Hold still to arm";
        case "armed": return "Lift either hand";
        case "running": return "Return both hands flat";
        default: return "Place both hands flat";
      }
    default: return "Capture flat hands";
  }
}

export function SetupPrompt({ snapshot: s, hold }: { snapshot: Snapshot; hold: number }) {
  if (s.stage === "capture" || s.stage === "verify") return null;
  return <div className={styles.prompt} role="status" aria-label="Setup prompt" data-stage={s.stage}>
    <strong>{instruction(s)}</strong>
    {s.stage === "sampling" && <progress aria-label="Flat capture progress" max={1} value={s.progress}/>}
    {s.stage === "testing" && s.test.phase === "priming" && <progress aria-label="Test hold progress" max={hold} value={Math.min(hold, s.now - s.test.since)}/>}
  </div>;
}

type Props = {
  state: CalibrationStage;
  standard: boolean;
  connected: boolean;
  error: string;
  snapshot: Snapshot | null;
  messages: { left: string; right: string };
  act: (action: SetupAction) => void;
  begin: () => void;
  back: () => void;
  finish: () => void;
  children: ReactNode;
};

export function SetupGuide({ state, standard, connected, error, snapshot: s, messages, act, begin, back, finish, children }: Props) {
  const fitting = state === "regions";
  const positioning = state === "setup";
  const precision = ["rest", "hover", "release", "review"].includes(state);
  const steps = ["Connect", "Frame desk", "Fit sensors", ...(standard ? [] : ["Precision"]), "Flat hands", "Test timing", "Finish"];
  const index = !connected ? 0 : positioning ? 1 : fitting ? 2 : precision ? 3 :
    steps.length - (s?.stage === "passed" ? 1 : s?.calibrated && s.stage !== "captured" ? 2 : 3);
  return <div className={styles.guide}>
    <div className={styles.step}>Step {index + 1} of {steps.length} · {standard ? "Standard" : "Precision"}</div>
    <ol aria-label="Setup progress">{steps.map((step, i) => <li key={step} aria-current={index === i ? "step" : undefined} data-done={i < index}>
      {i < index ? "✓" : i + 1} {step}
    </li>)}</ol>
    {!connected && <><h3>Connect your camera</h3><p role="status">{error}</p></>}
    {connected && positioning && <>
      <h3>Frame your desk</h3>
      <p>Point the camera at the cube and your resting hands. Show both open hands from wrist to fingertips, then keep the camera fixed.</p>
      <p role="status">{s?.visible ? "✓ Both hands seen. Check that the cube is visible too." : "Waiting for two visible hands…"}</p>
      {s?.warning && <p>{s.warning}</p>}
      <button className="primary" disabled={!s?.visible} onClick={begin}>Position sensors</button>
    </>}
    {fitting && <><h3>Fit both sensors</h3><p>Drag one zone under each resting palm. Drag the corner to resize. Leave a gap and fit each whole palm inside.</p>
      <p>Rest both hands together to check the fit. New zones need a fresh capture and timing test.</p>
      <HandStatus messages={messages}/>
      <p role="status">{s?.fit ? "✓ Both palms fit these zones." : "Waiting for one palm in each zone."}</p></>}
    {(fitting || precision) && children}
    {connected && s && !positioning && !fitting && !precision && <TimingSteps s={s} messages={messages} act={act} finish={finish}/>}
    {connected && !positioning && !s?.capturing && s?.stage !== "testing" && <button className="quiet" onClick={s?.stage === "passed" ? () => act("cancel") : back}>Back</button>}
  </div>;
}

function TimingSteps({ s, messages, act, finish }: Pick<Props, "messages" | "act" | "finish"> & { s: Snapshot }) {
  const audio = useCaptureAudio({ stage: "flat", collecting: s.capturing, countdown: s.countdown,
    capturePhase: s.stage === "countdown" ? "preparing" : s.stage === "captured" ? "success" : "idle" });
  const testing = s.stage === "testing";
  const phase = s.test.phase;
  const passed = s.stage === "passed";
  const failed = s.stage === "failure";
  return <>
    <h3>{testing || passed ? "Timing check" : s.capturing ? "Flat hands" : instruction(s)}</h3>
    {s.stage === "capture" && <>
      <p>Start the countdown, then rest both hands palm down inside the zones. Hold still for half a second. Fingers can stay together.</p>
      <label><input type="checkbox" checked={audio.enabled} onChange={event => void audio.enable(event.target.checked)}/> Audible cues</label>
      {audio.message && <p>{audio.message}</p>}
      <button className="primary" onClick={() => act("capture")}>Capture flat hands</button>
    </>}
    {s.capturing && <p>{s.stage === "waiting" && s.reason || "One open palm in each zone. Keep both flat and still."}</p>}
    {s.stage === "verify" && <p>Your reference is available. Check a start and stop before solving.</p>}
    {s.stage === "captured" && <p>✓ Left hand captured<br/>✓ Right hand captured</p>}
    {(s.stage === "verify" || s.stage === "captured") && <>
      <p>Hold until armed, lift either hand toward the cube, then return both palms. This test skips inspection and won’t count as a solve.</p>
      <button className="primary" onClick={() => act("verify")}>Test timing</button>
      <button onClick={() => act("recapture")}>Recapture hands</button>
    </>}
    {(testing || passed || (failed && s.calibrated)) && <div className={styles.results}>
      <p data-confirmed={phase !== "idle"}>{phase === "idle" ? "○" : "✓"} Both hands placed</p>
      <p data-confirmed={!!s.test.motion}>{["armed","running","stopped"].includes(phase) ? "✓" : "○"} Hold confirmed</p>
      <p data-confirmed={!!s.test.start}>{s.test.start ? "✓" : "○"} Lift started timer</p>
      <p data-confirmed={!!s.test.stop}>{s.test.stop ? "✓" : "○"} Both hands stopped timer</p>
    </div>}
    {testing && phase !== "priming" && <p>{s.reason}</p>}
    {(s.capturing || testing || failed) && <HandStatus messages={messages}/>}
    {(s.capturing || testing) && <button onClick={() => act("cancel")}>{testing ? "Cancel test" : "Cancel capture"}</button>}
    {failed && <><p role="alert">{s.reason}</p><button className="primary" onClick={() => act(s.calibrated ? "verify" : "capture")}>Retry {s.calibrated ? "test" : "capture"}</button>
      {s.calibrated && <button onClick={() => act("recapture")}>Recapture hands</button>}</>}
    {passed && <><p>Test complete. Save this setup on your device and scramble your cube. Reconfigure if you move the camera.</p>
      <button className="primary" onClick={finish}>Save and begin solving</button></>}
  </>;
}
