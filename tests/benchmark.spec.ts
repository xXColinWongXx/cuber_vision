import { expect, test } from "@playwright/test";
import { measurements, statistics, reliability, replayTiming, score } from "../src/features/vision/benchmark";
import { createTrialRecorder, parseTrial, type Mark } from "../src/features/vision/trial";
import { createTimerSession } from "../src/features/timer/session";
import { defaultEvents } from "../src/features/timer/palm-events";
import { createContactClassifier } from "../src/features/vision/contact";
import { initialRegions } from "../src/features/calibration/geometry";
import { calibrationObservation, flatReference } from "./support/calibration-observations";

const setup = { camera: { width: 640, height: 480 }, sensitivity: "balanced" as const, regions: initialRegions };

function record(interrupted = false) {
  let now = 0;
  const timer = createTimerSession(() => now);
  timer.configure({ camera: 500, keyboard: 500 });
  const trial = createTrialRecorder(() => now);
  const classifier = createContactClassifier(setup);
  trial.begin(0, "normal solve");
  trial.tick(3000, timer);
  function sample(time: number, shift = 0, missing = false) {
    const observation = calibrationObservation(time, time, shift);
    if (missing) observation.hands = [];
    observation.inferenceStartMs = time + 1;
    observation.inferenceEndMs = time + 5;
    trial.deliver(observation.frame, "submitted");
    now = time + 6;
    const pair = classifier.observe(observation, now, flatReference);
    const before = timer.snapshot().timer.phase;
    timer.observe(pair, time, now, 0.75, time + 5);
    trial.append(pair, setup, time, now, timer, observation, 30);
    const phase = timer.snapshot().timer.phase;
    if (phase !== before) timer.paint(phase, now + 10);
  }
  for (let time = 3000; time <= 4000; time += 50) sample(time);
  sample(4050, 0.012);
  sample(4100, 0.012);
  sample(4150, 0, true);
  if (interrupted) timer.cameraLost("Camera off");
  else { sample(4500); sample(4550); }
  trial.stop();
  const json = JSON.stringify(trial.data());
  expect(json).not.toMatch(/worldLandmarks|normal":|anchors|deviceId|bitmap|polygon|audio/);
  return { trial: parseTrial(json), timer };
}

test("nearest-rank p95, even median, population deviation and missing measurements", () => {
  expect(statistics([])).toBeNull();
  expect(statistics([null, NaN, -1, undefined, Infinity])).toBeNull();
  expect(statistics([0, 2, 4, 6])).toEqual({ min: 0, max: 6, median: 3, mean: 3, count: 4, sd: Math.sqrt(5), p95: 6 });
  expect(statistics(Array.from({ length: 20 }, (_, i) => i + 1))?.p95).toBe(19);
  const { trial } = record();
  expect(measurements({ ...trial, rows: [], deliveries: [], negotiated: undefined })).toMatchObject({
    negotiated: null, delivered: null, processed: null, skipped: null, gaps: null,
  });
});

test("worker, evaluation, confirmation, transition and paint remain in relative page time", () => {
  const { trial } = record();
  expect(trial.rows[0].pipeline).toMatchObject({ started: 1, finished: 5, result: 5, processed: 6 });
  expect(trial.rows[0].timing?.evaluated).toBe(6);
  expect(trial.marks?.find(m => m.phase === "running")).toMatchObject({ at: 1106, evidence: 1050, confirmed: 1100 });
  const metrics = measurements(trial);
  expect(metrics.gaps).toBe(1);
  expect(metrics.distributions["Start evidence to paint callback"]?.median).toBe(66);
  expect(metrics.distributions["Evidence to confirmation"]).toMatchObject({ count: 2, median: 50 });
  expect(metrics.distributions["Age at eligibility"]?.median).toBe(6);
  expect(metrics.distributions["Confirmation to transition"]?.median).toBe(6);
});

test("replay is isolated, deterministic and preserves missing hands and interruption", () => {
  const { timer, trial } = record();
  const run = () => replayTiming(trial, setup, 500, defaultEvents);
  const first = run();
  expect(first).toEqual(run());
  expect(first.rows.filter(r => !r.feature)).toHaveLength(2);
  expect(first.marks.map(m => m.phase)).toEqual(["priming", "armed", "running", "stopped"]);
  expect(first.marks.at(-1)?.evidence).toBe(1500);
  expect(replayTiming(trial, setup, 500, { start: 0.15, stop: 0.9 }).marks.some(m => m.phase === "running")).toBe(false);
  expect(timer.snapshot().solves.map(s => s.elapsedMs)).toEqual([450]);
  const stopped = record(true).trial;
  expect(replayTiming(stopped, setup, 500, defaultEvents).marks.at(-1)).toMatchObject({ phase: "interrupted", reason: "Camera off" });
  expect(() => parseTrial(JSON.stringify({ ...trial, rows: trial.rows.slice(1) }))).toThrow();
  expect(() => parseTrial(JSON.stringify({ ...trial, rows: trial.rows.toReversed() }))).toThrow();
});

function marks(...phases: Mark["phase"][]): Mark[] {
  return phases.map((phase, i) => ({ phase, kind: "observation", at: i, after: i, reason: "" }));
}

test("only confirmed actions enter their applicable populations", () => {
  const armed = marks("priming", "armed");
  const solve = marks("priming", "armed", "running", "stopped");
  const session = reliability([
    { label: "normal solve", marks: solve }, { label: "synthetic", verified: true, marks: solve },
    { label: "normal solve", verified: true, marks: armed }, { label: "normal solve", verified: true, marks: solve },
    { label: "one hand return", verified: true, marks: solve }, { label: "same region", verified: true, marks: [] },
  ]);
  expect(session.count).toBe(4);
  expect(session.results.get("Missed starts")).toEqual({ hits: 1, total: 3 });
  expect(session.results.get("False stops")).toEqual({ hits: 1, total: 1 });
  expect(session.results.get("Successful sequences")).toEqual({ hits: 1, total: 2 });
  expect(session.results.get("Invalid placements rejected")).toEqual({ hits: 1, total: 1 });
  expect(session.results.has("False starts")).toBe(false);
  expect(score("armed hold", solve)["False starts"]).toBe(true);
  expect(score("two solves", [...solve, ...solve])["Repeated solves completed"]).toBe(true);
  expect(score("occlusion", solve)["Recovered after occlusion"]).toBe(true);
  expect(score("normal solve", marks("running", "interrupted"))["Missed stops"]).toBe(true);
  expect(score("normal solve", marks("running", "stopped", "stopped"))["Duplicate transitions"]).toBe(true);
});

test("delivery storage is bounded and a truncated trial cannot be labeled", () => {
  const trial = createTrialRecorder();
  const observation = calibrationObservation(1, 3000);
  trial.begin(0, "normal solve");
  trial.tick(3000);
  trial.append(createContactClassifier(setup).observe(observation, 3005), setup, 3000, 3005);
  for (let i = 0; i < 18001; i++) trial.deliver({ ...observation.frame, observedAtMs: 3000 + i }, "busy");
  expect(trial.data()?.deliveries).toHaveLength(18000);
  expect(trial.snapshot()).toBe("Ready");
  expect(trial.verify()).toBe(false);
});

test("an armed hold ends hands-free and requires a separate explicit verification", () => {
  const trial = createTrialRecorder();
  const timer = createTimerSession();
  const observation = calibrationObservation(1, 3000);
  trial.begin(0, "armed hold");
  trial.tick(3000, timer);
  trial.append(createContactClassifier(setup).observe(observation, 3005), setup, 3000, 3005, timer, observation, 30, true);
  trial.tick(12999);
  expect(trial.snapshot()).toBe("Recording");
  trial.tick(13000);
  expect(trial.snapshot()).toBe("Ready");
  expect(trial.data()?.verified).toBeUndefined();
  expect(trial.verify()).toBe(true);
  expect(trial.verify()).toBe(false);
  trial.discard();
  expect(trial.data()).toBeNull();
});
