import type { HandObservation } from "../vision/hand-observation";

export type Point = { x: number; y: number };
export type Region = Point & { width: number; height: number };
export type Regions = { left: Region; right: Region };
export type Sensor = keyof Regions;
export const sensors: Sensor[] = ["left", "right"];
export const initialRegions: Regions = { left: { x: 0.08, y: 0.55, width: 0.32, height: 0.35 }, right: { x: 0.6, y: 0.55, width: 0.32, height: 0.35 } };

export function validRegions(regions: Regions): boolean {
  if (!regions || !sensors.every((key) => {
    const r = regions[key];
    return r && [r.x, r.y, r.width, r.height].every(Number.isFinite) && r.x >= 0 && r.y >= 0 && r.width >= 0.12 && r.height >= 0.12 && r.x + r.width <= 1.000001 && r.y + r.height <= 1.000001;
  })) return false;
  const a = regions.left, b = regions.right;
  const gap = 0.02 - Number.EPSILON;
  return a.x + a.width + gap <= b.x || b.x + b.width + gap <= a.x || a.y + a.height + gap <= b.y || b.y + b.height + gap <= a.y;
}

export { sourcePoint } from "../camera/preview-transform";

export function changeRegion(regions: Regions, sensor: Sensor, start: Region, delta: Point, resize: boolean, mirrored: boolean, flipped = false): Regions | null {
  const next = resize ? { ...start, x: mirrored ? start.x + delta.x : start.x, width: start.width + (mirrored ? -delta.x : delta.x), y: flipped ? start.y + delta.y : start.y, height: start.height + (flipped ? -delta.y : delta.y) } : { ...start, x: start.x + delta.x, y: start.y + delta.y };
  const candidate = { ...regions, [sensor]: next };
  return validRegions(candidate) ? candidate : null;
}

export type Palm = { center: Point; width: number; length: number; angle: number; normal: [number, number, number]; anchors: Point[] };
const palmIndices = [0, 5, 9, 13, 17];
export function palmGeometry(hand: HandObservation["hands"][number], width: number, height: number, anchorsOnly = false): Palm | null {
  const points = hand.landmarks;
  if (points.length !== 21 || !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0 || points.some((p, i) => (!anchorsOnly || palmIndices.includes(i)) && (![p.x, p.y, p.z].every(Number.isFinite) || p.x < 0 || p.x > 1 || p.y < 0 || p.y > 1))) return null;
  const aspect = height / width;
  const vector = (a: number, b: number) => [points[b].x - points[a].x, (points[b].y - points[a].y) * aspect, points[b].z - points[a].z];
  const across = vector(5, 17), along = vector(0, 9);
  const palmWidth = Math.hypot(across[0], across[1]), length = Math.hypot(along[0], along[1]);
  const normal = [across[1] * along[2] - across[2] * along[1], across[2] * along[0] - across[0] * along[2], across[0] * along[1] - across[1] * along[0]];
  const magnitude = Math.hypot(...normal);
  if (palmWidth < 0.005 || length < 0.005 || magnitude < 1e-6) return null;
  const anchors = palmIndices.map((i) => ({ x: points[i].x, y: points[i].y }));
  return { center: { x: anchors.reduce((sum, p) => sum + p.x, 0) / 5, y: anchors.reduce((sum, p) => sum + p.y, 0) / 5 }, width: palmWidth, length, angle: Math.atan2(along[1], along[0]), normal: normal.map((n) => n / magnitude) as Palm["normal"], anchors };
}

export function distance(a: Point, b: Point, aspect: number) { return Math.hypot(a.x - b.x, (a.y - b.y) * aspect); }
export function occupancy(palm: Palm, region: Region) {
  const contains = (p: Point) => p.x >= region.x && p.x <= region.x + region.width && p.y >= region.y && p.y <= region.y + region.height;
  return { inside: contains(palm.center), overlap: palm.anchors.filter(contains).length / palm.anchors.length };
}
export type Assignment = Record<Sensor, Palm>;
export function assignHands(palms: Palm[], regions: Regions, aspect: number, previous: Assignment | null = null, release = false): Assignment | null {
  if (palms.length !== 2) return null;
  const cost = (palm: Palm, sensor: Sensor) => {
    const region = regions[sensor], presence = occupancy(palm, region), prior = previous?.[sensor];
    if ((!release && (!presence.inside || presence.overlap < 0.6)) || (prior && distance(palm.center, prior.center, aspect) > Math.max(0.1, prior.width * 2))) return Infinity;
    const target = prior?.center ?? { x: region.x + region.width / 2, y: region.y + region.height / 2 };
    return distance(palm.center, target, aspect) / Math.max(prior?.width ?? region.width, 0.01) + (release ? 0 : 1 - presence.overlap);
  };
  const straight = cost(palms[0], "left") + cost(palms[1], "right");
  const swapped = cost(palms[1], "left") + cost(palms[0], "right");
  if (!Number.isFinite(Math.min(straight, swapped)) || Math.abs(straight - swapped) < 0.2) return null;
  return straight < swapped ? { left: palms[0], right: palms[1] } : { left: palms[1], right: palms[0] };
}

export function assignMovingHands(palms: Palm[], previous: Assignment, older: Assignment | null, dt: number, previousDt: number, aspect: number): Assignment | null {
  if (palms.length !== 2 || dt <= 0 || dt > 350) return null;
  const cost = (palm: Palm, sensor: Sensor) => {
    const prior = previous[sensor], before = older?.[sensor];
    const factor = before && previousDt > 0 ? Math.min(2, dt / previousDt) : 0;
    const target = { x: prior.center.x + (prior.center.x - (before?.center.x ?? prior.center.x)) * factor, y: prior.center.y + (prior.center.y - (before?.center.y ?? prior.center.y)) * factor };
    const error = distance(palm.center, target, aspect);
    if (error > Math.max(prior.width * 1.5, 0.035 + dt * 0.001)) return Infinity;
    return error / prior.width + Math.abs(Math.log(palm.width / prior.width)) * 0.2;
  };
  const a = cost(palms[0], "left") + cost(palms[1], "right");
  const b = cost(palms[1], "left") + cost(palms[0], "right");
  if (!Number.isFinite(Math.min(a, b)) || Math.abs(a - b) < 0.1) return null;
  return a < b ? { left: palms[0], right: palms[1] } : { left: palms[1], right: palms[0] };
}
