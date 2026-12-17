import { defaults, type SensorSettings } from "./sensor-settings";
import type { HandObservation } from "../vision/hand-observation";
import { assignHands, initialRegions, occupancy, palmGeometry, validRegions, type Regions } from "./geometry";
import { type Reference, type ReferenceKind } from "./sampling";
import { createReferenceCapture, type CapturePhase } from "./reference-capture";
import { cameraChanged, parseProfile, type CalibrationProfile, type CameraConfiguration } from "./profile";

export type CalibrationStage = "idle" | "setup" | "regions" | ReferenceKind | "review" | "flat";
export type CalibrationState = { candidate?: CalibrationProfile; settings: SensorSettings; settingsMessage: string; stage: CalibrationStage; regions: Regions; references: Partial<Record<ReferenceKind, Reference>>; collecting: boolean; progress: number; count: number; message: string; assignment: string; saved: CalibrationProfile | null; storageMessage: string; mismatch: boolean; durationMs: number; preparationMs: number; capturePhase: CapturePhase; countdown: number; expanded: boolean; occupied: { left: boolean; right: boolean } };
export function createCalibrationController(now = () => performance.now()) {
  let state: CalibrationState = { settings: defaults, settingsMessage: "", stage: "idle", regions: structuredClone(initialRegions), references: {}, collecting: false, progress: 0, count: 0, message: "", assignment: "No current observations.", saved: null, storageMessage: "No saved calibration.", mismatch: false, durationMs: 2500, preparationMs: 5000, capturePhase: "idle", countdown: 0, expanded: false, occupied: { left: false, right: false } };
  const listeners = new Set<() => void>();
  let latest: HandObservation | null = null;
  let camera: CameraConfiguration | null = null;
  let capture: ReturnType<typeof createReferenceCapture> | null = null;
  let tracking = false;
  function publish(patch: Partial<CalibrationState>) { state = { ...state, ...patch }; listeners.forEach((listener) => listener()); }
  function interrupt(message: string) {
    capture = null;
    latest = null;
    publish({ stage: "idle", candidate: undefined, expanded: false, references: {}, collecting: false, capturePhase: "idle", progress: 0, count: 0, message, regions: state.saved?.regions ?? structuredClone(initialRegions) });
  }
  return {
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    snapshot: () => state,
    restore(saved: CalibrationProfile | null, storageMessage: string) { publish({ saved, storageMessage, regions: saved?.regions ?? state.regions, mismatch: Boolean(saved && camera && cameraChanged(saved.camera, camera)) }); },
    configure(next: CameraConfiguration | null) {
      if ((camera && !next) || (camera && next && cameraChanged(camera, next))) interrupt("Camera configuration changed. Restart calibration when ready.");
      camera = next;
      publish({ mismatch: Boolean(state.saved && camera && cameraChanged(state.saved.camera, camera)) });
    },
    interrupt,
    setTracking(active: boolean) {
      tracking = active;
      if (!active) {
        latest = null;
        if (capture) { capture.cancel(); capture = null; publish({ collecting: false, capturePhase: "failure", message: "Tracking stopped. Enable tracking and retry this reference." }); }
      }
    },
    observe(observation: HandObservation | null) {
      if (observation && (!camera || observation.frame.width !== camera.width || observation.frame.height !== camera.height)) return;
      latest = observation;
      const before = capture?.snapshot().phase;
      capture?.observe(observation);
      const next = capture?.snapshot();
      if (next && before !== next.phase) publish({ capturePhase: next.phase, message: next.message, progress: next.progress, countdown: next.countdown });
    },
    tick() {
      const fresh = latest && now() - latest.frame.observedAtMs <= 500 && now() >= latest.frame.observedAtMs;
      let assignment = "No current observations.";
      let occupied = { left: false, right: false };
      if (fresh && latest) {
        const palms = latest.hands.map((hand) => palmGeometry(hand, latest!.frame.width, latest!.frame.height));
        const assigned = palms.every((p) => p !== null) && assignHands(palms, state.regions, latest.frame.height / latest.frame.width);
        const present = (sensor: "left" | "right") => palms.some((palm) => palm && occupancy(palm, state.regions[sensor]).inside && occupancy(palm, state.regions[sensor]).overlap >= 0.6);
        occupied = { left: present("left"), right: present("right") };
        assignment = assigned ? "Both hands are within separate sensor regions." : latest.hands.length < 2 ? "Both hands need to be visible." : "Place one visible hand in each sensor region.";
      }
      capture?.tick();
      const sample = capture?.snapshot();
      if (!sample) { if (assignment !== state.assignment || occupied.left !== state.occupied.left || occupied.right !== state.occupied.right) publish({ assignment, occupied }); return; }
      if (sample.result) {
        capture = null;
        publish({ references: { ...state.references, [state.stage]: sample.result }, collecting: false, capturePhase: "success", progress: 1, count: sample.count, message: "Reference captured. Continue or repeat this stage.", assignment, occupied });
      } else {
        if (sample.phase === "failure") capture = null;
        publish({ assignment, occupied, collecting: sample.phase !== "failure", capturePhase: sample.phase, countdown: sample.countdown, count: sample.count, progress: sample.progress, message: sample.message });
      }
    },
    setExpanded(expanded: boolean) { if (state.stage !== "idle") publish({ expanded }); },
    settings(settings: SensorSettings, settingsMessage = "") { publish({ settings, settingsMessage }); },
    startStandard(regions: Regions) {
      if (state.stage === "idle") publish({ stage: "regions", regions, message: "", settingsMessage: "", capturePhase: "idle" });
    },
    flat(candidate?: CalibrationProfile) {
      if (state.stage === "regions" && state.settings.mode === "standard" || state.stage === "review" && candidate)
        publish({ stage: "flat", candidate, capturePhase: "idle", message: "" });
    },
    back() {
      capture = null;
      if (state.stage === "flat" && state.candidate) publish({ stage: "review", candidate: undefined });
      else if (state.stage === "regions") publish({ stage: "setup", message: "" });
      else if (state.stage === "hover" || state.stage === "release" || state.stage === "review") {
        const stage = state.stage === "hover" ? "rest" : state.stage === "release" ? "hover" : "release";
        publish({ stage, collecting: false, capturePhase: "idle", message: "" });
      } else publish({ stage: "regions", collecting: false, references: {}, message: "", capturePhase: "idle" });
    },
    begin() { capture = null; publish({ stage: "setup", candidate: undefined, regions: (state.settings.mode === "standard" ? state.settings.setup?.regions : undefined) ?? state.saved?.regions ?? structuredClone(initialRegions), references: {}, collecting: false, capturePhase: "idle", count: 0, progress: 0, message: "" }); },
    cancel() { interrupt("Calibration cancelled. Saved calibration is unchanged."); },
    setRegions(regions: Regions) {
      if (state.stage !== "regions") return;
      if (!validRegions(regions)) { publish({ message: "Keep sensors inside the image, at least 12% wide and high, with a 2% gap." }); return; }
      publish({ regions, references: {}, message: "" });
    },
    resetRegions() { if (state.stage === "regions") publish({ regions: structuredClone(initialRegions), references: {}, message: "" }); },
    setDuration(durationMs: number) { if (!state.collecting && [1500, 2500, 4000].includes(durationMs)) publish({ durationMs }); },
    setPreparation(preparationMs: number) { if (!state.collecting && [3000, 5000, 8000].includes(preparationMs)) publish({ preparationMs }); },
    next() {
      const next: Partial<Record<CalibrationStage, CalibrationStage>> = { setup: "regions", regions: "rest", rest: "hover", hover: "release", release: "review" };
      if (state.collecting || !next[state.stage] || (["rest", "hover", "release"].includes(state.stage) && !state.references[state.stage as ReferenceKind])) return;
      publish({ stage: next[state.stage]!, capturePhase: "idle", progress: 0, count: 0, message: "" });
    },
    repeat(kind: ReferenceKind) {
      capture = null;
      const references = { ...state.references };
      delete references[kind];
      if (kind === "rest") { delete references.hover; delete references.release; }
      if (kind === "hover") delete references.release;
      publish({ stage: kind, references, collecting: false, capturePhase: "idle", progress: 0, count: 0, message: "" });
    },
    collect() {
      if (!["rest", "hover", "release"].includes(state.stage) || state.collecting) return;
      if (!camera || !tracking) { publish({ message: "Enable camera and hand tracking before starting preparation." }); return; }
      const kind = state.stage as ReferenceKind;
      const references = { ...state.references };
      delete references[kind];
      if (kind === "rest") delete references.hover;
      if (kind !== "release") delete references.release;
      capture = createReferenceCapture(kind, state.regions, state.durationMs, state.preparationMs, now);
      publish({ collecting: true, capturePhase: "preparing", countdown: state.preparationMs / 1000, references, progress: 0, count: 0, message: "Get into position" });
    },
    stopCollection() { capture?.cancel(); capture = null; publish({ collecting: false, capturePhase: "idle", progress: 0, count: 0, message: "Capture cancelled. Start again when ready." }); },
    profile(): CalibrationProfile | null {
      const { rest, hover, release } = state.references;
      if (state.stage !== "review" || !camera || !rest || !hover || !release) return null;
      return parseProfile(JSON.stringify({ version: 2, model: "hand-landmarker-float16-1/tasks-vision-1.3.0", createdAt: new Date().toISOString(), regions: state.regions, camera, references: { rest, hover, release } }));
    },
    saved(profile: CalibrationProfile, persisted: boolean) {
      publish({ saved: profile, candidate: undefined, stage: "idle", expanded: false, capturePhase: "idle", references: {}, mismatch: false, storageMessage: persisted ? "Calibration saved on this device." : "Storage unavailable. New calibration is available for this page only; the previous stored profile is unchanged.", message: "" });
    },
    deleted(success: boolean) {
      if (success) { interrupt(""); publish({ saved: null, mismatch: false, regions: structuredClone(initialRegions), storageMessage: "Saved calibration deleted." }); }
      else publish({ storageMessage: "Could not delete saved calibration. Storage access is unavailable." });
    },
  };
}
