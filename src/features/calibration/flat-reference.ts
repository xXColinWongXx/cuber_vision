import { degrees, minimumArea, openHand, type Flat, type Reference } from "../vision/placement";
import type { ContactObservation } from "../vision/contact";
import { sensors, type Sensor } from "./geometry";
import { cameraChanged, type CameraConfiguration } from "./profile";

const key = "cuber_vision.flat.v1";
function valid(flat: Flat) {
  return flat && ["Left", "Right"].includes(flat.label) && Array.isArray(flat.normal) &&
    flat.normal.length === 3 && flat.normal.every(Number.isFinite) && Math.abs(Math.hypot(...flat.normal) - 1) < 0.01;
}
function compatible({ left, right }: Reference) {
  return valid(left) && valid(right) && left.label !== right.label && degrees(left.normal, right.normal) >= 145;
}

export function createFlatReference(camera: CameraConfiguration) {
  let saved: Reference | undefined;
  let warning = "";
  try {
    const data = JSON.parse(localStorage.getItem(key) ?? "null");
    if (data && data.reference && compatible(data.reference)) {
      if (cameraChanged(data.camera, camera)) warning = "Camera changed. Recapture flat hands.";
      else saved = data.reference;
    }
  } catch {}
  let start = 0, previous = 0, count = 0;
  let mean: Reference | undefined;
  function reset() { mean = undefined; count = 0; }
  function add(pair: Record<Sensor, ContactObservation>, time: number) {
    if (time <= previous || time - previous > 180) reset();
    previous = time;
    for (const side of sensors) {
      const { placement, feature, flat, fresh, observedAtMs } = pair[side];
      if (!fresh || observedAtMs !== time || !placement?.assigned || !placement.inside || !feature ||
          feature.area < minimumArea || !flat || !openHand(placement) || feature.reacquired || feature.step > 0.04 ||
          (mean && (mean[side].label !== flat.label || degrees(mean[side].normal, flat.normal) > 10))) {
        reset();
        return false;
      }
    }
    const sample = { left: pair.left.flat!, right: pair.right.flat! };
    if (!compatible(sample) || pair.left.placement!.id === pair.right.placement!.id) { reset(); return false; }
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
    warning = "";
    try { localStorage.setItem(key, JSON.stringify({ camera, reference: saved })); }
    catch { warning = "Flat reference available for this session only."; }
    reset();
    return true;
  }
  return { add, reset, read: () => saved, warning: () => warning };
}
