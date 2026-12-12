import { validRegions, type Regions } from "./geometry";
import { featureNames, samplingDefaults, type Reference } from "./sampling";

export type CameraConfiguration = { width: number; height: number; deviceId: string; facingMode: string };
export type CalibrationProfile = { version: 1 | 2; model: "hand-landmarker-float16-1/tasks-vision-1.3.0"; createdAt: string; regions: Regions; camera: CameraConfiguration; references: { rest: Reference; hover: Reference; release: Reference } };
export const profileKey = "cuber_vision.calibration.v1";
export function cameraChanged(a: CameraConfiguration, b: CameraConfiguration) {
  return a.width !== b.width || a.height !== b.height || a.deviceId !== b.deviceId || a.facingMode !== b.facingMode;
}
export function parseProfile(raw: string): CalibrationProfile | null {
  if (raw.length > 20_000) return null;
  try {
    const p = JSON.parse(raw) as CalibrationProfile;
    if (!p || (p.version !== 1 && p.version !== 2) || p.model !== "hand-landmarker-float16-1/tasks-vision-1.3.0" || typeof p.createdAt !== "string" || !Number.isFinite(Date.parse(p.createdAt)) || !validRegions(p.regions)) return null;
    if (!p.camera || ![p.camera.width, p.camera.height].every((v) => Number.isInteger(v) && v > 0 && v <= 16384) || typeof p.camera.deviceId !== "string" || p.camera.deviceId.length > 512 || typeof p.camera.facingMode !== "string" || p.camera.facingMode.length > 32) return null;
    for (const key of ["rest", "hover", "release"] as const) {
      const reference = p.references?.[key];
      if (!reference || !Number.isInteger(reference.count) || reference.count < samplingDefaults.minimumSamples || reference.count > samplingDefaults.maximumSamples || !Number.isFinite(reference.durationMs) || reference.durationMs < 1000 || reference.durationMs > 10_000) return null;
      for (const sensor of ["left", "right"] as const) {
        const f = reference[sensor];
        if (!f || !Array.isArray(f.mean) || !Array.isArray(f.variance) || f.mean.length !== featureNames.length || f.variance.length !== featureNames.length || !f.mean.every((v) => Number.isFinite(v) && Math.abs(v) <= 2) || !f.variance.every((v) => Number.isFinite(v) && v >= 0 && v <= 4)) return null;
        if (f.mean[0] < 0 || f.mean[0] > 1 || f.mean[1] < 0 || f.mean[1] > 1 || f.mean[2] < 0.005 || f.mean[3] < 0.005 || f.mean[9] < 0 || f.mean[9] > 1) return null;
        if (![f.stability, f.displacement, f.landmarkDisplacement, f.peakVelocity].every((v) => Number.isFinite(v) && v >= 0 && v < 10000) || (f.departureMs !== null && (!Number.isFinite(f.departureMs) || f.departureMs < 0 || f.departureMs > reference.durationMs))) return null;
        if (key !== "release" && f.stability > samplingDefaults.maximumStability) return null;
        if (key === "release" && (f.departureMs === null || f.departureMs < (p.version === 1 ? 400 : 0) || f.displacement < 0.5)) return null;
      }
    }
    const region = (r: Regions["left"]) => ({ x: r.x, y: r.y, width: r.width, height: r.height });
    const reference = (r: Reference): Reference => {
      const feature = (f: Reference["left"]) => ({ mean: [...f.mean], variance: [...f.variance], stability: f.stability, displacement: f.displacement, landmarkDisplacement: f.landmarkDisplacement, peakVelocity: f.peakVelocity, departureMs: f.departureMs });
      return { count: r.count, durationMs: r.durationMs, left: feature(r.left), right: feature(r.right) };
    };
    return { version: p.version, model: p.model, createdAt: p.createdAt, regions: { left: region(p.regions.left), right: region(p.regions.right) }, camera: { width: p.camera.width, height: p.camera.height, deviceId: p.camera.deviceId, facingMode: p.camera.facingMode }, references: { rest: reference(p.references.rest), hover: reference(p.references.hover), release: reference(p.references.release) } };
  } catch { return null; }
}

export function loadProfile(storage: Pick<Storage, "getItem">): { profile: CalibrationProfile | null; message: string } {
  try {
    const raw = storage.getItem(profileKey);
    const profile = raw ? parseProfile(raw) : null;
    return { profile, message: raw && !profile ? "Saved calibration is invalid or unsupported. Create a new calibration." : profile ? "Saved calibration available on this device." : "No saved calibration." };
  } catch { return { profile: null, message: "Local storage is unavailable. Calibration can be used for this page only." }; }
}
export function saveProfile(storage: Pick<Storage, "setItem">, profile: CalibrationProfile): boolean {
  const clean = parseProfile(JSON.stringify(profile));
  if (!clean) return false;
  try { storage.setItem(profileKey, JSON.stringify(clean)); return true; } catch { return false; }
}
