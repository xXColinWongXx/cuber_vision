import { createTrialRecorder } from "./trial";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { VirtualSetup } from "./virtual-sensor";
import type { CalibrationProfile } from "../calibration/profile";
import type { HandObservation } from "./hand-observation";
import { sensors } from "../calibration/geometry";
import { createContactClassifier, type ContactObservation } from "./contact";

type Reading = ReturnType<ReturnType<typeof createContactClassifier>["read"]>;
export type Snapshot = { reading: Reading; history: string[]; now: number };

export function useContact(profile: CalibrationProfile | VirtualSetup | null, stream: MediaStream | null) {
  const [trial] = useState(createTrialRecorder);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const receiver = useRef<((frame: HandObservation | null) => void) | null>(null);
  const observe = useCallback((frame: HandObservation | null) => receiver.current?.(frame), []);
  useLayoutEffect(() => {
    if (!profile || !stream) return;
    const start = performance.now();
    const classifier = createContactClassifier(profile);
    let last = classifier.read(start);
    let history: string[] = [];
    let dirty = false;
    let trialStart = -Infinity;
    function track(reading: Reading) {
      dirty = true;
      for (const sensor of sensors) {
        const item = reading[sensor];
        if (item.stable !== last[sensor].stable) {
          const at = item.observedAtMs ?? performance.now();
          history = [`${Math.round(at)} ms · ${sensor} ${item.stable} · ${item.reason} · ${delay(item)}`, ...history.slice(0, 7)];
        }
      }
      last = reading;
    }
    function clear() {
      trial.stop();
      classifier.reset();
      dirty = false;
      history = [];
      last = classifier.read(performance.now());
      setSnapshot(null);
    }
    receiver.current = frame => {
      if (!frame || document.hidden) return clear();
      const now = performance.now();
      if (frame.frame.observedAtMs < Math.max(start, trialStart)) return;
      if (trial.tick(frame.frame.observedAtMs)) classifier.reset();
      track(classifier.observe(frame, now));
      if ("sensitivity" in profile) trial.append(last, profile, frame.frame.observedAtMs, now);
    };
    function hide() { if (document.hidden) clear(); }
    document.addEventListener("visibilitychange", hide);
    const interval = setInterval(() => {
      const now = performance.now();
      if (trial.tick(now)) {
        trialStart = now;
        classifier.reset();
      }
      if (!dirty && !last.left.fresh && !last.right.fresh) return;
      track(classifier.read(now));
      dirty = false;
      setSnapshot({ reading: last, history, now });
    }, 100);
    return () => {
      receiver.current = null;
      clearInterval(interval);
      document.removeEventListener("visibilitychange", hide);
      clear();
    };
  }, [profile, stream, trial]);
  return { snapshot, trial, observe };
}

export function delay(item: ContactObservation) {
  return item.confirmedAtMs === null || item.evidenceAtMs === null ? "unconfirmed" : `confirmed in ${Math.round(item.confirmedAtMs - item.evidenceAtMs)} ms`;
}
