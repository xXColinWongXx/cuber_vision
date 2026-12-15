import { defaultEvents, startOptions, stopOptions, type EventSettings } from "./palm-events";
import { camera, defaultHolds, durations, initialTimer, inProgress, interrupt, keyboard, maxAge, stallMs, type Method, type Solve, type Timer } from "./engine";
import type { ContactObservation } from "../vision/contact";
import type { Sensor } from "../calibration/geometry";

export type TimerMark = { phase: Timer["phase"]; at: number; reason: string; kind: "observation" | "external" | "paint"; evidence?: number; confirmed?: number };

const eventKey = "cuber_vision.timer.events";
const holdKey = "cuber_vision.timer.holds";

export function createTimerSession(clock = () => performance.now()) {
  let holds = defaultHolds;
  let settings = defaultEvents;
  let frameTime = 0, interval = 0, inference = 0;
  type ResultTime = { result: number; paint?: number };
  let departure: ResultTime | undefined, arrival: ResultTime | undefined;
  let rejected = "";
  let trace: ((mark: TimerMark) => void) | undefined;
  let evaluated: number | undefined, issue = "";
  function placement(reason: string) { evaluated = clock(); issue = reason; }
  let timer = initialTimer();
  let snapshot = { timer, holds, settings, solves: [] as Solve[] };
  const listeners = new Set<() => void>();
  let latest = -Infinity;
  let held = false;
  let editing = false;
  function apply(next: Timer, observed = false) {
    if (next === timer) return;
    const { method, detection, start, stop } = next;
    if (trace && next.phase !== timer.phase && method === "camera") {
      const event = next.phase === "running" ? start : next.phase === "stopped" ? stop : null;
      trace({ phase: next.phase, at: clock(), kind: observed ? "observation" : "external", reason: next.reason,
        evidence: event?.evidence, confirmed: event?.confirmed });
    }
    let { solves } = snapshot;
    if (timer.phase === "running" && next.phase === "stopped" && start && stop) {
      solves = [...solves, { id: crypto.randomUUID?.() ?? String(solves.length + 1), completedAt: new Date().toISOString(), valid: true,
        elapsedMs: stop.evidence - start.evidence, method, detection, start, stop }];
    }
    if (timer.phase === "armed" && next.phase === "idle" && next.reason) rejected = next.reason;
    if (!start) departure = undefined;
    else if (method === "camera" && start !== timer.start) departure = { result: inference };
    if (!stop) arrival = undefined;
    else if (method === "camera" && stop !== timer.stop) arrival = { result: inference };
    const changed = next.phase !== timer.phase || next.readiness !== timer.readiness || next.method !== timer.method ||
      next.reason !== timer.reason || next.blocked !== timer.blocked || settings !== snapshot.settings || holds !== snapshot.holds;
    timer = next;
    if (!changed) return;
    snapshot = { timer, holds, settings, solves };
    listeners.forEach(listener => listener());
  }
  function invalidate(reason: string) {
    held = false;
    latest = clock();
    apply(timer.method === "keyboard" && timer.phase === "stopped" ? { ...timer, blocked: false } : interrupt(timer, reason));
  }
  function reset(method = timer.method) {
    latest = clock();
    held = false;
    rejected = "";
    apply({ ...initialTimer(method), since: latest, blocked: method === "camera" && inProgress(timer) });
  }
  function cameraLost(reason: string) {
    if (timer.method !== "camera") return;
    invalidate(reason);
    if (timer.phase !== "interrupted" && timer.readiness) apply({ ...timer, readiness: "" });
  }
  return {
    snapshot: () => snapshot,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    reset, invalidate, cameraLost,
    setTrace(listener?: (mark: TimerMark) => void) { trace = listener; },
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
    diagnostics: () => ({ frameTime, interval, inference, departure, arrival, rejected, motion: timer.motion, age: clock() - frameTime }),
    paint(phase: Timer["phase"], time: number) {
      if (timer.phase !== phase) return;
      if (timer.method === "camera") trace?.({ phase, kind: "paint", at: time, reason: "" });
      if (phase === "running" && departure) departure = { ...departure, paint: time };
      if (phase === "stopped" && arrival) arrival = { ...arrival, paint: time };
    },
    configureEvents(next: EventSettings) {
      if (inProgress(timer) || !startOptions.includes(next.start) || !stopOptions.includes(next.stop)) return;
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
      if (timer.phase === "running" || timer.phase === "armed" || !durations.includes(next.camera) || !durations.includes(next.keyboard)) return;
      const restart = timer.phase === "priming" && next[timer.method] !== holds[timer.method];
      holds = { ...next };
      try { localStorage.setItem(holdKey, JSON.stringify(holds)); } catch {}
      if (restart) {
        held = false;
        latest = clock();
        apply(initialTimer(timer.method));
      } else apply({ ...timer });
    },
    trialStarted() {
      if (timer.method !== "camera") return;
      if (timer.phase === "running") cameraLost("Diagnostic trial restarted detection");
      else if (timer.phase !== "interrupted") apply(initialTimer());
    },
    select(method: Method) {
      if (timer.method !== method && !inProgress(timer)) reset(method);
    },
    editing(value: boolean) {
      editing = value;
      if (value) invalidate("Sensor setup opened");
    },
    key(action: "down" | "up", now: number) {
      if (editing || timer.method !== "keyboard" || held === (action === "down") || now <= latest) return;
      latest = now;
      held = action === "down";
      apply(keyboard(timer, action, now, holds.keyboard));
    },
    tick(now: number) {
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
      frameTime = time;
      inference = completed;
      const gap = time - latest;
      latest = time;
      if (timer.phase === "running" && gap > stallMs) return cameraLost("Tracking stalled");
      if ((timer.phase === "priming" || timer.phase === "armed") && gap > maxAge) apply({ ...initialTimer(), reason: "Sensor observation gap" });
      apply(camera(timer, pair, pair.left.mode, time, now, holds.camera, aspect, settings, trace ? placement : undefined), true);
    },
  };
}

export type TimerSession = ReturnType<typeof createTimerSession>;
