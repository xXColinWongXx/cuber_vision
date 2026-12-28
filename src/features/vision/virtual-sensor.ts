import { distance, type Palm, type Point, type Regions } from "../calibration/geometry";

export const presets = { responsive: 0.15, balanced: 0.2, deliberate: 0.25 };
export type Sensitivity = keyof typeof presets;
export type Tuning = { sensitivity: Sensitivity; placement?: number; tolerance?: number };
export type VirtualSetup = Tuning & { regions: Regions; camera: { width: number; height: number } };
export const virtualLimits = {
  placement: 0.9, tolerance: 0.1, hysteresis: 0.1, dwell: 240, window: 240,
  maxStep: 3, tie: 0.32, releaseMs: 40, gapMs: 200, ageMs: 250,
  noise: 0.025, speed: 0.6, path: 0.24, maxSamples: 16,
};

export type Feature = Point & { angle?: number; length?: number; width: number; area: number; step: number; reacquired: boolean };
type Sample = Feature & { time: number };
type Phase = "outside" | "approaching" | "settling" | "active" | "departing" | "unknown";
type State = "active" | "released" | "unknown";

export function coherentStep(previous: Palm | null, palm: Palm, aspect: number) {
  if (!previous) return 0;
  const dx = palm.center.x - previous.center.x, dy = (palm.center.y - previous.center.y) * aspect;
  const length = Math.hypot(dx, dy);
  if (!length) return 0;
  const projections = palm.anchors.map((p, i) => {
    const before = previous.anchors[i];
    return ((p.x - before.x) * dx + (p.y - before.y) * aspect * dy) / length;
  });
  return Math.max(0, projections.sort((a, b) => a - b)[2]) / previous.width;
}

export function createVirtualSensor(settings: Tuning, aspect: number) {
  const limits = virtualLimits;
  const entry = settings.placement ?? limits.placement;
  const retain = entry - limits.hysteresis;
  const tolerance = settings.tolerance ?? limits.tolerance;
  const departure = presets[settings.sensitivity];
  const window: Sample[] = [];
  let baseline: Sample | null = null;
  let since: number | null = null, confirmed: number | null = null;
  let candidate: State = "unknown";
  function reset() {
    window.length = 0;
    baseline = null;
    since = confirmed = null;
    candidate = "unknown";
  }
  function evaluate(input: Feature | null, time: number) {
    if (!input || input.reacquired || (window.length && (time <= window.at(-1)!.time || time - window.at(-1)!.time > limits.gapMs))) reset();
    if (!input) return null;
    const sample = { ...input, time };
    window.push(sample);
    while (window.length > limits.maxSamples || time - window[0].time > limits.window) window.shift();
    const first = window[0];
    const offset = (a: Feature, b: Feature) => distance(a, b, aspect) / a.width;
    let path = 0, peak = 0, coherent = 0, segments = 0;
    for (let i = 1; i < window.length; i++) {
      const delta = offset(window[i - 1], window[i]);
      path += delta;
      const movement = Math.min(delta, window[i].step);
      if (movement > limits.noise) { segments++; coherent += movement; }
      peak = Math.max(peak, offset(first, window[i]));
    }
    const net = offset(first, sample);
    const speed = time > first.time ? 1000 * coherent / (time - first.time) : 0;
    const travel = baseline ? offset(baseline, sample) : 0;
    const moving = peak > tolerance && segments >= 3 && coherent >= limits.path && speed >= limits.speed;
    const motion = { net, peak, path, speed, coherent, travel, entry, retain, tolerance, departure,
      scaleChange: sample.width / first.width - 1,
      direction: net > limits.noise ? Math.atan2((sample.y - first.y) * aspect, sample.x - first.x) : null,
      baseline: baseline && { x: baseline.x, y: baseline.y, width: baseline.width } };
    function result(phase: Phase, raw: State, reason: string) {
      if (candidate !== raw || raw === "unknown") {
        candidate = raw;
        since = raw === "unknown" ? null : time;
        confirmed = null;
      }
      if (since !== null && time - since >= (raw === "active" ? limits.dwell : limits.releaseMs)) confirmed ??= time;
      const stable: State = confirmed === null ? "unknown" : raw;
      if (stable === "active" && !baseline) {
        baseline = sample;
        motion.baseline = { x: sample.x, y: sample.y, width: sample.width };
      }
      if (stable === "released") {
        baseline = null;
        motion.baseline = null;
      }
      return { phase: stable === "active" ? "active" as const : phase, raw, stable,
        reason: confirmed === null && raw !== "unknown" ? "Awaiting confirmation · " + reason : reason,
        evidenceAtMs: since, confirmedAtMs: confirmed, motion };
    }
    if (baseline) {
      if (input.area < retain) return result("departing", "released", "Palm left retention area");
      if (travel >= departure)
        return result("departing", "released", "Moved away from placement");
      if (moving) return result("departing", "released", "Sustained palm movement");
      if (travel > tolerance && (speed >= limits.speed || peak > tolerance)) return result("departing", "unknown", "Movement detected");
      return result(confirmed === null ? "settling" : "active", "active", "Within retention limits");
    }
    if (input.area < entry) {
      if (candidate === "released" && confirmed !== null) return result("outside", "released", "Outside after departure");
      return result(input.area ? "approaching" : "outside", "unknown", "Insufficient palm area");
    }
    if (peak > tolerance || moving) return result("approaching", "unknown", "Palm still moving");
    return result("settling", "active", "Stable placement");
  }
  return { reset, evaluate };
}
