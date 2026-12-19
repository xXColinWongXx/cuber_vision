import type { VideoFrameObservation } from "../camera/observe-video-frames";
import type { HandObservation } from "./hand-observation";
import type { TimerMark, TimerSession } from "../timer/session";
import { sensors, type Sensor } from "../calibration/geometry";
import type { ContactObservation } from "./contact";
import { createVirtualSensor, virtualLimits, type Feature, type Tuning, type VirtualSetup } from "./virtual-sensor";

const maxRows = 7200;
export const maxBytes = 16_000_000;
export const scenarios = ["normal solve", "varied rest", "fast departure", "slow departure", "left departure", "right departure",
  "rapid return", "sequential return", "sideways", "vertical", "gripping", "partial overlap", "same region", "manipulation", "one hand return",
  "occlusion", "hover", "two solves", "armed hold", "flat placement"];
export const invalidPoses = ["sideways", "vertical", "gripping", "partial overlap", "same region", "hover"];
export const timedHolds = [...invalidPoses, "armed hold", "flat placement", "one hand return", "manipulation"];
export const labels = ["resting", "hovering", "moving", "releasing", "returning", ...scenarios];
type Delivery = { time: number; disposition: string };
export type Mark = TimerMark & { after: number };
type Row = {
  pipeline?: { sequence: number; media: number; source: VideoFrameObservation["source"]; capture?: number;
    started?: number; finished?: number; result: number; duration: number; processed: number };
  placement?: ContactObservation["placement"];
  timing?: ReturnType<TimerSession["trialFrame"]>;
  evidence: number | null; confirmation: number | null; time: number; sensor: Sensor; feature: Feature | null; fresh: boolean; age: number;
  raw: string; stable: string; reason: string; phase?: string; motion: ContactObservation["motion"];
};
export type Trial = { version: 1 | 2; detector?: string; model?: string; regions?: VirtualSetup["regions"]; requested?: string; calibrated?: boolean; width?: number; height?: number; negotiated?: number;
  deliveries?: Delivery[]; marks?: Mark[]; truncated?: boolean; verified?: boolean; label: string; aspect: number; settings: Tuning; rows: Row[] };

export function createTrialRecorder(clock = () => performance.now()) {
  let trial: Trial | null = null;
  let start = 0, duration = 30000;
  let requested: string | undefined;
  let deliveries: Delivery[] = [], marks: Mark[] = [];
  let session: TimerSession | undefined;
  function mark(event: TimerMark) {
    if (status !== "Recording") return;
    if (marks.length >= 2048) { if (trial) trial.truncated = true; stop(); return; }
    marks.push({ ...event, after: (trial?.rows.length ?? 0) / 2, at: event.at - start,
      evidence: event.evidence === undefined ? undefined : event.evidence - start,
      confirmed: event.confirmed === undefined ? undefined : event.confirmed - start });
  }
  let label = labels[0];
  let status = "Idle";
  const listeners = new Set<() => void>();
  function publish(next: string) {
    if (next === status) return;
    status = next;
    listeners.forEach(listener => listener());
  }
  function stop() {
    session?.setTrace();
    session = undefined;
    if (status === "Recording" || status.startsWith("Starting")) publish(trial?.rows.length ? "Ready" : "Idle");
  }
  function tick(now: number, timer?: TimerSession) {
    if (status.startsWith("Starting")) {
      if (now >= start) {
        const state = timer?.snapshot().timer;
        if (state && (state.method !== "camera" || state.phase === "running" || state.phase === "interrupted" || timer?.snapshot().inspection != null)) { stop(); return false; }
        session = timer;
        timer?.setTrace(mark);
        publish("Recording");
        return true;
      }
      publish("Starting in " + Math.ceil((start - now) / 1000));
    }
    if (status === "Recording" && now - start >= duration) {
      if (trial && !timedHolds.includes(label)) trial.truncated = true;
      stop();
    }
    return false;
  }
  return {
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    snapshot: () => status,
    begin(now: number, name: string) {
      label = name;
      requested = undefined;
      deliveries = [];
      marks = [];
      duration = timedHolds.includes(name) ? 10000 : scenarios.includes(name) ? 120000 : 30000;
      trial = null;
      start = now + 3000;
      publish("Starting in 3");
    },
    tick, stop,
    deliver(frame: VideoFrameObservation, disposition: string, request?: string) {
      if (status !== "Recording" || frame.observedAtMs < start) return;
      if (deliveries.length >= 18000) { if (trial) trial.truncated = true; stop(); return; }
      requested = request;
      if (trial) trial.requested ??= request;
      deliveries.push({ time: frame.observedAtMs - start, disposition });
    },
    append(reading: Record<Sensor, ContactObservation>, setup: VirtualSetup, time: number, now: number, timer?: TimerSession, observation?: HandObservation, negotiated?: number, calibrated?: boolean) {
      if (status !== "Recording" || time < start || now - start >= duration) return;
      const { sensitivity, placement, tolerance, camera } = setup;
      trial ??= { version: 2, detector: "standard-flat-1", model: "hand-landmarker-float16-1/tasks-vision-1.3.0", regions: setup.regions, width: camera.width, height: camera.height,
        negotiated, calibrated, requested, deliveries, marks, label, aspect: camera.height / camera.width, settings: { sensitivity, placement: placement ?? virtualLimits.placement, tolerance: tolerance ?? virtualLimits.tolerance }, rows: [] };
      const relative = (t?: number) => t === undefined ? undefined : t - start;
      const frame = observation?.frame;
      const pipeline = observation && frame ? { sequence: frame.sequence, media: frame.mediaTimeSeconds, source: frame.source,
        capture: relative(frame.captureTimeMs), started: relative(observation.inferenceStartMs), finished: relative(observation.inferenceEndMs),
        result: observation.completedAtMs - start, duration: observation.inferenceDurationMs, processed: clock() - start } : undefined;
      for (const sensor of sensors) {
        const { feature, fresh, raw, stable, reason, phase, motion, evidenceAtMs, confirmedAtMs } = reading[sensor];
        trial.rows.push({
          pipeline: sensor === "left" ? pipeline : undefined,
          placement: reading[sensor].placement,
          timing: sensor === "left" ? timer?.trialFrame(start) : undefined,
          evidence: evidenceAtMs === null ? null : evidenceAtMs - start,
          confirmation: confirmedAtMs === null ? null : confirmedAtMs - start,
          time: time - start, age: now - time, sensor, feature: feature ?? null, fresh, raw, stable, reason, phase, motion });
      }
      if (trial.rows.length >= maxRows) { trial.truncated = true; stop(); }
    },
    data: () => trial,
    verify() {
      if (status !== "Ready" || !trial || !trial.calibrated || trial.truncated || trial.verified || !scenarios.includes(trial.label)) return false;
      trial = { ...trial, verified: true };
      return true;
    },
    discard() { stop(); trial = null; marks = []; deliveries = []; publish("Idle"); },
  };
}

