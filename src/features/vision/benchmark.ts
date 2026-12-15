import { camera, initialTimer, interrupt, maxAge, stallMs, type Pair, type Timer } from "../timer/engine";
import type { EventSettings } from "../timer/palm-events";
import type { Tuning } from "./virtual-sensor";
import { invalidPoses, replayTrial, scenarios, type Mark, type Trial } from "./trial";

export function statistics(input: (number | null | undefined)[]) {
  const values = input.filter((x): x is number => x != null && Number.isFinite(x) && x >= 0).sort((a, b) => a - b);
  const n = values.length;
  if (!n) return null;
  const mean = values.reduce((a, b) => a + b, 0) / n;
  return { count: n, mean, median: (values[Math.floor((n - 1) / 2)] + values[Math.floor(n / 2)]) / 2,
    min: values[0], max: values[n - 1], p95: values[Math.ceil(0.95 * n) - 1],
    sd: Math.sqrt(values.reduce((sum, v) => sum + (v - mean) ** 2, 0) / n) };
}

function rate(times: number[]) {
  if (times.length < 2 || times.some((v, i) => !Number.isFinite(v) || (i && v <= times[i - 1]))) return null;
  return 1000 * (times.length - 1) / (times.at(-1)! - times[0]);
}

function difference(a?: number | null, b?: number | null) {
  return a == null || b == null || a < b ? null : a - b;
}

export function measurements(trial: Trial) {
  const frames = trial.rows.filter(r => r.sensor === "left");
  const delivered = trial.deliveries ?? [];
  const intervals = frames.slice(1).map((row, i) => row.time - frames[i].time);
  const marks = trial.marks ?? [];
  const events = marks.filter(e => e.kind === "observation" && e.evidence != null);
  const latency = (phase: Timer["phase"]) => statistics(events.filter(e => e.phase === phase).map(e => {
    const paint = marks[marks.indexOf(e) + 1];
    return paint?.kind === "paint" && paint.phase === phase ? difference(paint.at, e.evidence) : null;
  }));
  return {
    negotiated: trial.negotiated && trial.negotiated > 0 ? trial.negotiated : null,
    delivered: rate(delivered.map(f => f.time)), processed: rate(frames.flatMap(r => r.pipeline ? [r.pipeline.result] : [])),
    skipped: delivered.length ? delivered.filter(f => f.disposition !== "submitted").length : null,
    gaps: intervals.length ? intervals.filter(v => v > maxAge).length : null,
    distributions: {
      "Delivery interval": statistics(delivered.slice(1).map((f, i) => f.time - delivered[i].time)),
      "Observation interval": statistics(intervals),
      "Inference": statistics(frames.map(r => r.pipeline?.duration)),
      "Delivery to result": statistics(frames.map(r => difference(r.pipeline?.result, r.time))),
      "Age at eligibility": statistics(frames.map(r => difference(r.timing?.evaluated, r.time))),
      "Result to processed": statistics(frames.map(r => difference(r.pipeline?.processed, r.pipeline?.result))),
      "Evidence to confirmation": statistics(events.map(e => difference(e.confirmed, e.evidence))),
      "Confirmation to transition": statistics(events.map(e => difference(e.at, e.confirmed))),
      "Start evidence to paint callback": latency("running"),
      "Stop evidence to paint callback": latency("stopped"),
    },
  };
}

