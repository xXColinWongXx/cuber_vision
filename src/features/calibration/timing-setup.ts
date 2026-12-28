import { camera, initialTimer, maxAge, stallMs, type Timer } from "../timer/engine";
import type { TimerSession } from "../timer/session";
import type { ContactObservation } from "../vision/contact";
import { fitIssue, type Reference } from "../vision/placement";
import { compatible, createFlatReference } from "./flat-reference";
import { sensors, type Regions, type Sensor } from "./geometry";
import { cameraChanged, type CameraConfiguration, type CalibrationProfile } from "./profile";

type Reading = Record<Sensor, ContactObservation>;
export type SetupStage = "position" | "capture" | "countdown" | "waiting" | "sampling" | "captured" | "verify" | "testing" | "passed" | "verified" | "failure";
export type SetupAction = "capture" | "cancel" | "verify" | "recapture";
export type VerifiedSetup = { camera: CameraConfiguration; regions: Regions; reference: Reference; profile: string; verified: true };
export const flatKey = "cuber_vision.flat.v1";

function rejection(test: Timer) {
  const reason = test.reason || test.motion?.rejection || test.readiness;
  if (reason.includes("palm facing up")) return "Turn both palms down.";
  if (/finger depth|uncertain/.test(reason)) return "Show both hands in their captured resting position.";
  if (/edge-on|tilted|inverted/.test(reason)) return "Flatten both palms before returning.";
  if (/curled/.test(reason)) return "Relax your fingers.";
  if (/area|outside|No palm/.test(reason)) return "Move both palms fully inside their zones.";
  if (/scale/.test(reason)) return "Return to the same height as your starting position.";
  if (/Moving through/.test(reason)) return "Rest both hands instead of passing through the zones.";
  if (/noise|disagree|sustained/.test(reason)) return "Lift one whole palm toward the cube in a clear motion.";
  if (/return after departure/.test(reason)) return "Bring the lifted hand back to its resting position.";
  if (/assignment|assigned|visible|missing|ambiguous|distinct/i.test(reason)) return "Keep both hands visible and separate through the lift.";
  if (/differs/.test(reason)) return "Use the same hand in each zone as during capture.";
  return test.phase === "running" ? "Rest both open hands flat together." : "Place both hands flat and hold still.";
}

