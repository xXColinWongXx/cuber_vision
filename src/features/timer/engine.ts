import { placementIssue } from "../vision/placement";
import { capture, defaultEvents, detect, type Motion } from "./palm-events";
import type { ContactObservation } from "../vision/contact";
import { distance, sensors, type Sensor } from "../calibration/geometry";

export type Method = "camera" | "keyboard";
type Detection = ContactObservation["mode"];
type Reading = { reason?: string } & Pick<ContactObservation, "restMatch" | "raw" | "stable" | "fresh" | "observedAtMs" | "evidenceAtMs" | "confirmedAtMs" | "phase" | "feature" | "placement" | "motion">;
export type Pair = Record<Sensor, Reading>;
type Transition = { evidence: number; confirmed: number };
export type Solve = {
  id: string; completedAt: string; elapsedMs: number; method: Method; detection: Detection | null;
  start: Transition; stop: Transition; valid: true;
};
export type Timer = {
  method: Method; phase: "idle" | "priming" | "armed" | "running" | "stopped" | "interrupted";
  detection: Detection | null; since: number; start: Transition | null; stop: Transition | null;
  motion?: Motion; noise?: Record<Sensor, number>;
  departed: Sensor | null; blocked: boolean; reason: string; readiness: string;
};
export const durations = [500, 750, 1000, 1500, 2000, 3000];
export const defaultHolds = { camera: 1000, keyboard: 500 };

export function primingProgress(timer: Timer, now: number, duration: number) {
  if (timer.phase === "armed") return 1;
  return timer.phase === "priming" ? Math.max(0, Math.min(1, (now - timer.since) / duration)) : 0;
}

export const maxAge = 250;
export const stallMs = 1000;

export function initialTimer(method: Method = "camera"): Timer {
  return { method, phase: "idle", detection: null, since: 0, start: null, stop: null, departed: null, blocked: false, reason: "", readiness: "" };
}

export function inProgress(timer: Timer) {
  return timer.phase === "priming" || timer.phase === "armed" || timer.phase === "running";
}

export function interrupt(timer: Timer, reason: string): Timer {
  return inProgress(timer) ? { ...timer, phase: "interrupted", reason, blocked: true } : timer;
}

function prime(timer: Timer, time: number): Timer {
  return { ...initialTimer(timer.method), detection: timer.detection, readiness: timer.readiness, phase: "priming", since: time };
}

function arm(timer: Timer, time: number, hold: number): Timer {
  return timer.phase === "priming" && time >= timer.since + hold ? { ...timer, phase: "armed", since: time } : timer;
}

function start(timer: Timer, evidence: number, confirmed: number, departed: Sensor | null): Timer {
  return { ...timer, phase: "running", start: { evidence, confirmed }, departed, reason: "" };
}

function stop(timer: Timer, evidence: number, confirmed: number): Timer {
  if (!timer.start || evidence <= timer.start.confirmed || confirmed < evidence) return timer;
  return { ...timer, phase: "stopped", stop: { evidence, confirmed }, blocked: true, reason: "" };
}

export function keyboard(timer: Timer, action: "down" | "up" | "hold", time: number, hold = defaultHolds.keyboard): Timer {
  if (timer.method !== "keyboard" || timer.phase === "interrupted" || !Number.isFinite(time)) return timer;
  if (action === "down") {
    if (timer.phase === "running") return stop(timer, time, time);
    return !timer.blocked && !inProgress(timer) ? prime(timer, time) : timer;
  }
  if (action === "up" && timer.blocked) return { ...timer, blocked: false };
  if (action === "hold") return arm(timer, time, hold);
  if (timer.phase !== "armed" && timer.phase !== "priming") return timer;
  return arm(timer, time, hold).phase === "armed" && time >= timer.since
    ? start(timer, time, time, null) : initialTimer("keyboard");
}

export function confirmedReading(item: Reading, time: number) {
  const { evidenceAtMs: onset, confirmedAtMs: confirmation } = item;
  return item.fresh && item.observedAtMs === time && item.raw === item.stable && onset !== null && confirmation !== null &&
    onset >= 0 && onset <= confirmation && confirmation <= time;
}

