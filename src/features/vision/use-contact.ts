import { createFlatReference } from "../calibration/flat-reference";
import { inProgress } from "../timer/engine";
import type { TimerSession } from "../timer/session";
import { createTrialRecorder } from "./trial";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { VirtualSetup } from "./virtual-sensor";
import type { CalibrationProfile } from "../calibration/profile";
import type { HandObservation } from "./hand-observation";
import { sensors } from "../calibration/geometry";
import { createContactClassifier, type ContactObservation } from "./contact";

type Reading = ReturnType<ReturnType<typeof createContactClassifier>["read"]>;
export type Snapshot = { reading: Reading; history: string[]; now: number; calibrated: boolean; capturing: boolean; warning: string };

export function useContact(profile: CalibrationProfile | VirtualSetup | null, stream: MediaStream | null, timer: TimerSession) {
  const [trial] = useState(createTrialRecorder);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const receiver = useRef<((frame: HandObservation | null) => void) | null>(null);
  const capture = useRef<(() => void) | null>(null);
  const observe = useCallback((frame: HandObservation | null) => receiver.current?.(frame), []);
  useLayoutEffect(() => {
    if (!profile || !stream) return;
    const start = performance.now();
    const classifier = createContactClassifier(profile);
    const { deviceId = "", facingMode = "", frameRate } = stream.getVideoTracks()[0]?.getSettings() ?? {};
    const flat = createFlatReference({ width: profile.camera.width, height: profile.camera.height, deviceId, facingMode });
    let capturing = false;
    capture.current = () => {
      if (inProgress(timer.snapshot().timer)) return;
      trial.stop();
      flat.reset();
      capturing = !capturing;
    };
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
    function clear(reason: string) {
      capturing = false;
      flat.reset();
      timer.cameraLost(reason);
      trial.stop();
      classifier.reset();
      dirty = false;
      history = [];
      last = classifier.read(performance.now());
      setSnapshot(null);
    }
    receiver.current = frame => {
      if (!frame || document.hidden) return clear("Tracking stopped or unavailable");
      const now = performance.now();
      if (frame.frame.observedAtMs < Math.max(start, trialStart)) return;
      if (trial.tick(frame.frame.observedAtMs, timer)) { timer.trialStarted(); classifier.reset(); }
      track(classifier.observe(frame, now, flat.read()));
      if (capturing) {
        if (flat.add(last, frame.frame.observedAtMs)) {
          capturing = false;
          classifier.reset();
        }
        return;
      }
      if (frame.frame.discontinuity) timer.cameraLost("Camera timeline changed");
      else timer.observe(last, frame.frame.observedAtMs, now, frame.frame.height / frame.frame.width, frame.completedAtMs);
      if ("sensitivity" in profile) trial.append(last, profile, frame.frame.observedAtMs, now, timer, frame, frameRate, Boolean(flat.read()));
    };
    function hide() { if (document.hidden) clear("Page hidden"); }
    document.addEventListener("visibilitychange", hide);
    const interval = setInterval(() => {
      const now = performance.now();
      if (trial.tick(now, timer)) {
        timer.trialStarted();
        trialStart = now;
        classifier.reset();
      }
      if (!dirty && !last.left.fresh && !last.right.fresh) return;
      track(classifier.read(now));
      dirty = false;
      setSnapshot({ reading: last, history, now, calibrated: Boolean(flat.read()), capturing, warning: flat.warning() });
    }, 100);
    return () => {
      capture.current = null;
      receiver.current = null;
      clearInterval(interval);
      document.removeEventListener("visibilitychange", hide);
      clear("Camera or detector configuration changed");
    };
  }, [profile, stream, trial, timer]);
  return { snapshot, trial, observe, captureFlat: () => capture.current?.() };
}

export function delay(item: ContactObservation) {
  return item.confirmedAtMs === null || item.evidenceAtMs === null ? "unconfirmed" : `confirmed in ${Math.round(item.confirmedAtMs - item.evidenceAtMs)} ms`;
}
