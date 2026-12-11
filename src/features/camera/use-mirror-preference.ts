"use client";

import { useSyncExternalStore } from "react";

const storageKey = "cuber_vision.camera.mirrored";
const listeners = new Set<() => void>();
let mirrored = false;
let initialized = false;

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!initialized) {
    initialized = true;
    try {
      mirrored = localStorage.getItem(storageKey) === "true";
    } catch {
      mirrored = false;
    }
    listener();
  }
  return () => { listeners.delete(listener); };
}

function setMirrored(value: boolean) {
  mirrored = value;
  try {
    localStorage.setItem(storageKey, String(value));
  } catch {}
  listeners.forEach((listener) => listener());
}

export function useMirrorPreference() {
  const value = useSyncExternalStore(subscribe, () => mirrored, () => false);
  return [value, setMirrored] as const;
}