export function camera(timer: Timer, pair: Pair, mode: Detection, time: number, now: number, hold = defaultHolds.camera, aspect = 1, settings = defaultEvents, evaluated?: (issue: string) => void): Timer {
  if (timer.method !== "camera" || timer.phase === "interrupted") return timer;
  if (timer.detection && timer.detection !== mode && inProgress(timer)) return interrupt(timer, "Detection mode changed");
  const fresh = Number.isFinite(time) && now >= time && now - time <= maxAge;
  const known = (key: Sensor) => fresh && confirmedReading(pair[key], time);
  const active = (key: Sensor) => known(key) && pair[key].stable === (mode === "standard" ? "active" : "contact");
  const released = (key: Sensor) => known(key) && pair[key].stable === "released";
  const hover = mode === "precision" && timer.phase === "running" && sensors.find(key => !pair[key].restMatch && pair[key].raw !== "contact");
  const issue = placementIssue(pair, time, now, timer.phase === "running" ? settings.stop : undefined) ||
    (hover ? hover + " " + (pair[hover].reason || "Rest position unconfirmed") : "");
  evaluated?.(issue);
  const both = !issue && sensors.every(active);
  const waiting = sensors.find(key => !active(key));
  const readiness = issue || (waiting ? waiting + " " + (pair[waiting].reason || "awaiting stable placement") : "Both hands ready");
  const current = timer.readiness === readiness && timer.detection === mode ? timer : { ...timer, readiness, detection: mode };
  if (timer.blocked) {
    const lifted = (key: Sensor) => {
      if (released(key) && pair[key].evidenceAtMs! > (timer.stop?.confirmed ?? timer.since)) return true;
      const resting = timer.motion?.[key].previous, palm = pair[key].feature;
      return resting && palm && (Boolean(resting.length && palm.length && palm.length / resting.length >= 1 + settings.start &&
        palm.width / resting.width >= 1 + settings.start) || palm.area < 0.65 || distance(resting, palm, aspect) / resting.width >= 0.2);
    };
    const cleared = fresh && sensors.every(key => pair[key].fresh && pair[key].observedAtMs === time) &&
      (sensors.some(lifted) || sensors.every(key => timer.motion ? !pair[key].feature : pair[key].raw === "unknown"));
    return cleared ? { ...current, blocked: false, since: time } : current;
  }
  const returning = timer.phase === "idle" && timer.motion !== undefined;
  if (timer.motion && (returning || timer.phase === "armed" || timer.phase === "running")) {
    if (time <= timer.motion.time) return timer;
    const running = timer.phase === "running";
    const feature = (key: Sensor) => {
      const sample = pair[key];
      if (!fresh || !sample.fresh || sample.observedAtMs !== time) return;
      if (!running && !returning && (!sample.placement?.assigned || !sample.placement.matched)) return;
      return sample.feature;
    };
    const left = feature("left"), right = feature("right");
    const missing = (key: Sensor) => !fresh || pair[key].observedAtMs !== time ? "Stale observation" : pair[key].reason ?? "No assigned palm";
    const event = detect(timer.motion, { left, right }, time, aspect, settings, running || returning, missing);
    if ((running || returning) && issue) {
      event.motion.arrival = null;
      event.motion.rejection = issue;
      return { ...current, motion: event.motion };
    }
    const updated = { ...current, motion: event.motion };
    if (returning) return both && event.onset !== null ? prime(current, time) : updated;
    if (running) return event.onset === null ? updated : stop(updated, event.onset, time);
    if (event.departed && event.onset !== null) return start(updated, event.onset, time, event.departed);
    if (sensors.some(key => event.motion[key].candidate !== null && timer.motion?.[key].candidate === null)) return updated;
    if (!left || !right || left.reacquired || right.reacquired)
      return { ...initialTimer(), readiness, detection: mode, reason: "Start rejected · " + event.motion.rejection };
    return updated;
  }
  if (timer.phase === "running" || timer.phase === "armed") return interrupt(timer, "Missing armed reference");
  if (!both) {
    if (!inProgress(timer)) return current;
    return { ...initialTimer(), readiness, detection: mode, reason: issue || "Placement interrupted" };
  }
  if (timer.phase === "priming") {
    const next = arm(current, time, hold);
    const left = pair.left.feature!, right = pair.right.feature!;
    const smooth = (key: Sensor) => 0.8 * (timer.noise?.[key] ?? 0) + 0.2 * pair[key].feature!.step;
    const noise = { left: smooth("left"), right: smooth("right") };
    return next.phase === "armed" ? { ...next, motion: capture(left, right, time, noise) } : { ...next, noise };
  }
  if (timer.since && Math.max(pair.left.evidenceAtMs!, pair.right.evidenceAtMs!) <= timer.since) return current;
  return prime(current, time);
}

export function formatTime(ms: number) {
  const ticks = Math.max(0, Math.floor(ms / 10));
  const seconds = Math.floor(ticks / 100);
  const minutes = Math.floor(seconds / 60);
  return (minutes ? minutes + ":" : "") + String(seconds % 60).padStart(minutes ? 2 : 1, "0") + "." + String(ticks % 100).padStart(2, "0");
}
