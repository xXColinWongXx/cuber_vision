import { expect, test } from "@playwright/test";
import { makeObservation, type HandDetector, type HandObservation, type InferenceResult } from "../src/features/vision/hand-observation";
import { createTrackingSession, type TrackingState } from "../src/features/vision/tracking-session";
import { displayPoint, handConnections } from "../src/features/vision/draw-hands";
import type { VideoFrameObservation } from "../src/features/camera/observe-video-frames";

const frame = (sequence: number, time: number): VideoFrameObservation => ({ source: "video-frame", sequence, observedAtMs: time, mediaTimeSeconds: sequence / 30, width: 640, height: 480, presentedFrames: sequence, discontinuity: false });
const result = (count = 0): InferenceResult => ({ inferenceDurationMs: 4, result: { landmarks: Array.from({ length: count }, () => Array.from({ length: 21 }, (_, i) => ({ x: i / 21, y: 0.5, z: -0.1, visibility: 0 }))), worldLandmarks: [], handedness: [[{ categoryName: "Left", displayName: "Left", score: 0.9, index: 0 }]], handednesses: [] } });
const flush = async () => { for (let i = 0; i < 8; i++) await Promise.resolve(); };
const video = {} as HTMLVideoElement;

for (const count of [0, 1, 2]) {
  test(`observation retains ${count} detections and independent source clocks`, () => {
    const inference = result(count);
    inference.result.worldLandmarks = inference.result.landmarks;
    const source = frame(1, 10);
    const observation = makeObservation(7, source, 12, 20, inference);
    expect(observation).toMatchObject({ sessionId: 7, frame: source, inferenceTimestampMs: 12, completedAtMs: 20, inferenceDurationMs: 4, frameToResultMs: 10 });
    expect(observation.hands).toHaveLength(count);
    if (count) {
      expect(observation.hands[0].landmarks).toHaveLength(21);
      expect(observation.hands[0].worldLandmarks).toBe(inference.result.worldLandmarks[0]);
      expect(observation.hands[0].handedness[0].score).toBe(0.9);
      expect(observation.hands[0].detectionIndex).toBe(0);
    }
  });
}

test("rejects incomplete/nonfinite landmarks and caps detections at two", () => {
  const inference = result(3);
  expect(makeObservation(1, frame(1, 1), 1, 2, inference).hands).toHaveLength(2);
  inference.result.landmarks[0][0].x = NaN;
  inference.result.landmarks[1].pop();
  expect(makeObservation(1, frame(1, 1), 1, 2, inference).hands).toEqual([]);
});

test("single-flight scheduling drops busy frames, deduplicates, and enforces increasing timestamps", async () => {
  let time = 100;
  const calls: number[] = [];
  let complete!: (value: InferenceResult) => void;
  let closes = 0;
  const observations: (HandObservation | null)[] = [];
  const detector: HandDetector = { detect: async (_, timestamp) => { calls.push(timestamp); return new Promise((resolve) => { complete = resolve; }); }, close: () => { closes++; } };
  const session = createTrackingSession(async () => detector, () => {}, (value) => observations.push(value), () => time);
  await flush();
  session.process(video, frame(1, 100));
  session.process(video, frame(1, 100));
  time = 140;
  session.process(video, frame(2, 140));
  expect(calls).toEqual([100]);
  complete(result(2));
  await flush();
  time = 180;
  session.process(video, frame(3, 90));
  expect(calls[1]).toBeGreaterThan(calls[0]);
  complete(result(0));
  await flush();
  expect(observations.at(-1)?.hands).toEqual([]);
  expect(session.diagnostics()).toMatchObject({ skipped: 1, observedFps: 25, processedFps: 25, inferenceMs: 4, latencyP95Ms: 90, hands: 0, presentationGaps: 0 });
  session.stop();
  expect(closes).toBe(1);
  expect(observations.at(-1)).toBeNull();
  session.process(video, frame(4, 220));
  expect(calls).toHaveLength(2);
});

