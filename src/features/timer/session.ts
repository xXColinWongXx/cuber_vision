import type { Practice } from "../solves/practice";
import { confirmationGap, defaultEvents, startOptions, stopOptions, type EventSettings } from "./palm-events";
import { camera, defaultHolds, durations, initialTimer, inProgress, interrupt, keyboard, maxAge, stallMs, type Method, type Solve, type Timer } from "./engine";
import { sensorIssue } from "../vision/placement";
import type { ContactObservation } from "../vision/contact";
import { sensors, type Sensor } from "../calibration/geometry";

export type TimerMark = { phase: Timer["phase"]; at: number; reason: string; kind: "observation" | "external" | "paint"; evidence?: number; confirmed?: number };

const eventKey = "cuber_vision.timer.events";
const holdKey = "cuber_vision.timer.holds";

export type InspectionMode = "off" | "manual" | "hands-free";

export function createTimerSession(clock = () => performance.now(), practice?: Practice) {
  let mode: InspectionMode = "off";
  let inspection: number | null = null;
  let inspected: number | null = null;
  let warning: ((seconds: number) => void) | undefined;
  let warned = 0;
  let diagnostic = false;
  let holds = defaultHolds;
  let settings = defaultEvents;
  let frameTime = 0, interval = 0, inference = 0;
  type ResultTime = { result: number; paint?: number };
  let departure: ResultTime | undefined, arrival: ResultTime | undefined;
  let rejected = "", resetReason = "";
  let pairAtFrame: Record<Sensor, ContactObservation> | undefined;
  let inspectionStart: Timer["start"] = null;
  let trace: ((mark: TimerMark) => void) | undefined;
  let evaluated: number | undefined, issue = "";
  function placement(reason: string) { evaluated = clock(); issue = reason; }
  let timer = initialTimer();
  let snapshot = { timer, holds, settings, mode: mode as InspectionMode, inspection: inspection as number | null, diagnostic, solves: [] as Solve[] };
  const listeners = new Set<() => void>();
  let latest = -Infinity;
  let held = false;
  let editing = false;
  function inspectionModeFor(method: Method, enabled: boolean): InspectionMode {
    return !enabled ? "off" : method === "camera" ? "hands-free" : "manual";
  }
  function apply(next: Timer, observed = false) {
    if (next === timer && inspection === snapshot.inspection && diagnostic === snapshot.diagnostic) return;
    if (next.phase === "priming" && timer.phase !== "priming" && !diagnostic) {
      if (practice && !practice.begin()) {
        rejected = practice.snapshot().error ? "Scramble unavailable" : "Waiting for scramble";
        if (next.method === "keyboard") return;
        next = { ...timer, readiness: next.readiness, detection: next.detection };
      } else if (inspection === null) inspectionStart = null;
    }
    if (next.phase === "running" && timer.phase !== "running" && next.start && !diagnostic) {
      if (mode !== "off" && next.method === "camera" && inspection === null) {
        inspectionStart = next.start;
        inspection = next.start.evidence;
        warned = 0;
        next = { ...initialTimer(), motion: next.motion, readiness: next.readiness, detection: next.detection };
      } else if (inspection !== null) {
        inspected = next.start.evidence - inspection;
        if (inspected >= 17000) return expire();
        inspection = null;
      }
    }
    if (next.phase === "interrupted" || (next.phase === "idle" && inspection === null && timer.phase !== "idle")) {
      practice?.cancel();
      inspection = inspected = null;
    }
    const { method, detection, start, stop } = next;
    if (trace && next.phase !== timer.phase && method === "camera") {
      const event = next.phase === "running" ? start : next.phase === "stopped" ? stop : null;
      trace({ phase: next.phase, at: clock(), kind: observed ? "observation" : "external", reason: next.reason,
        evidence: event?.evidence, confirmed: event?.confirmed });
    }
    let { solves } = snapshot;
    if (timer.phase === "running" && next.phase === "stopped" && start && stop) {
      if (practice) {
        if (!diagnostic) practice.finish(next, inspected);
        inspected = null;
      } else solves = [...solves, { id: crypto.randomUUID?.() ?? String(solves.length + 1), completedAt: new Date().toISOString(), valid: true,
        elapsedMs: stop.evidence - start.evidence, method, detection, start, stop }];
    }
    if (next.phase === "idle" && inProgress(timer) && next.reason) {
      rejected = next.reason;
      resetReason = next.reason;
    }
    if (next.phase === "interrupted") resetReason = next.reason;
    if (!start) departure = undefined;
    else if (method === "camera" && start !== timer.start) departure = { result: inference };
    if (!stop) arrival = undefined;
    else if (method === "camera" && stop !== timer.stop) arrival = { result: inference };
    const changed = mode !== snapshot.mode || inspection !== snapshot.inspection || diagnostic !== snapshot.diagnostic || next.phase !== timer.phase || next.readiness !== timer.readiness || next.method !== timer.method ||
      next.reason !== timer.reason || next.blocked !== timer.blocked || settings !== snapshot.settings || holds !== snapshot.holds;
    timer = next;
    if (!changed) return;
    snapshot = { timer, holds, settings, solves, inspection, mode, diagnostic };
    listeners.forEach(listener => listener());
  }
  function expire() {
    practice?.finish(timer, 17000, true);
    inspection = inspected = null;
    apply({ ...initialTimer(timer.method), phase: "stopped", blocked: timer.method === "camera" || held, reason: "Inspection DNF" });
  }
  function inspect(time = clock()) {
    if (mode === "off" || inspection !== null || editing || diagnostic || inProgress(timer) || timer.phase === "interrupted") return;
    if (timer.method === "camera" && (!timer.readiness || time - latest > maxAge)) return;
    if (practice && !practice.begin()) return;
    inspectionStart = null;
    inspection = time;
    warned = 0;
    apply({ ...initialTimer(timer.method), readiness: timer.readiness, detection: timer.detection });
  }
  function releaseKeyboard() {
    if (timer.method !== "keyboard") return;
    held = false;
    if (timer.phase === "priming" || timer.phase === "armed") apply(initialTimer("keyboard"));
    else if (timer.phase === "stopped" && timer.blocked) apply({ ...timer, blocked: false });
  }
  function invalidate(reason: string) {
    held = false;
    latest = clock();
    if (inspection !== null) return apply({ ...timer, phase: "interrupted", reason, blocked: true });
    apply(timer.method === "keyboard" && timer.phase === "stopped" ? { ...timer, blocked: false } : interrupt(timer, reason));
  }
  function reset(method = timer.method) {
    practice?.cancel();
    inspection = inspected = null;
    latest = clock();
    held = false;
    mode = inspectionModeFor(method, mode !== "off");
    resetReason = method !== timer.method ? "Input changed" : inProgress(timer) || snapshot.inspection !== null ? "Attempt cancelled" : "Timer reset";
    inspectionStart = null;
    warned = 0;
    rejected = "";
    const blocked = method === "camera" && (inProgress(timer) || (timer.blocked && timer.phase === "stopped"));
    apply({ ...initialTimer(method), since: blocked ? latest : 0, blocked });
  }
  function cameraLost(reason: string) {
    if (timer.method !== "camera") return;
    pairAtFrame = undefined;
    resetReason = reason;
    invalidate(reason);
    if (timer.phase !== "interrupted" && timer.readiness) apply({ ...timer, readiness: "" });
  }
  return {
    snapshot: () => snapshot,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    reset, invalidate, releaseKeyboard, cameraLost, inspect,
    usePractice(next: Practice) {
      if (practice === next) return;
      practice = next;
      reset();
    },
    inspectionMode(value: InspectionMode) {
      if (inProgress(timer) || inspection !== null || diagnostic) return;
      mode = inspectionModeFor(timer.method, value !== "off");
      apply({ ...timer });
    },
    warnings(listener?: (seconds: number) => void) { warning = listener; },
    setTrace(listener?: (mark: TimerMark) => void) {
      trace = listener;
      if (!listener && diagnostic) {
        diagnostic = false;
        if (inProgress(timer)) { reset(); resetReason = "Diagnostic trial ended"; }
        else apply({ ...timer });
      }
    },
    trialFrame(origin: number) {
      if (timer.method !== "camera") return;
      const relative = (time?: number | null) => time == null ? null : time - origin;
      const { phase, motion, start, stop } = timer;
      return { phase, settings, evaluated: relative(evaluated), issue, hold: holds.camera, inference: relative(inference),
        leftCandidate: relative(motion?.left.candidate), rightCandidate: relative(motion?.right.candidate),
        arrival: relative(motion?.arrival), start: relative(start?.evidence), startConfirmed: relative(start?.confirmed),
        stop: relative(stop?.evidence), stopConfirmed: relative(stop?.confirmed), reason: motion?.rejection || timer.reason };
    },
    displayTime(now: number) {
      const pending = timer.motion?.arrival;
      return pending != null && now - pending <= maxAge ? pending : now;
    },
    diagnostics() {
      const now = clock();
      const age = now - frameTime;
      function eligibility(key: Sensor) {
        if (!pairAtFrame || timer.method !== "camera") return "unavailable";
        if (age > maxAge) return "stale";
        const item = pairAtFrame[key];
        return sensorIssue(item, frameTime, timer.phase === "running" ? settings.stop : undefined)
          || (timer.phase === "running" || item.stable === "active" || item.stable === "contact" ? "eligible" : item.reason);
      }
      return { frameTime, interval, inference, departure, arrival, rejected, resetReason, motion: timer.motion, age,
        baseline: timer.motion && timer.phase === "idle" ? "inspection return" : timer.motion ? "available" : "absent",
        attempt: practice?.attemptId(), inspectionStart, left: eligibility("left"), right: eligibility("right"),
        primingMs: timer.phase === "priming" ? Math.max(0, (timer.method === "camera" ? frameTime : now) - timer.since) : null };
    },
    paint(phase: Timer["phase"], time: number) {
      if (timer.phase !== phase) return;
      if (timer.method === "camera") trace?.({ phase, kind: "paint", at: time, reason: "" });
      if (phase === "running" && departure) departure = { ...departure, paint: time };
      if (phase === "stopped" && arrival) arrival = { ...arrival, paint: time };
    },
    configureEvents(next: EventSettings) {
      if (inspection !== null || inProgress(timer) || !startOptions.includes(next.start) || !stopOptions.includes(next.stop)) return;
      settings = { ...next };
      try { localStorage.setItem(eventKey, JSON.stringify(settings)); } catch {}
      apply({ ...timer });
    },
    restoreHolds() {
      try {
        const saved = JSON.parse(localStorage.getItem(eventKey) ?? "null");
        if (saved && !inProgress(timer)) {
          settings = { start: startOptions.includes(saved.start) ? saved.start : defaultEvents.start,
            stop: stopOptions.includes(saved.stop) ? saved.stop : defaultEvents.stop };
          apply({ ...timer });
        }
      } catch {}
      try {
        const saved = JSON.parse(localStorage.getItem(holdKey) ?? "null");
        if (!saved || inProgress(timer)) return;
        holds = {
          camera: durations.includes(saved.camera) ? saved.camera : defaultHolds.camera,
          keyboard: durations.includes(saved.keyboard) ? saved.keyboard : defaultHolds.keyboard,
        };
        apply({ ...timer });
      } catch {}
    },
    configure(next: typeof defaultHolds) {
      if (inspection !== null || timer.phase === "running" || timer.phase === "armed" || !durations.includes(next.camera) || !durations.includes(next.keyboard)) return;
      const restart = timer.phase === "priming" && next[timer.method] !== holds[timer.method];
      holds = { ...next };
      try { localStorage.setItem(holdKey, JSON.stringify(holds)); } catch {}
      if (restart) {
        resetReason = "Priming duration changed";
        held = false;
        latest = clock();
        apply(initialTimer(timer.method));
      } else apply({ ...timer });
    },
    trialStarted() {
      if (timer.method !== "camera") return;
      resetReason = "Diagnostic trial started";
      diagnostic = true;
      inspection = inspected = null;
      practice?.cancel();
      if (timer.phase === "running") cameraLost("Diagnostic trial restarted detection");
      else if (timer.phase !== "interrupted") apply(initialTimer());
    },
    select(method: Method) {
      if (timer.method !== method && !inProgress(timer) && inspection === null && !diagnostic) reset(method);
    },
    editing(value: boolean) {
      editing = value;
      if (value) invalidate("Sensor setup opened");
    },
    key(action: "down" | "up", now: number, repeat = false) {
      if (editing || timer.method !== "keyboard" || timer.phase === "interrupted" || !Number.isFinite(now)) return false;
      if (repeat) return held && action === "down";
      if (held === (action === "down") || now < latest) return false;
      latest = now;
      if (action === "down" && mode !== "off" && inspection === null && !inProgress(timer) && !timer.blocked) {
        inspect(now);
        held = inspection !== null;
        return held;
      }
      const before = timer;
      held = action === "down";
      apply(keyboard(timer, action, now, holds.keyboard));
      if (held && timer === before) held = false;
      return action === "up" || held;
    },
    tick(now: number) {
      if (inspection !== null) {
        if (timer.method === "camera" && now - latest > stallMs) return cameraLost("Tracking stalled");
        const elapsed = now - inspection;
        const grace = timer.method === "camera" && timer.phase === "armed" ? maxAge + confirmationGap : 0;
        if (elapsed >= 17000 + grace) return expire();
        if (grace && elapsed >= 17000 - confirmationGap - maxAge) return;
        const cue = elapsed >= 12000 ? 12 : elapsed >= 8000 ? 8 : 0;
        if (cue > warned) { warned = cue; warning?.(cue); }
      }
      if (timer.method === "keyboard") {
        if (held) apply(keyboard(timer, "hold", now, holds.keyboard));
        return;
      }
      if (now - latest > stallMs && inProgress(timer)) cameraLost("Tracking stalled");
      else if (now - latest > maxAge && (timer.phase === "priming" || timer.phase === "armed"))
        apply({ ...initialTimer(), reason: "Sensor evidence expired" });
    },
    observe(pair: Record<Sensor, ContactObservation>, time: number, now: number, aspect = 1, completed = now) {
      if (editing || timer.method !== "camera" || time <= latest || !Number.isFinite(time) || time > now) return;
      evaluated = undefined;
      issue = "";
      interval = frameTime ? time - frameTime : 0;
      pairAtFrame = pair;
      frameTime = time;
      inference = completed;
      const gap = time - latest;
      latest = time;
      if ((timer.phase === "running" || inspection !== null) && gap > stallMs) return cameraLost("Tracking stalled");
      if ((timer.phase === "priming" || timer.phase === "armed") && gap > maxAge) apply({ ...initialTimer(), reason: "Sensor observation gap" });
      const next = camera(timer, pair, pair.left.mode, time, now, holds.camera, aspect, settings, trace ? placement : undefined);
      if (inspection !== null && time >= inspection + 17000 && next.phase !== "running" && next.phase !== "interrupted") {
        const deadline = inspection + 17000;
        const pending = sensors.some(key => (next.motion?.[key].candidate ?? deadline) < deadline);
        if (!pending) return expire();
      }
      apply(next, true);
    },
  };
}

export type TimerSession = ReturnType<typeof createTimerSession>;
