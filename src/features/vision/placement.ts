import { sensors, type Sensor } from "../calibration/geometry";
import type { HandObservation } from "./hand-observation";
import type { Feature } from "./virtual-sensor";

type Vector = [number, number, number];
type Point = { x: number; y: number; z: number };
type Hand = HandObservation["hands"][number];
type Finger = { mcp: number; pip: number; dip: number; reach: number; forward: number; depth: number; extended: boolean };
export type Flat = { normal: Vector; label: string; space?: "world" | "image"; shape?: { version: 2; depth: number[]; tolerance: number[] } };
export const anatomy = { handedness: 0.6, facing: 0.25, axisSine: 0.5, minBoneWidths: 0.04, maxBoneWidths: 1, reach: 0.89, forward: 0.6, depth: 0.7, curl: 90, fingers: 3, opposition: 145 };

export type Reference = Record<Sensor, Flat>;
export type Placement = {
  id: number; inside: boolean; label: string; deviation: number | null;
  fingers?: Finger[]; facing: number; spaceMismatch?: boolean; similarity?: number[];
  curls: number[]; extended: number; assigned: boolean; matched: boolean;
};
type Sample = { motion?: { entry: number }; feature?: Feature; placement?: Placement; fresh: boolean; observedAtMs: number | null; reason?: string };
export const areaOptions = [0.8, 0.9, 0.93, 0.95];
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

export function signedFacing(label: string, normal: Vector) {
  return label === "Left" ? normal[2] : -normal[2];
}

export function posture(hand: Hand, aspect: number, useImage = false) {
  const p = hand.worldLandmarks;
  const category = hand.handedness[0];
  if (p.length !== 21 || !category || !(category.score >= anatomy.handedness) || !["Left", "Right"].includes(category.categoryName) ||
    p.some(v => !v || ![v.x, v.y, v.z].every(Number.isFinite))) return null;
  const world = measure(p, category.categoryName);
  if (!world) return null;
  if (typeof world !== "string" && !useImage) return { ...world, space: "world" as const };
  const points = hand.landmarks;
  if (points.length !== 21 || points.some(v => !v || ![v.x, v.y, v.z].every(Number.isFinite))) return null;
  const image = measure(points.map(({ x, y, z }) => ({ x, y: y * aspect, z })), category.categoryName);
  if (!image || typeof image === "string") return null;
  return { ...image, space: "image" as const, fallback: typeof world === "string" ? world : "paired image geometry" };
}

function measure(p: Point[], label: string) {
  const across = delta(p[5], p[17]);
  const forward: Vector = [0, 0, 0];
  for (const k of [5, 9, 13, 17]) {
    const v = delta(p[0], p[k]);
    for (let i = 0; i < 3; i++) forward[i] += v[i] / 4;
  }
  const width = Math.hypot(...across);
  if (!(width > 0.005 && Math.hypot(...forward) > 0.005)) return null;
  const direction = unit(forward);
  const [x, y, z] = unit(across), [a, b, c] = direction;
  const cross: Vector = [y * c - z * b, z * a - x * c, x * b - y * a];
  const separation = Math.hypot(...cross);
  if (!separation) return null;
  if (separation <= anatomy.axisSine) return "unreliable palm plane";
  const normal = unit(cross);
  const fingers: Finger[] = [];
  let oversized = false;
  for (const k of [5, 9, 13, 17]) {
    const bones = [k, k + 1, k + 2].map(i => delta(p[i], p[i + 1]));
    const lengths = bones.map(v => Math.hypot(...v));
    if (lengths.some(n => n < width * anatomy.minBoneWidths)) return null;
    if (lengths.some(n => n > width * anatomy.maxBoneWidths)) oversized = true;
    const pip = degrees(bones[0], bones[1]), dip = degrees(bones[1], bones[2]);
    const tip = delta(p[k], p[k + 3]);
    const length = lengths.reduce((sum, v) => sum + v, 0);
    const reach = Math.hypot(...tip) / length;
    const advance = dot(tip, direction) / length;
    const depth = dot(tip, normal) / length;
    const extended = reach >= anatomy.reach && advance >= anatomy.forward &&
      Math.abs(depth) <= anatomy.depth && pip + dip <= anatomy.curl;
    fingers.push({ mcp: degrees(direction, bones[0]), pip, dip, reach, forward: advance, depth, extended });
  }
  if (oversized) return "segment exceeds palm width";
  const curls = fingers.map(f => f.pip + f.dip);
  return { normal, label, curls, fingers, facing: signedFacing(label, normal),
    extended: fingers.filter(f => f.extended).length };
}

function openHand(p: Pick<Placement, "extended" | "curls">) {
  return p.curls.length === 4 && p.extended >= anatomy.fingers && p.extended <= 4 &&
    p.curls.every(n => Number.isFinite(n) && n >= 0 && n <= 360);
}

export function postureIssue(p: Pick<Placement, "extended" | "curls" | "fingers" | "facing">) {
  if (!(Math.abs(p.facing) >= anatomy.facing)) return "palm edge-on";
  if (p.facing < 0) return "palm facing up";
  if (openHand(p)) return "";
  if (p.fingers && p.fingers.filter(f => f.reach < anatomy.reach || f.pip + f.dip > anatomy.curl).length >= 2)
    return "curled fingers";
  return "uncertain finger direction";
}

export function areaRequired(sample: Sample, threshold?: number) {
  return Math.max(areaOptions[0], threshold ?? sample.motion?.entry ?? 0.9);
}

export function fitIssue(sample: Sample, time: number, threshold?: number) {
  const { placement: p, feature, fresh, observedAtMs, reason } = sample;
  if (!fresh || observedAtMs !== time) return "stale observation";
  if (!feature || !p) return feature ? "invalid 3D hand or handedness" : reason || "no assigned palm";
  if (!p.inside) return "centroid outside sensor";
  if (!(feature.area >= areaRequired(sample, threshold) && feature.area <= 1)) return "insufficient palm area";
  if (!p.assigned || !Number.isInteger(p.id) || !["Left", "Right"].includes(p.label)) return "ambiguous assignment";
  return "";
}

export function sensorIssue(sample: Sample, time: number, threshold?: number) {
  const issue = fitIssue(sample, time, threshold);
  if (issue) return issue;
  const p = sample.placement!;
  const posture = postureIssue(p);
  if (posture === "palm facing up") return posture;
  if (p.spaceMismatch) return "reference geometry unavailable";
  if (p.deviation !== null && !p.matched) return "hand differs from reference";
  if (p.deviation !== null && !(p.deviation >= 0 && p.deviation <= tiltLimit)) return "palm tilted or inverted";
  if (posture) return posture;
  if (p.deviation === null) return "Capture flat hands";
  if (p.similarity && p.similarity.filter((d, i) => d <= 1 && p.fingers?.[i].extended).length < anatomy.fingers)
    return "finger depth differs from rest";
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