export function createTimingSetup(config: CameraConfiguration, regions: Regions, precision: CalibrationProfile | null,
  draft: boolean, session: TimerSession, memory?: VerifiedSetup) {
  const profile = precision?.createdAt ?? "standard";
  const key = precision ? flatKey + ".precision" : flatKey;
  let reference: Reference | undefined;
  let stage: SetupStage = draft || precision ? "capture" : "position";
  let warning = "";
  if (!draft) {
    try {
      const data = memory?.profile === profile && !cameraChanged(memory.camera, config) ? memory
        : JSON.parse(localStorage.getItem(key) ?? localStorage.getItem(flatKey) ?? "null");
      if (data?.reference && !compatible(data.reference)) warning = "Saved hand reference is incompatible. Recapture with palms down.";
      if (data?.reference && compatible(data.reference) && (!precision || data.profile !== "standard")) {
        if (cameraChanged(data.camera, config)) warning = "Camera changed. Check framing, sensors and flat hands again.";
        else if (data.regions && (JSON.stringify(data.regions) !== JSON.stringify(regions) || data.profile !== profile))
          warning = "Sensor placement or calibration changed. Repeat setup.";
        else {
          reference = data.reference;
          stage = data.verified === true && data.regions && data.profile === profile ? "verified" : "verify";
        }
      }
    } catch { warning = "Saved setup unavailable. Check your camera and hands again."; }
  }
  const sampler = createFlatReference(config.height / config.width);
  let fit = false, visible = false;
  let deadline = 0, last = 0, since = 0;
  let test = initialTimer();
  let error = "";
  function fail(reason: string, phase = test.phase) {
    const step = phase === "running" ? "Return" : phase === "armed" ? "Lift" : phase === "priming" ? "Hold" : "Placement";
    error = stage === "testing" ? step + " · " + reason : reason;
    stage = "failure";
    sampler.reset();
  }
  function action(value: SetupAction, now: number) {
    if (stage === "verified" || stage === "position") return;
    if (value === "verify" && !["verify", "captured", "failure"].includes(stage)) return;
    if (value === "capture" && stage !== "capture" && stage !== "failure") return;
    error = "";
    since = now;
    if (value === "verify" && reference) {
      test = initialTimer();
      last = now;
      deadline = now + 20000;
      stage = "testing";
    } else {
      sampler.reset();
      if (value === "recapture") reference = undefined;
      if (value === "capture" && !reference) {
        stage = "countdown";
        deadline = now + 3000;
      } else stage = reference ? "verify" : "capture";
    }
  }
  function tick(now: number) {
    if (stage === "countdown" && now >= deadline) {
      stage = "waiting";
      since = deadline;
      deadline += 15000;
    }
    if ((stage === "waiting" || stage === "sampling") && now >= deadline)
      fail(sampler.status().reason || "Too few clear frames. Improve lighting and hold both palms still.");
    if (stage === "testing") {
      if (now - last > stallMs) fail("Tracking paused. Check the camera and try again.");
      else if (now >= deadline) fail(rejection(test));
    }
  }
  function observe(pair: Reading, time: number, now: number, discontinuity: boolean, twoHands: boolean) {
    tick(now);
    if (time < since) return;
    if (!discontinuity && now >= time && now - time <= maxAge) {
      visible ||= twoHands;
      fit ||= pair.left.placement?.id !== pair.right.placement?.id && pair.left.placement?.label !== pair.right.placement?.label &&
        sensors.every(side => !fitIssue(pair[side], time));
    }
    if (stage === "waiting" || stage === "sampling") {
      if (discontinuity || time > now || now - time > maxAge) {
        sampler.reset("Tracking paused. Hold still while tracking resumes.");
        stage = "waiting";
      } else if (sampler.add(pair, time)) {
        reference = sampler.read();
        stage = "captured";
      } else stage = sampler.status().count ? "sampling" : "waiting";
    } else if (stage === "testing") {
      if (discontinuity || time - last > (test.phase === "running" ? stallMs : maxAge))
        return fail("Tracking lost continuity. Keep both hands in view and retry.");
      last = time;
      const before = test.phase;
      const { holds, settings } = session.snapshot();
      test = camera(test, pair, pair.left.mode, time, now, holds.camera, config.height / config.width, settings);
      if (test.phase === "stopped") stage = "passed";
      else if (test.phase === "interrupted" || (before === "armed" && test.phase === "idle")) fail(rejection(test), before);
      else if (before !== test.phase && (test.phase === "armed" || test.phase === "running")) deadline = now + 15000;
    }
  }
  function snapshot(now: number) {
    const sample = sampler.status();
    return { stage, visible, fit, warning, stability: sample.stability, samples: sample.count, calibrated: !!reference, capturing: ["countdown", "waiting", "sampling"].includes(stage),
      countdown: stage === "countdown" ? Math.ceil((deadline - now) / 1000) : 0, progress: sample.progress,
      reason: error || (stage === "testing" ? rejection(test) : sample.reason), test };
  }
  function result(): VerifiedSetup | null {
    if (stage !== "passed" || !reference || test.phase !== "stopped" || !test.start || !test.stop) return null;
    return { camera: config, regions, reference, profile, verified: true };
  }
  function interrupt() {
    visible = fit = false;
    if (["countdown", "waiting", "sampling", "testing"].includes(stage)) fail("Tracking stopped. Resume tracking and retry.");
  }
  return { snapshot, testPhase: () => test.phase, action, observe, tick, interrupt, result, verified: () => stage === "verified", complete() { if (result()) stage = "verified"; }, reference: () => reference };
}
