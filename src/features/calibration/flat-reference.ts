import { degrees, signedFacing, anatomy, fitIssue, postureIssue, type Flat, type Reference } from "../vision/placement";
import type { ContactObservation } from "../vision/contact";
import { distance, sensors, type Point, type Sensor } from "./geometry";

function valid(flat: Flat) {
  const shape = flat?.shape;
  if (shape !== undefined && (!shape || shape.version !== 2 ||
    !Array.isArray(shape.depth) || shape.depth.length !== 4 || !shape.depth.every(n => Number.isFinite(n) && Math.abs(n) <= 1) ||
    !Array.isArray(shape.tolerance) || shape.tolerance.length !== 4 || !shape.tolerance.every(n => Number.isFinite(n) && n >= 0.25 && n <= 0.45))) return false;
  return flat && (flat.space === undefined || flat.space === "world" || flat.space === "image") && ["Left", "Right"].includes(flat.label) && Array.isArray(flat.normal) &&
    flat.normal.length === 3 && flat.normal.every(Number.isFinite) && Math.abs(Math.hypot(...flat.normal) - 1) < 0.01 &&
    signedFacing(flat.label, flat.normal) >= anatomy.facing;
}

export function compatible({ left, right }: Reference) {
  return valid(left) && valid(right) && (left.space ?? "world") === (right.space ?? "world") &&
    left.label !== right.label && degrees(left.normal, right.normal) >= anatomy.opposition;
}

export const captureLimits = { gapMs: 180, durationMs: 500, samples: 5, step: 0.04, rotation: 10 };

function median(values: number[]) {
  values.sort((a, b) => a - b);
  const middle = Math.floor(values.length / 2);
  return (values[middle] + values[values.length - middle - 1]) / 2;
}

function summarize(samples: number[][]): Flat["shape"] {
  const depth = samples[0].map((_, i) => median(samples.map(sample => sample[i])));
  const tolerance = depth.map((value, i) => Math.min(0.45, 0.25 + 3 * median(samples.map(sample => Math.abs(sample[i] - value)))));
  return { version: 2, depth, tolerance };
}

export function createFlatReference(aspect = 1) {
  let saved: Reference | undefined;
  let start = 0, previous = 0, count = 0;
  let mean: Reference | undefined;
  const samples: Record<Sensor, number[][]> = { left: [], right: [] };
  const origins: Partial<Record<Sensor, Point & { width: number }>> = {};
  let stability: Partial<Record<Sensor, { drift: number; rotation: number; labelChanged: boolean }>> = {};
  let reason = "";
  function reset(message = "") {
    mean = undefined;
    samples.left.length = samples.right.length = count = 0;
    reason = message;
  }
  function reject(message: string) { reset(message); return false; }
  function add(pair: Record<Sensor, ContactObservation>, time: number) {
    stability = {};
    if (!Number.isFinite(time) || time <= previous) return reject("Waiting for a new observation.");
    if (time - previous > captureLimits.gapMs) reset();
    previous = time;
    for (const side of sensors) {
      const { placement, feature, flat, fresh, observedAtMs } = pair[side];
      const hand = side === "left" ? "Left" : "Right";
      if (!fresh || observedAtMs !== time || !feature || !flat || !placement) return reject(hand + " hand needs to be fully visible.");
      const fit = fitIssue(pair[side], time);
      if (fit) return reject(hand + " sensor · " + fit);
      const issue = postureIssue(placement);
      if (issue === "palm facing up") return reject(hand + " sensor · Turn palm down.");
      if (issue === "curled fingers") return reject("Relax your " + side + " fingers.");
      if (issue === "palm edge-on") return reject("Flatten your " + side + " palm or raise the camera.");
      if (issue || !placement.fingers) return reject(hand + " finger direction unclear. Show the full hand.");
      if (pair[side].mode === "precision" && pair[side].raw !== "contact")
        return reject(hand + " · " + pair[side].reason);
      if (!mean) origins[side] = feature;
      const origin = origins[side]!;
      const drift = distance(origin, feature, aspect) / origin.width;
      const motion = pair[side].motion;
      const moving = motion ? drift > motion.tolerance || motion.peak > motion.tolerance : feature.step > captureLimits.step;
      if (mean && mean[side].space !== flat.space) return reject("Hand geometry changed. Hold both hands still.");
      const rotation = mean ? degrees(mean[side].normal, flat.normal) : 0;
      const labelChanged = !!mean && mean[side].label !== flat.label;
      stability[side] = { drift, rotation, labelChanged };
      if (labelChanged) return reject(hand + " hand identity changed. Keep both hands visible.");
      if (feature.reacquired || moving || rotation > captureLimits.rotation)
        return reject("Keep your " + side + " palm flat and still.");
    }
    const sample = { left: pair.left.flat!, right: pair.right.flat! };
    if (!compatible(sample) || pair.left.placement!.id === pair.right.placement!.id)
      return reject("Lay both palms face down. If this continues, adjust the camera angle.");
    if (!mean) { mean = structuredClone(sample); start = time; }
    for (const side of sensors) {
      samples[side].push(pair[side].placement!.fingers!.map(f => f.depth));
      const v = mean[side].normal;
      for (let i = 0; i < 3; i++) v[i] = v[i] * count + sample[side].normal[i];
      const length = Math.hypot(...v);
      for (let i = 0; i < 3; i++) v[i] /= length;
    }
    reason = "";
    count++;
    if (count < captureLimits.samples || time - start < captureLimits.durationMs) return false;
    for (const side of sensors) mean[side].shape = summarize(samples[side]);
    if (!compatible(mean)) return reject("Palm directions disagree. Rest both hands flat and retry.");
    saved = mean;
    reset();
    return true;
  }
  return { add, reset, read: () => saved,
    status: () => ({ count, reason, stability, progress: count ? Math.min(1, count / captureLimits.samples, (previous - start) / captureLimits.durationMs) : 0 }) };
}
