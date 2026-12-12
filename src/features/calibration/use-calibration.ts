"use client";

import { useCallback, useEffect, useState, useSyncExternalStore } from "react";
import type { HandObservation } from "../vision/hand-observation";
import { createCalibrationController } from "./calibration-controller";
import { loadSettings, settingsKey, type SensorSettings } from "./sensor-settings";
import { loadProfile, profileKey, saveProfile } from "./profile";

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
  function save() {
    const profile = controller.profile();
    if (!profile) return;
    let persisted = false;
    try { persisted = saveProfile(localStorage, profile); } catch {}
    controller.saved(profile, persisted);
  }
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
  function saveStandard() {
    updateSettings({ setup: { regions: state.regions, camera: { width, height, deviceId, facingMode } } });
    controller.finishStandard();
  }
  return { state, controller, observe, save, remove, updateSettings, saveStandard };
}
