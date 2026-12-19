"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { HandObservation } from "../vision/hand-observation";
import { flatKey, type VerifiedSetup } from "./timing-setup";
import { createCalibrationController } from "./calibration-controller";
import { loadSettings, settingsKey, type SensorSettings } from "./sensor-settings";
import { loadProfile, profileKey } from "./profile";

export function useCalibration(stream: MediaStream | null, width: number, height: number, deviceId: string, facingMode: string) {
  const [controller] = useState(() => createCalibrationController());
  const state = useSyncExternalStore(controller.subscribe, controller.snapshot, controller.snapshot);
  useEffect(() => {
    controller.settings(loadSettings());
    try { const { profile, message } = loadProfile(localStorage); controller.restore(profile, message); }
    catch { controller.restore(null, "Local storage is unavailable. Calibration is available for this page only."); }
    const interval = setInterval(controller.tick, 250);
    const hide = () => { if (document.visibilityState === "hidden") controller.interrupt("Calibration interrupted because the page was hidden."); };
    document.addEventListener("visibilitychange", hide);
    return () => { clearInterval(interval); document.removeEventListener("visibilitychange", hide); controller.interrupt(""); };
  }, [controller]);
  useEffect(() => {
    controller.configure(stream && width > 0 && height > 0 ? { width, height, deviceId, facingMode } : null);
    return () => { controller.configure(null); };
  }, [controller, stream, width, height, deviceId, facingMode]);
  const observe = useCallback((observation: HandObservation | null) => controller.observe(observation), [controller]);
  function remove() {
    try { localStorage.removeItem(profileKey); controller.deleted(true); } catch { controller.deleted(false); }
  }
  function updateSettings(patch: Partial<SensorSettings>) {
    const next = { ...state.settings, ...patch };
    try {
      localStorage.setItem(settingsKey, JSON.stringify(next));
      controller.settings(next, patch.setup ? "Sensor regions saved." : "");
    } catch { controller.settings(next, "Storage unavailable. Changes apply to this page only."); }
  }
  function complete(result: VerifiedSetup) {
    const precision = state.settings.mode === "precision";
    const profile = state.candidate ?? state.saved;
    const next = precision ? state.settings : { ...state.settings, setup: { regions: result.regions, camera: result.camera } };
    const key = precision ? profileKey : settingsKey;
    let persisted = false;
    try {
      const previous = localStorage.getItem(key);
      localStorage.setItem(key, JSON.stringify(precision ? profile : next));
      try {
        localStorage.setItem(precision ? flatKey + ".precision" : flatKey, JSON.stringify(result));
        persisted = true;
      } catch {
        if (previous === null) localStorage.removeItem(key);
        else localStorage.setItem(key, previous);
      }
    } catch {}
    if (precision && profile) controller.saved(profile, persisted);
    else {
      controller.interrupt("");
      controller.settings(next, persisted ? "Camera setup verified and saved." : "Storage unavailable. Verified for this page only.");
    }
    return persisted;
  }
  return { state, controller, observe, complete, remove, updateSettings };
}
