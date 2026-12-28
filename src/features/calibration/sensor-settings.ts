import { areaOptions } from "../vision/placement";
import { validRegions, type Regions } from "./geometry";
import { presets, type Sensitivity, type Tuning } from "../vision/virtual-sensor";
import type { CameraConfiguration } from "./profile";

export type SensorSettings = Tuning & {
  mode: "standard" | "precision";

  setup: { regions: Regions; camera: CameraConfiguration } | null;
};

export const settingsKey = "cuber_vision.sensors.v1";
export const defaults: SensorSettings = { mode: "standard", sensitivity: "balanced", setup: null };

export function loadSettings(): SensorSettings {
  try {
    const raw = localStorage.getItem(settingsKey);
    if (!raw || raw.length > 4096) return defaults;
    const { mode, sensitivity, setup, placement, tolerance } = JSON.parse(raw);
    if (!["standard", "precision"].includes(mode) || typeof sensitivity !== "string" || !Object.hasOwn(presets, sensitivity)) return defaults;
    const tuning = { sensitivity: sensitivity as Sensitivity, placement: areaOptions.includes(placement) ? placement : undefined, tolerance: [0.08, 0.1, 0.12].includes(tolerance) ? tolerance : undefined };
    if (!setup) return { mode, ...tuning, setup: null };
    const { camera, regions } = setup;
    if (!validRegions(regions) || !Number.isInteger(camera.width) || !Number.isInteger(camera.height) || camera.width <= 0 || camera.height <= 0 ||
      typeof camera.deviceId !== "string" || typeof camera.facingMode !== "string") return defaults;
    return { mode, ...tuning, setup: { regions, camera } };
  } catch { return defaults; }
}
