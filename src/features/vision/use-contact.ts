import { describeFrame } from "./placement-diagnostics";
import { createTimingSetup, type SetupAction, type VerifiedSetup } from "../calibration/timing-setup";
import type { TimerSession } from "../timer/session";
import { createTrialRecorder } from "./trial";
import { useCallback, useLayoutEffect, useRef, useState } from "react";
import type { VirtualSetup } from "./virtual-sensor";
import type { CalibrationProfile } from "../calibration/profile";
import type { HandObservation } from "./hand-observation";
import { sensors } from "../calibration/geometry";
import { createContactClassifier, type ContactObservation } from "./contact";

type Reading = ReturnType<ReturnType<typeof createContactClassifier>["read"]>;
export type Snapshot = ReturnType<ReturnType<typeof createTimingSetup>["snapshot"]> & { diagnosis: ReturnType<typeof describeFrame>; transition?: ReturnType<typeof describeFrame>; reading: Reading; history: string[]; now: number };

export function useContact(profile: CalibrationProfile | VirtualSetup | null, stream: MediaStream | null, timer: TimerSession, draft: boolean) {
  const [trial] = useState(createTrialRecorder);
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null);
  const receiver = useRef<((frame: HandObservation | null) => void) | null>(null);
  const command = useRef<((action: SetupAction) => void) | null>(null);
  const finish = useRef<(() => VerifiedSetup | null) | null>(null);
  const verified = useRef<VerifiedSetup | undefined>(undefined);
  const observe = useCallback((frame: HandObservation | null) => receiver.current?.(frame), []);
  useLayoutEffect(() => {
    if (!profile || !stream) return;
    const start = performance.now();
    const classifier = createContactClassifier(profile);
    const { deviceId = "", facingMode = "", frameRate } = stream.getVideoTracks()[0]?.getSettings() ?? {};
    const config = { width: profile.camera.width, height: profile.camera.height, deviceId, facingMode };
    const setup = createTimingSetup(config, profile.regions, "references" in profile ? profile : null, draft, timer, verified.current);
    finish.current = () => {
      const result = setup.result();
      if (!result) return null;
      verified.current = result;
      setup.complete();
      classifier.reset();
      publish(performance.now());
      return result;
    };
    command.current = action => {
      trial.stop();
      setup.action(action, performance.now());
      classifier.reset();
      publish(performance.now());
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
    let transition: ReturnType<typeof describeFrame> | undefined;
    let previousPhase = "";
    let latency = 0;
    function publish(now: number) {
      const state = setup.snapshot(now);
      const diagnosis = describeFrame(last, state, timer, now, latency, setup.reference());
      const phase = diagnosis.stage + " " + diagnosis.phase;
      if (previousPhase !== phase) {
        transition = diagnosis;
        previousPhase = phase;
      }
      setSnapshot({ reading: last, history, now, ...state, diagnosis, transition });
    }
    function clear(reason: string) {
      setup.interrupt();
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
      latency = frame.frameToResultMs;
      track(classifier.observe(frame, now, setup.reference()));
      const priorTest = setup.testPhase();
      setup.observe(last, frame.frame.observedAtMs, now, frame.frame.discontinuity, frame.hands.length === 2);
      if (!setup.verified() && !timer.snapshot().diagnostic) {
        if (priorTest !== setup.testPhase()) publish(now);
        return;
      }
      const phase = timer.snapshot().timer.phase;
      if (frame.frame.discontinuity) timer.cameraLost("Camera timeline changed");
      else timer.observe(last, frame.frame.observedAtMs, now, frame.frame.height / frame.frame.width, frame.completedAtMs);
      if (timer.snapshot().timer.phase !== phase) publish(now);
      if ("sensitivity" in profile) trial.append(last, profile, frame.frame.observedAtMs, now, timer, frame, frameRate, Boolean(setup.reference()));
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
      const before = setup.snapshot(now);
      setup.tick(now);
      if (!dirty && !before.capturing && before.stage !== "testing" && !last.left.fresh && !last.right.fresh) return;
      track(classifier.read(now));
      dirty = false;
      publish(now);
    }, 100);
    return () => {
      command.current = finish.current = null;
      receiver.current = null;
      clearInterval(interval);
      document.removeEventListener("visibilitychange", hide);
      clear("Camera or detector configuration changed");
    };
  }, [profile, stream, trial, timer, draft]);
  return { snapshot, trial, observe, act: (action: SetupAction) => command.current?.(action), finishTest: () => finish.current?.() };
}

export function delay(item: ContactObservation) {
  return item.confirmedAtMs === null || item.evidenceAtMs === null ? "unconfirmed" : `confirmed in ${Math.round(item.confirmedAtMs - item.evidenceAtMs)} ms`;
}