test("late initialization and late inference cannot publish after stop", async () => {
  let resolveInit!: (value: HandDetector) => void;
  let resolveResult!: (value: InferenceResult) => void;
  let closes = 0;
  const states: TrackingState[] = [];
  const observations: (HandObservation | null)[] = [];
  const detector: HandDetector = { detect: async () => new Promise((resolve) => { resolveResult = resolve; }), close: () => { closes++; } };
  const first = createTrackingSession(async () => new Promise((resolve) => { resolveInit = resolve; }), (state) => states.push(state), () => {});
  first.stop();
  resolveInit(detector);
  await flush();
  expect(closes).toBe(1);
  expect(states.map((state) => state.status)).toEqual(["loading"]);
  const second = createTrackingSession(async () => detector, () => {}, (value) => observations.push(value), () => 100);
  await flush();
  second.process(video, frame(1, 100));
  second.stop();
  resolveResult(result(1));
  await flush();
  expect(observations).toEqual([null]);
  expect(closes).toBe(2);
});

test("failed initialization and inference release resources and permit a new session", async () => {
  const states: TrackingState[] = [];
  createTrackingSession(async () => { throw new Error("Asset failed"); }, (value) => states.push(value), () => {});
  await flush();
  expect(states.at(-1)).toEqual({ status: "error", message: "Asset failed" });
  let closes = 0;
  const session = createTrackingSession(async () => ({ detect: async () => { throw new Error("Inference failed"); }, close: () => { closes++; } }), (value) => states.push(value), () => {}, () => 100);
  await flush();
  session.process(video, frame(1, 100));
  await flush();
  expect(states.at(-1)?.status).toBe("error");
  expect(closes).toBe(1);
});

test("stale detections expire, rolling measurements expire, and presentation gaps are distinct", async () => {
  let time = 100;
  const observations: (HandObservation | null)[] = [];
  const session = createTrackingSession(async () => ({ detect: async () => result(1), close() {} }), () => {}, (value) => observations.push(value), () => time);
  expect(session.diagnostics().hands).toBeNull();
  await flush();
  session.process(video, frame(1, 100));
  await flush();
  time = 150;
  session.process(video, frame(4, 150));
  await flush();
  expect(session.diagnostics()).toMatchObject({ hands: 1, presentationGaps: 2, observedFps: 20 });
  time = 700;
  expect(session.diagnostics().hands).toBeNull();
  expect(observations.at(-1)).toBeNull();
  time = 2200;
  expect(session.diagnostics()).toMatchObject({ observedFps: null, processedFps: null, inferenceP95Ms: null });
  session.stop();
});

test("maps native, portrait and letterboxed source coordinates without changing source data", () => {
  expect(displayPoint(0.25, 0.5, 640, 480, 320, 240, false)).toEqual({ x: 80, y: 120 });
  expect(displayPoint(0.25, 0.5, 640, 480, 320, 240, true)).toEqual({ x: 240, y: 120 });
  expect(displayPoint(0, 0, 1920, 1080, 400, 400, false)).toEqual({ x: 0, y: 87.5 });
  expect(displayPoint(0, 0, 480, 640, 400, 400, false)).toEqual({ x: 50, y: 0 });
  expect(handConnections).toHaveLength(21);
  expect(new Set(handConnections.flat()).size).toBe(21);
  expect(handConnections).toContainEqual([0, 17]);
});

test("rounded 30 Hz and 60 Hz callbacks sustain the submission target with an idle worker", async () => {
  for (const fps of [30, 60]) {
    let time = 0;
    const session = createTrackingSession(async () => ({ detect: async () => result(), close() {} }), () => {}, () => {}, () => time);
    await flush();
    let submitted = 0;
    for (let i = 0; i < fps * 3; i++) {
      time = Math.round(1000 * i / fps);
      if (session.process(video, frame(i + 1, time)) === "submitted") submitted++;
      await flush();
    }
    expect(submitted).toBe(90);
    session.stop();
  }
});
