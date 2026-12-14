import type { TimerSession } from "../timer/session";
import { sensors, type Sensor } from "../calibration/geometry";
import type { ContactObservation } from "./contact";
import { createVirtualSensor, virtualLimits, type Feature, type Tuning, type VirtualSetup } from "./virtual-sensor";

const maxRows = 1800;
export const labels = ["resting", "hovering", "moving", "releasing", "returning"];
type Row = {
  placement?: ContactObservation["placement"];
  timing?: ReturnType<TimerSession["trialFrame"]>;
  evidence: number | null; confirmation: number | null; time: number; sensor: Sensor; feature: Feature | null; fresh: boolean; age: number;
  raw: string; stable: string; reason: string; phase?: string; motion: ContactObservation["motion"];
};
type Trial = { version: 1; label: string; aspect: number; settings: Tuning; rows: Row[] };

export function createTrialRecorder() {
  let trial: Trial | null = null;
  let start = 0;
  let label = labels[0];
  let status = "Idle";
  const listeners = new Set<() => void>();
  function publish(next: string) {
    if (next === status) return;
    status = next;
    listeners.forEach(listener => listener());
  }
  function stop() {
    if (status === "Recording" || status.startsWith("Starting")) publish(trial?.rows.length ? "Ready" : "Idle");
  }
  function tick(now: number) {
    if (status.startsWith("Starting")) {
      if (now >= start) { publish("Recording"); return true; }
      publish("Starting in " + Math.ceil((start - now) / 1000));
    }
    if (status === "Recording" && now - start >= 30000) stop();
    return false;
  }
  return {
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    snapshot: () => status,
    begin(now: number, name: string) {
      label = name;
      trial = null;
      start = now + 3000;
      publish("Starting in 3");
    },
    tick, stop,
    append(reading: Record<Sensor, ContactObservation>, setup: VirtualSetup, time: number, now: number, timer?: TimerSession) {
      if (status !== "Recording" || time < start || now - start >= 30000) return;
      const { sensitivity, placement, tolerance, camera } = setup;
      trial ??= { version: 1, label, aspect: camera.height / camera.width, settings: { sensitivity, placement: placement ?? virtualLimits.placement, tolerance: tolerance ?? virtualLimits.tolerance }, rows: [] };
      for (const sensor of sensors) {
        const { feature, fresh, raw, stable, reason, phase, motion, evidenceAtMs, confirmedAtMs } = reading[sensor];
        trial.rows.push({
          placement: reading[sensor].placement,
          timing: sensor === "left" ? timer?.trialFrame(start) : undefined,
          evidence: evidenceAtMs === null ? null : evidenceAtMs - start,
          confirmation: confirmedAtMs === null ? null : confirmedAtMs - start,
          time: time - start, age: now - time, sensor, feature: feature ?? null, fresh, raw, stable, reason, phase, motion });
      }
      if (trial.rows.length >= maxRows) stop();
    },
    data: () => trial,
    discard() { trial = null; publish("Idle"); },
  };
}

export function replayTrial(json: string, settings: Tuning) {
  if (json.length > 3000000) throw Error("Oversized trial");
  const { version, aspect, rows, label } = JSON.parse(json) as Trial;
  if (version !== 1 || !labels.includes(label) || !Number.isFinite(aspect) || aspect <= 0 || !Array.isArray(rows) || !rows.length || rows.length > maxRows) throw Error("Invalid trial");
  const channels = { left: createVirtualSensor(settings, aspect), right: createVirtualSensor(settings, aspect) };
  const times = { left: -1, right: -1 };
  return rows.map(({ time, sensor, feature, fresh, stable, age, placement }) => {
    if (!sensors.includes(sensor) || !Number.isFinite(time) || !Number.isFinite(age) || age < 0 || time < 0 || time > 30000 || time <= times[sensor] || typeof fresh !== "boolean") throw Error("Invalid sequence");
    times[sensor] = time;
    if (feature !== null && (![feature.x, feature.y, feature.width, feature.area, feature.step].every(Number.isFinite) ||
      typeof feature.reacquired !== "boolean" || feature.step < 0 || (feature.angle !== undefined && !Number.isFinite(feature.angle)) || feature.width <= 0 || feature.area < 0 || feature.area > 1)) throw Error("Invalid feature");
    if (placement && (!Number.isInteger(placement.id) || !["Left", "Right"].includes(placement.label) ||
      ![placement.assigned, placement.inside, placement.matched].every(v => typeof v === "boolean") ||
      !Array.isArray(placement.curls) || placement.curls.length !== 4 || !placement.curls.every(Number.isFinite) ||
      !Number.isInteger(placement.extended) || (placement.deviation !== null && !Number.isFinite(placement.deviation)))) throw Error("Invalid posture");
    const decision = channels[sensor].evaluate(fresh ? feature : null, time);
    return { time, age, placement, sensor, label, fresh, aspect, feature, original: stable, stable: decision?.stable ?? "unknown", decision };
  });
}
