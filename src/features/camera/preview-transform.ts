export type ImagePoint = { x: number; y: number };
export function orientPoint(point: ImagePoint, mirrored: boolean, flipped = false): ImagePoint {
  return { x: mirrored ? 1 - point.x : point.x, y: flipped ? 1 - point.y : point.y };
}
export function imageBounds(sourceWidth: number, sourceHeight: number, width: number, height: number) {
  const scale = Math.min(width / sourceWidth, height / sourceHeight);
  const fittedWidth = sourceWidth * scale, fittedHeight = sourceHeight * scale;
  return { x: (width - fittedWidth) / 2, y: (height - fittedHeight) / 2, width: fittedWidth, height: fittedHeight };
}
export function displayPoint(x: number, y: number, sourceWidth: number, sourceHeight: number, width: number, height: number, mirrored: boolean, flipped = false) {
  const fit = imageBounds(sourceWidth, sourceHeight, width, height), point = orientPoint({ x, y }, mirrored, flipped);
  return { x: fit.x + point.x * fit.width, y: fit.y + point.y * fit.height };
}
export function sourcePoint(client: ImagePoint, bounds: { left: number; top: number; width: number; height: number }, source: { width: number; height: number }, mirrored: boolean, flipped = false): ImagePoint | null {
  if (bounds.width <= 0 || bounds.height <= 0 || source.width <= 0 || source.height <= 0) return null;
  const fit = imageBounds(source.width, source.height, bounds.width, bounds.height);
  const point = orientPoint({ x: (client.x - bounds.left - fit.x) / fit.width, y: (client.y - bounds.top - fit.y) / fit.height }, mirrored, flipped);
  return Number.isFinite(point.x) && Number.isFinite(point.y) ? point : null;
}
