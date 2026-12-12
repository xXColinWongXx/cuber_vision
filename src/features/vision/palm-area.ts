import type { Point, Region } from "../calibration/geometry";

function area(points: Point[]) {
  let sum = 0;
  for (let i = 0; i < points.length; i++) {
    const a = points[i], b = points[(i + 1) % points.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return Math.abs(sum) / 2;
}

function clip(points: Point[], axis: "x" | "y", edge: number, lower: boolean) {
  const output: Point[] = [];
  let previous = points.at(-1)!;
  for (const point of points) {
    const inside = lower ? point[axis] >= edge : point[axis] <= edge;
    if (inside !== (lower ? previous[axis] >= edge : previous[axis] <= edge)) {
      const t = (edge - previous[axis]) / (point[axis] - previous[axis]);
      output.push({ x: previous.x + t * (point.x - previous.x), y: previous.y + t * (point.y - previous.y) });
    }
    if (inside) output.push(point);
    previous = point;
  }
  return output;
}

export function palmArea(anchors: Point[], region: Region) {
  if (anchors.length !== 5 || anchors.some(p => !Number.isFinite(p.x + p.y))) return null;
  const sorted = [...anchors].sort((a, b) => a.x - b.x || a.y - b.y);
  function chain(points: Point[]) {
    const result: Point[] = [];
    for (const p of points) {
      while (result.length >= 2) {
        const a = result.at(-2)!, b = result.at(-1)!;
        if ((b.x - a.x) * (p.y - a.y) > (b.y - a.y) * (p.x - a.x)) break;
        result.pop();
      }
      result.push(p);
    }
    result.pop();
    return result;
  }
  const polygon = chain(sorted).concat(chain(sorted.reverse()));
  const total = area(polygon);
  if (total < 1e-6) return null;
  const strip = clip(clip(polygon, "x", region.x, true), "x", region.x + region.width, false);
  const intersection = clip(clip(strip, "y", region.y, true), "y", region.y + region.height, false);
  return { polygon, fraction: Math.min(1, area(intersection) / total) };
}
