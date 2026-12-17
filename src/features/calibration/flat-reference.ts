import { degrees, minimumArea, openHand, type Flat, type Reference } from "../vision/placement";
import type { ContactObservation } from "../vision/contact";
import { sensors, type Sensor } from "./geometry";
import type { CameraConfiguration } from "./profile";

function valid(flat: Flat) {
  return flat && ["Left", "Right"].includes(flat.label) && Array.isArray(flat.normal) &&
    flat.normal.length === 3 && flat.normal.every(Number.isFinite) && Math.abs(Math.hypot(...flat.normal) - 1) < 0.01;
}

export function compatible({ left, right }: Reference) {
  return valid(left) && valid(right) && left.label !== right.label && degrees(left.normal, right.normal) >= 145;
}

export function createFlatReference(camera: CameraConfiguration) {
  let saved: Reference | undefined;
  let start = 0, previous = 0, count = 0;
  let mean: Reference | undefined;
  let reason = "";
  function reset(message = "") { mean = undefined; count = 0; reason = message; }
  function reject(message: string) { reset(message); return false; }
  function add(pair: Record<Sensor, ContactObservation>, time: number) {
    if (time <= previous || time - previous > 180) reset();
    previous = time;
    for (const side of sensors) {
      const { placement, feature, flat, fresh, observedAtMs } = pair[side];
      const hand = side === "left" ? "Left" : "Right";
      if (!fresh || observedAtMs !== time || !feature || !flat || !placement) return reject(hand + " hand needs to be fully visible.");
      if (!placement.inside || feature.area < minimumArea) return reject(hand + " palm needs to be inside its sensor.");
      if (!placement.assigned) return reject("Keep one hand in each separate sensor.");
      if (!openHand(placement)) return reject("Open your " + side + " hand naturally.");
      if (feature.reacquired || feature.step > 0.04 ||
          (mean && (mean[side].label !== flat.label || degrees(mean[side].normal, flat.normal) > 10))) {
        return reject("Keep your " + side + " palm flat and still.");
      }
    }
    const sample = { left: pair.left.flat!, right: pair.right.flat! };
    if (!compatible(sample) || pair.left.placement!.id === pair.right.placement!.id)
      return reject("Lay both palms face down. If this continues, adjust the camera angle.");
    if (!mean) { mean = structuredClone(sample); start = time; }
    for (const side of sensors) {
      const v = mean[side].normal;
      for (let i = 0; i < 3; i++) v[i] = v[i] * count + sample[side].normal[i];
      const length = Math.hypot(...v);
      for (let i = 0; i < 3; i++) v[i] /= length;
    }
    count++;
    if (count < 5 || time - start < 500) return false;
    saved = mean;
    reset();
    return true;
  }
  return { add, reset, read: () => saved, camera,
    status: () => ({ count, reason, progress: count ? Math.min(1, count / 5, (previous - start) / 500) : 0 }) };
}
