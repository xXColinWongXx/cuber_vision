import type { HandObservation } from "../vision/hand-observation";
import { assignHands, palmGeometry, type Regions } from "./geometry";
import { createCollector, type Reference, type ReferenceKind } from "./sampling";

export type CapturePhase = "idle" | "preparing" | "waiting" | "holding" | "recording" | "moving" | "paused" | "success" | "failure";
export type CaptureSnapshot = { phase: CapturePhase; countdown: number; progress: number; count: number; message: string; result: Reference | null };
export function createReferenceCapture(kind: ReferenceKind, regions: Regions, durationMs: number, preparationMs: number, now: () => number) {
  const began = now();
  const preparedAt = began + preparationMs;
  const waitDeadline = preparedAt + 15_000;
  let state: CaptureSnapshot = { phase: "preparing", countdown: Math.ceil(preparationMs / 1000), progress: 0, count: 0, message: "Get into position", result: null };
  let collector: ReturnType<typeof createCollector> | null = null;
  let sessionId: number | null = null;
  let sequence = -1;
  let recordingStarted = 0;
  let latest: HandObservation | null = null;
  let cueAt = 0;
  const failed = (message: string) => { collector = null; state = { ...state, phase: "failure", message }; };
  const wait = (message: string) => { collector = null; state = { ...state, phase: "waiting", progress: 0, count: 0, message }; };
  function advance() {
    const time = now();
    if (state.phase === "preparing") {
      state = { ...state, countdown: Math.max(0, Math.ceil((preparedAt - time) / 1000)) };
      if (time >= preparedAt) wait("Place both hands in their sensor regions");
    }
    if (state.phase === "waiting" && time > waitDeadline) failed("Placement timed out. Start again when ready.");
    if (!collector) return;
    const sample = collector.snapshot();
    const movement = state.phase === "moving" || state.phase === "paused";
    if (sample.failure) {
      if (movement) failed(sample.failure);
      else wait(`${sample.failure} Waiting to try again.`);
      return;
    }
    const lastTime = sample.lastTime ?? recordingStarted;
    if (time - lastTime > 350) {
      if (movement) failed("Movement tracking was lost. Repeat the release; your other references are kept.");
      else wait("Tracking interrupted. Return both hands to the sensors.");
      return;
    }
    if (time > waitDeadline && !movement) { failed("Stable placement timed out. Retry with both hands still and visible."); return; }
    if (sample.result) {
      if (state.phase === "holding" && latest && sample.last) {
        cueAt = time;
        collector = createCollector("release", regions, latest.sessionId, latest.frame.width, latest.frame.height, durationMs, { time: cueAt, assignment: sample.last.assignment });
        recordingStarted = time;
        state = { ...state, phase: "moving", progress: 0, count: 0, message: "MOVE NOW" };
      } else { collector = null; state = { ...state, phase: "success", progress: 1, count: sample.count, message: "Reference captured", result: sample.result }; }
      return;
    }
    state = { ...state, phase: movement ? sample.issue ? "paused" : "moving" : state.phase, count: sample.count, progress: Math.min(1, sample.elapsedMs / (state.phase === "holding" ? 1000 : durationMs)), message: sample.issue ?? (movement ? time - cueAt < 1000 ? "MOVE NOW" : "Keep moving naturally; hands in view" : state.phase === "holding" ? "Hold still — movement cue follows" : "Recording — hold your pose") };
  }
  return {
    observe(observation: HandObservation | null) {
      advance();
      if (!observation || ["preparing", "failure", "success"].includes(state.phase)) return;
      if (observation.frame.observedAtMs < preparedAt) return;
      if (observation.frame.sequence <= sequence && observation.sessionId === sessionId) return;
      if (sessionId !== null && observation.sessionId !== sessionId) { failed("Tracking session changed. Retry this reference."); return; }
      if (observation.frame.discontinuity || now() - observation.frame.observedAtMs > 500 || observation.frame.observedAtMs > now()) { failed("Observation timing changed. Retry this reference."); return; }
      sessionId = observation.sessionId;
      sequence = observation.frame.sequence;
      latest = observation;
      if (state.phase === "waiting") {
        const palms = observation.hands.map((hand) => palmGeometry(hand, observation.frame.width, observation.frame.height));
        const assigned = palms.every((p) => p !== null) ? assignHands(palms, regions, observation.frame.height / observation.frame.width) : null;
        if (!assigned) { state = { ...state, message: observation.hands.length < 2 ? "Waiting for both hands to be visible" : "Waiting for one hand inside each sensor" }; return; }
        const hold = kind === "release";
        collector = createCollector(hold ? "rest" : kind, regions, sessionId, observation.frame.width, observation.frame.height, hold ? 1000 : durationMs, undefined, hold ? 6 : 12);
        recordingStarted = now();
        state = { ...state, phase: hold ? "holding" : "recording", message: hold ? "Hold still — movement cue follows" : "Recording — hold your pose" };
      }
      collector?.push(observation);
      advance();
    },
    tick() { advance(); },
    cancel() { failed("Capture cancelled. Start again when ready."); },
    snapshot: () => state,
  };
}
