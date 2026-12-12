"use client";

import { useSyncExternalStore } from "react";

const storageKey = "cuber_vision.camera.mirrored";
const listeners = new Set<() => void>();
let orientation = { mirrored: false, flipped: false };
const initialOrientation = orientation;
let initialized = false;

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!initialized) {
    initialized = true;
    try {
      orientation = { mirrored: localStorage.getItem(storageKey) === "true", flipped: localStorage.getItem("cuber_vision.camera.flipped") === "true" };
    } catch {
      orientation = initialOrientation;
    }
    listener();
  }
  return () => { listeners.delete(listener); };
}

function setOrientation(key: "mirrored" | "flipped", value: boolean) {
  orientation = { ...orientation, [key]: value };
  try { localStorage.setItem(key === "mirrored" ? storageKey : "cuber_vision.camera.flipped", String(value)); } catch {}
  listeners.forEach((listener) => listener());
}
export function useCameraOrientation() {
  const value = useSyncExternalStore(subscribe, () => orientation, () => initialOrientation);
  return { ...value, setMirrored: (next: boolean) => setOrientation("mirrored", next), setFlipped: (next: boolean) => setOrientation("flipped", next) };
}
