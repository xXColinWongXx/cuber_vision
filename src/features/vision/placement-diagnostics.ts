import { captureLimits } from "../calibration/flat-reference";
import type { Sensor } from "../calibration/geometry";
import type { createTimingSetup } from "../calibration/timing-setup";
import { maxAge } from "../timer/engine";
import { confirmationGap, motionLimits } from "../timer/palm-events";
import type { TimerSession } from "../timer/session";
import { contactDefaults, type ContactObservation } from "./contact";
import { anatomy, areaRequired, degrees, signedFacing, fitIssue, postureIssue, sensorIssue, tiltLimit, type Reference } from "./placement";
import { virtualLimits } from "./virtual-sensor";

type Setup = ReturnType<ReturnType<typeof createTimingSetup>["snapshot"]>;

export function describeFrame(pair: Record<Sensor, ContactObservation>, setup: Setup, session: TimerSession,
  now: number, latency: number, reference?: Reference) {
  const live = session.snapshot();
  const testing = setup.stage === "testing" || setup.stage === "passed" || setup.stage === "failure";
  const timer = testing ? setup.test : live.timer;
  const running = timer.phase === "running" || timer.phase === "stopped";
  const threshold = running ? live.settings.stop : undefined;
  const { left, right } = pair;
  function hand(side: Sensor) {
    const item = pair[side], p = item.placement, f = item.feature, movement = timer.motion?.[side];
    const time = item.observedAtMs ?? -1;
    const ref = reference?.[side];
    const fit = fitIssue(item, time, threshold);
    const absolute = p && postureIssue(p);
    const blocker = (setup.capturing ? fit || absolute : sensorIssue(item, time, threshold)) ||
      (item.mode === "precision" && (running || setup.capturing) && !item.restMatch ? item.reason : "");
    return {
      sensor: side, capture: setup.capturing ? setup.stability[side] : undefined, fresh: item.fresh, ageMs: time < 0 ? null : now - time, maxAgeMs: item.mode === "precision" ? contactDefaults.ageMs : maxAge,
      handednessScore: item.handednessScore, label: item.detectedLabel, assigned: p?.assigned, inside: p?.inside, candidates: item.candidates,
      areaPercent: f && f.area * 100, minimumPercent: areaRequired(item, threshold) * 100,
      space: item.flat?.space, fallback: item.fallback, normal: item.flat?.normal,
      orientation: p && (Math.abs(p.facing) < anatomy.facing ? "edge-on" : p.facing < 0 ? "palm toward camera" : "back toward camera"),
      referenceNormal: ref?.normal, referenceLabel: ref?.label, referenceSpace: ref && (ref.space ?? "world"),
      referenceFacing: ref && signedFacing(ref.label, ref.normal),
      facing: p?.facing, extended: p?.extended, absolute, fingers: p?.fingers, curlDegrees: p?.curls,
      reference: reference?.[side].shape, tiltDegrees: p?.deviation, matched: p?.matched, depthErrorOverTolerance: p?.similarity,
      speedWidthsPerSecond: item.metrics?.speed, step: f?.step, reacquired: f?.reacquired, movementWindow: item.motion?.peak,
      tolerance: item.motion?.tolerance, rest: item.metrics?.rest, hover: item.metrics?.hover,
      fit, blocker, raw: item.raw, stable: item.stable, reason: item.reason,
      motion: movement && { displacement: movement.displacement, coherent: movement.coherent, speed: movement.speed,
        expansion: movement.expansion, required: Math.max(live.settings.start, movement.noise * 2),
        retreat: movement.peak - movement.displacement, candidate: movement.candidate, reason: movement.reason },
    };
  }
  const { rejected } = session.diagnostics();
  return {
    convention: "Source axes x right, y down, z away. World metres or image width units. Index to little MCP crossed with wrist to MCP mean. Back toward camera requires Left +Z or Right -Z. Preview reflections excluded.",
    now, frameToResultMs: latency, mode: left.mode, stage: setup.stage, progress: setup.progress, samples: setup.samples,
    calibrated: setup.calibrated, setupReason: setup.reason, phase: timer.phase, method: timer.method,
    inspection: live.inspection, holdMs: live.holds.camera, blocked: timer.blocked, readiness: timer.readiness,
    reason: timer.reason || timer.motion?.rejection, rejected: testing ? undefined : rejected,
    start: timer.start, stop: timer.stop, departed: timer.departed, arrival: timer.motion?.arrival,
    opposition: left.flat && right.flat && left.flat.space === right.flat.space ? degrees(left.flat.normal, right.flat.normal) : null,
    left: hand("left"), right: hand("right"),
  };
}

export const thresholds = { anatomy, tiltLimit, captureLimits, motionLimits, confirmationGap, virtualLimits, contactDefaults };
