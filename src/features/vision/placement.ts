import { sensors, type Sensor } from "../calibration/geometry";
import type { HandObservation } from "./hand-observation";
import type { Feature } from "./virtual-sensor";

type Vector = [number, number, number];
type Point = { x: number; y: number; z: number };
type Hand = HandObservation["hands"][number];
export type Flat = { normal: Vector; label: string };
export type Reference = Record<Sensor, Flat>;
export type Placement = {
  id: number; inside: boolean; label: string; deviation: number | null;
  curls: number[]; extended: number; assigned: boolean; matched: boolean;
};
type Sample = { motion?: { entry: number }; feature?: Feature; placement?: Placement; fresh: boolean; observedAtMs: number | null; reason?: string };
export const minimumArea = 0.9;
export const tiltLimit = 30;

function delta(a: Point, b: Point): Vector {
  return [b.x - a.x, b.y - a.y, b.z - a.z];
}
function dot(a: Vector, b: Vector) {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}
function unit(v: Vector): Vector {
  const size = Math.hypot(...v);
  return v.map(n => n / size) as Vector;
}
export function degrees(a: Vector, b: Vector) {
  return Math.acos(Math.max(-1, Math.min(1, dot(unit(a), unit(b))))) * 180 / Math.PI;
}

export function posture(hand: Hand) {
  const p = hand.worldLandmarks;
  const category = hand.handedness[0];
  if (p.length !== 21 || !category || !(category.score >= 0.6) || !["Left", "Right"].includes(category.categoryName) ||
    p.some(v => !v || ![v.x, v.y, v.z].every(Number.isFinite))) return null;
  const across = delta(p[5], p[17]);
  const forward: Vector = [0, 0, 0];
  for (const k of [5, 9, 13, 17]) {
    const v = delta(p[0], p[k]);
    for (let i = 0; i < 3; i++) forward[i] += v[i] / 4;
  }
  const direction = unit(forward);
  const [x, y, z] = unit(across), [a, b, c] = direction;
  const cross: Vector = [y * c - z * b, z * a - x * c, x * b - y * a];
  const width = Math.hypot(...across);
  if (!(width > 0.005 && Math.hypot(...forward) > 0.005 && Math.hypot(...cross) > 0.5)) return null;
  const normal = unit(cross);
  const curls: number[] = [];
  let extended = 0;
  for (const k of [5, 9, 13, 17]) {
    const bones = [k, k + 1, k + 2].map(i => delta(p[i], p[i + 1]));
    if (bones.some(v => Math.hypot(...v) < width * 0.04)) return null;
    const curl = degrees(bones[0], bones[1]) + degrees(bones[1], bones[2]);
    const tip = delta(p[k], p[k + 3]);
    const length = bones.reduce((sum, v) => sum + Math.hypot(...v), 0);
    curls.push(curl);
    if (curl <= 75 && degrees(forward, bones[0]) <= 55 &&
      dot(tip, direction) >= 0.6 * length && Math.abs(dot(tip, normal)) <= 0.55 * length) extended++;
  }
  return { normal, label: category.categoryName, curls, extended };
}

export function openHand(p: Pick<Placement, "extended" | "curls">) {
  return p.curls.length === 4 && p.extended >= 3 && p.extended <= 4 &&
    p.curls.every(n => Number.isFinite(n) && n >= 0 && n <= 120);
}

export function sensorIssue(sample: Sample, time: number, threshold?: number) {
  const { placement: p, feature, fresh, observedAtMs, reason } = sample;
  if (!fresh || observedAtMs !== time) return "stale observation";
  if (!feature || !p) return feature ? "invalid 3D hand or handedness" : reason || "no assigned palm";
  if (!p.inside) return "centroid outside sensor";
  if (!(feature.area >= Math.max(minimumArea, threshold ?? sample.motion?.entry ?? minimumArea) && feature.area <= 1)) return "insufficient palm area";
  if (!p.assigned || !Number.isInteger(p.id) || !["Left", "Right"].includes(p.label)) return "ambiguous assignment";
  if (!openHand(p)) return "curled or folded fingers";
  if (p.deviation === null) return "Capture flat hands";
  if (!p.matched) return "hand differs from reference";
  if (!(p.deviation >= 0 && p.deviation <= tiltLimit)) return "palm tilted or inverted";
  return "";
}

export function placementIssue(pair: Record<Sensor, Sample>, time: number, now: number, threshold?: number) {
  if (!Number.isFinite(time) || !(now >= time && now - time <= 250)) return "Stale observation";
  for (const key of sensors) {
    const reason = sensorIssue(pair[key], time, threshold);
    if (reason) return reason === "Capture flat hands" ? reason : key + " " + reason;
  }
  const left = pair.left.placement!, right = pair.right.placement!;
  return left.id === right.id || left.label === right.label ? "Distinct hands required" : "";
}