export function parseTrial(json: string) {
  if (json.length > maxBytes) throw Error("Oversized trial");
  const data = JSON.parse(json) as Trial;
  const { version, aspect, rows, label } = data;
  if ((version !== 1 && version !== 2) || !labels.includes(label) || !Number.isFinite(aspect) || aspect <= 0 || !Array.isArray(rows) || !rows.length || rows.length > maxRows) throw Error("Invalid trial");
  if (rows.length % 2 || rows.some((row, i) => row.sensor !== sensors[i % 2] ||
      (i % 2 && (row.time !== rows[i - 1].time || row.age !== rows[i - 1].age)))) throw Error("Unpaired observation");
  if (data.marks && (!Array.isArray(data.marks) || data.marks.length > 2048 ||
    data.marks.some((mark, i, all) => !Number.isFinite(mark.at) || !Number.isInteger(mark.after) || mark.after < 0 ||
      !["observation", "external", "paint"].includes(mark.kind) || typeof mark.reason !== "string" ||
      !["idle", "priming", "armed", "running", "stopped", "interrupted"].includes(mark.phase) ||
      (mark.evidence != null && (!Number.isFinite(mark.evidence) || !Number.isFinite(mark.confirmed) || mark.confirmed! < mark.evidence)) ||
      mark.after > rows.length / 2 || (i && mark.after < all[i - 1].after)))) throw Error("Invalid timeline");
  return data;
}

export function replayTrial(input: string | Trial, settings: Tuning) {
  const { rows, aspect, label } = typeof input === "string" ? parseTrial(input) : input;
  const channels = { left: createVirtualSensor(settings, aspect), right: createVirtualSensor(settings, aspect) };
  const times = { left: -1, right: -1 };
  return rows.map(({ time, sensor, feature, fresh, stable, age, placement }) => {
    if (!sensors.includes(sensor) || !Number.isFinite(time) || !Number.isFinite(age) || age < 0 || time < 0 || time > 120000 || time <= times[sensor] || typeof fresh !== "boolean") throw Error("Invalid sequence");
    times[sensor] = time;
    if (feature !== null && (![feature.x, feature.y, feature.width, feature.area, feature.step].every(Number.isFinite) ||
      typeof feature.reacquired !== "boolean" || feature.step < 0 || (feature.angle !== undefined && !Number.isFinite(feature.angle)) || feature.width <= 0 || feature.area < 0 || feature.area > 1)) throw Error("Invalid feature");
    if (placement && (!Number.isInteger(placement.id) || !["Left", "Right"].includes(placement.label) ||
      ![placement.assigned, placement.inside, placement.matched].every(v => typeof v === "boolean") ||
      !Array.isArray(placement.curls) || placement.curls.length !== 4 || !placement.curls.every(Number.isFinite) ||
      !Number.isInteger(placement.extended) || (placement.deviation !== null && !Number.isFinite(placement.deviation)))) throw Error("Invalid posture");
    const decision = channels[sensor].evaluate(fresh ? feature : null, time);
    return { time, age, placement, sensor, label, fresh, aspect, feature, original: stable, stable: decision?.stable ?? "unknown", decision };
  });
}