export function score(label: string, marks: Mark[]) {
  const phases = marks.filter(m => m.kind !== "paint").map(m => m.phase);
  const count = (phase: Timer["phase"]) => phases.filter(p => p === phase).length;
  const starts = count("running"), stops = count("stopped"), arms = count("armed");
  const invalid = invalidPoses.includes(label);
  const hold = ["armed hold", "flat placement"].includes(label);
  const noStop = ["manipulation", "one hand return"].includes(label);
  const repeated = label === "two solves";
  const expected = repeated ? 2 : 1;
  const solve = !invalid && !hold && !noStop;
  let running = false, duplicates = 0;
  for (const phase of phases) {
    if ((phase === "running" && running) || (phase === "stopped" && !running)) duplicates++;
    if (phase === "running") running = true;
    if (phase === "stopped" || phase === "interrupted" || phase === "idle") running = false;
  }
  const interrupted = count("interrupted") > 0;
  const success = starts === expected && stops === expected && !duplicates && !interrupted;
  return {
    "Primed": invalid ? null : count("priming") >= expected,
    "Armed": invalid ? null : arms >= expected,
    "Successful sequences": solve ? success : null,
    "Missed starts": !invalid && !hold && arms >= expected ? starts < expected : null,
    "Missed stops": solve && starts >= expected ? stops < expected : null,
    "False starts": hold && arms ? starts > 0 : null,
    "False stops": noStop && starts ? stops > 0 : null,
    "Invalid placements rejected": invalid ? !count("priming") && !arms && !starts && !stops : null,
    "Same region rejected": label === "same region" ? !count("priming") && !arms && !starts && !stops : null,
    "One hand rejected": label === "one hand return" && starts ? !stops : null,
    "Recovered after occlusion": label === "occlusion" ? success : null,
    "Repeated solves completed": repeated ? success : null,
    "Duplicate transitions": duplicates > 0,
    "Interrupted": interrupted,
  };
}

export function reliability(trials: { label: string; verified?: boolean; marks?: Mark[] }[]) {
  const labeled = trials.filter(t => t.verified && scenarios.includes(t.label) && t.marks);
  const results = new Map<string, { hits: number; total: number }>();
  for (const trial of labeled) {
    for (const [key, value] of Object.entries(score(trial.label, trial.marks!))) {
      if (value === null) continue;
      const counter = results.get(key) ?? { hits: 0, total: 0 };
      counter.total++;
      if (value) counter.hits++;
      results.set(key, counter);
    }
  }
  return { count: labeled.length, results };
}

export function replayTiming(trial: Trial, settings: Tuning, hold: number, tuning: EventSettings) {
  const rows = replayTrial(trial, settings);
  let timer = initialTimer();
  const marks: Mark[] = [];
  const external = trial.marks?.filter(m => m.kind === "external") ?? [];
  let cursor = 0, previous = -Infinity, accepted = 0, starts = 0, arrivals = 0;
  function transition(next: Timer, time: number, after: number, kind: Mark["kind"]) {
    if (next.phase !== timer.phase) {
      const event = next.phase === "running" ? next.start : next.phase === "stopped" ? next.stop : null;
      marks.push({ at: time, after, phase: next.phase, reason: next.reason, kind, evidence: event?.evidence, confirmed: event?.confirmed });
    }
    timer = next;
  }
  function reading(row: typeof rows[number]): Pair["left"] {
    const { decision, time, fresh, placement, feature } = row;
    return { raw: decision?.raw ?? "unknown", stable: decision?.stable ?? "unknown", phase: decision?.phase,
      fresh, placement, motion: decision?.motion, feature: feature ?? undefined, observedAtMs: time,
      evidenceAtMs: decision?.evidenceAtMs ?? null, confirmedAtMs: decision?.confirmedAtMs ?? null };
  }
  for (let i = 0; i <= rows.length; i += 2) {
    while (external[cursor]?.after === i / 2) {
      const mark = external[cursor++];
      if (mark.phase === "interrupted") transition(interrupt(timer, mark.reason), mark.at, i / 2, "external");
      else if (mark.phase === "idle" && (!mark.reason || timer.phase === "priming" || timer.phase === "armed"))
        transition(initialTimer(), mark.at, i / 2, "external");
    }
    if (i === rows.length) break;
    const { time, age, aspect } = rows[i];
    const gap = time - previous;
    previous = time;
    if (gap > stallMs && timer.phase === "running") transition(interrupt(timer, "Tracking stalled"), time, i / 2, "external");
    if (gap > maxAge && (timer.phase === "priming" || timer.phase === "armed")) transition(initialTimer(), time, i / 2, "external");
    const pair = { left: reading(rows[i]), right: reading(rows[i + 1]) };
    const next = camera(timer, pair, "standard", time, time + age, hold, aspect, tuning, issue => { if (!issue) accepted++; });
    if (next.motion?.left.candidate === time || next.motion?.right.candidate === time) starts++;
    if (next.motion?.arrival === time) arrivals++;
    transition(next, time, i / 2, "observation");
  }
  return { rows, marks, accepted, rejected: rows.length / 2 - accepted, starts, arrivals };
}
