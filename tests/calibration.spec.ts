import { expect, test } from "@playwright/test";
import { assignHands, changeRegion, initialRegions, palmGeometry, sourcePoint, validRegions } from "../src/features/calibration/geometry";
import { createCollector, type ReferenceKind } from "../src/features/calibration/sampling";
import { createCalibrationController } from "../src/features/calibration/calibration-controller";
import { cameraChanged, loadProfile, parseProfile, saveProfile, type CalibrationProfile } from "../src/features/calibration/profile";
import { calibrationObservation } from "./support/calibration-observations";

const camera = { width: 640, height: 480, deviceId: "synthetic", facingMode: "user" };
function reference(kind: ReferenceKind, noisy = false) {
  const collector = createCollector(kind, initialRegions, 1, 640, 480, 1500);
  for (let i = 0; i <= 15; i++) collector.push(calibrationObservation(i + 1, i * 100 + 100, kind === "release" ? Math.max(0, i - 4) * 0.01 : noisy ? (i % 2 ? 0.05 : -0.05) : 0));
  return collector.snapshot();
}
function profile(): CalibrationProfile {
  return { version: 1, model: "hand-landmarker-float16-1/tasks-vision-1.3.0", createdAt: "2026-12-11T15:00:00.000Z", regions: structuredClone(initialRegions), camera, references: { rest: reference("rest").result!, hover: reference("hover").result!, release: reference("release").result! } };
}

test("sensor bounds, minimum dimensions, gap and pointer transforms", () => {
  expect(validRegions(initialRegions)).toBe(true);
  for (const left of [{ ...initialRegions.left, x: -0.01 }, { ...initialRegions.left, width: 0.1 }, { ...initialRegions.left, width: NaN }, { ...initialRegions.left, x: 0.55 }, { ...initialRegions.left, y: 0.9 }]) expect(validRegions({ ...initialRegions, left })).toBe(false);
  const bounds = { left: 10, top: 20, width: 400, height: 400 };
  expect(sourcePoint({ x: 110, y: 220 }, bounds, { width: 1920, height: 1080 }, false)).toEqual({ x: 0.25, y: 0.5 });
  expect(sourcePoint({ x: 110, y: 220 }, bounds, { width: 1920, height: 1080 }, true)).toEqual({ x: 0.75, y: 0.5 });
  expect(sourcePoint({ x: 110, y: 220 }, { ...bounds, width: 0 }, camera, false)).toBeNull();
  expect(changeRegion(initialRegions, "left", initialRegions.left, { x: 0.02, y: -0.05 }, false, false)?.left.x).toBeCloseTo(0.1);
  const resized = changeRegion(initialRegions, "left", initialRegions.left, { x: -0.03, y: 0.01 }, true, true)!;
  expect(resized.left.x).toBeCloseTo(0.05);
  expect(resized.left.width).toBeCloseTo(0.35);
  expect(changeRegion(initialRegions, "left", initialRegions.left, { x: 1, y: 0 }, false, false)).toBeNull();
});

test("palm geometry accounts for image aspect and rejects invalid or degenerate landmarks", () => {
  const hand = calibrationObservation(1, 100).hands[0];
  const palm = palmGeometry(hand, 640, 480)!;
  expect(palm.width).toBeCloseTo(0.08);
  expect(palm.length).toBeCloseTo(Math.hypot(0.012, 0.11 * 0.75));
  expect(Math.hypot(...palm.normal)).toBeCloseTo(1);
  expect(palmGeometry(hand, 640, 640)!.length).toBeGreaterThan(palm.length);
  hand.landmarks[0].x = NaN;
  expect(palmGeometry(hand, 640, 480)).toBeNull();
  hand.landmarks = Array.from({ length: 21 }, () => ({ x: 0.2, y: 0.2, z: 0, visibility: 0 }));
  expect(palmGeometry(hand, 640, 480)).toBeNull();
  expect(palmGeometry({ ...hand, landmarks: [] }, 640, 480)).toBeNull();
});

test("assignment ignores detection order and rejects ambiguous or missing hands", () => {
  const palms = calibrationObservation(1, 100).hands.map((hand) => palmGeometry(hand, 640, 480)!);
  const assigned = assignHands(palms, initialRegions, 0.75)!;
  expect(assigned.left.center.x).toBeLessThan(assigned.right.center.x);
  expect(assignHands([...palms].reverse(), initialRegions, 0.75)).toEqual(assigned);
  expect(assignHands([palms[0]], initialRegions, 0.75)).toBeNull();
  expect(assignHands([palms[0], palms[0]], initialRegions, 0.75)).toBeNull();
  const crossing = { ...palms[0], center: { x: 0.5, y: 0.5 } };
  expect(assignHands([crossing, crossing], initialRegions, 0.75, assigned, true)).toBeNull();
});

for (const kind of ["rest", "hover", "release"] as const) test(`${kind} captures bounded derived summaries`, () => {
  const sample = reference(kind);
  expect(sample.failure).toBeNull();
  expect(sample.result?.count).toBe(16);
  expect(sample.result?.durationMs).toBe(1500);
  expect(sample.result?.left.mean).toHaveLength(10);
  if (kind === "release") {
    expect(sample.result!.left.departureMs).toBeGreaterThanOrEqual(400);
    expect(sample.result!.left.peakVelocity).toBeGreaterThan(0);
    expect(sample.result!.left.displacement).toBeGreaterThan(0.5);
  } else expect(sample.result!.left.stability).toBeLessThan(0.001);
});

test("rejects unstable, insufficient, lost and irregular observations", () => {
  expect(reference("rest", true).failure).toContain("moved too much");
  const insufficient = createCollector("rest", initialRegions, 1, 640, 480, 1500);
  for (let i = 0; i <= 5; i++) insufficient.push(calibrationObservation(i + 1, 100 + i * 300));
  expect(insufficient.snapshot().failure).toContain("Not enough");
  for (const mode of ["gap", "backwards", "loss", "session", "dimensions", "discontinuity"]) {
    const collector = createCollector("rest", initialRegions, 1, 640, 480);
    collector.push(calibrationObservation(1, 100));
    const next = calibrationObservation(2, mode === "gap" ? 1000 : mode === "backwards" ? 90 : 200);
    if (mode === "loss") next.hands = [];
    if (mode === "session") next.sessionId = 2;
    if (mode === "dimensions") next.frame.width = 1280;
    if (mode === "discontinuity") next.frame.discontinuity = true;
    collector.push(next);
    expect(collector.snapshot().failure).not.toBeNull();
  }
});

test("duplicate frames do not accumulate and release must contain actual observed movement", () => {
  const collector = createCollector("release", initialRegions, 1, 640, 480, 1500);
  collector.push(calibrationObservation(1, 100));
  collector.push(calibrationObservation(1, 100));
  expect(collector.snapshot().count).toBe(1);
  for (let i = 1; i <= 15; i++) collector.push(calibrationObservation(i + 1, i * 100 + 100));
  expect(collector.snapshot().failure).toContain("Movement was too small");
});

test("profile round trip strips unrelated data and rejects malformed or unsupported profiles", () => {
  const valid = profile();
  expect(parseProfile(JSON.stringify(valid))).toEqual(valid);
  expect(parseProfile(JSON.stringify({ ...valid, rawLandmarks: [1, 2, 3] }))).toEqual(valid);
  for (const value of ["{", "null", JSON.stringify({ ...valid, version: 99 }), JSON.stringify({ ...valid, references: {} }), JSON.stringify({ ...valid, camera: { ...camera, width: -1 } })]) expect(parseProfile(value)).toBeNull();
  const invalid = structuredClone(valid);
  invalid.references.rest.left.mean[2] = 0;
  expect(parseProfile(JSON.stringify(invalid))).toBeNull();
  let stored = "";
  expect(saveProfile({ setItem: (_, value) => { stored = value; } }, valid)).toBe(true);
  expect(loadProfile({ getItem: () => stored }).profile).toEqual(valid);
  expect(loadProfile({ getItem: () => { throw new Error(); } }).message).toContain("unavailable");
  expect(saveProfile({ setItem: () => { throw new Error(); } }, valid)).toBe(false);
  expect(cameraChanged(camera, { ...camera })).toBe(false);
  expect(cameraChanged(camera, { ...camera, width: 1280 })).toBe(true);
  expect(cameraChanged(camera, { ...camera, deviceId: "different" })).toBe(true);
});

test("workflow preserves saved profiles on cancellation and lifecycle changes", () => {
  let time = 100;
  const controller = createCalibrationController(() => time);
  const saved = profile();
  controller.configure(camera);
  controller.setTracking(true);
  controller.restore(saved, "Saved");
  controller.begin();
  controller.next();
  controller.next();
  controller.observe(calibrationObservation(1, time));
  controller.collect();
  expect(controller.snapshot().collecting).toBe(true);
  time += 5000; controller.tick();
  controller.observe(calibrationObservation(2, time));
  controller.tick();
  expect(controller.snapshot().count).toBe(1);
  controller.setTracking(false);
  expect(controller.snapshot().collecting).toBe(false);
  expect(controller.snapshot().saved).toEqual(saved);
  expect(controller.profile()).toBeNull();
  controller.configure({ ...camera, deviceId: "other" });
  expect(controller.snapshot().mismatch).toBe(true);
  controller.begin();
  controller.cancel();
  expect(controller.snapshot().saved).toEqual(saved);
});

test("complete workflow accepts only fresh samples and permits stage repeats", () => {
  let time = 100, sequence = 1;
  const controller = createCalibrationController(() => time);
  controller.configure(camera);
  controller.setTracking(true);
  controller.begin(); controller.next(); controller.next(); controller.setDuration(1500);
  for (const kind of ["rest", "hover", "release"] as const) {
    controller.observe(calibrationObservation(sequence++, time));
    controller.collect();
    time += 5000; controller.tick();
    if (kind === "release") {
      for (let i = 0; i <= 10; i++) { controller.observe(calibrationObservation(sequence++, time)); controller.tick(); time += 100; }
      expect(controller.snapshot().capturePhase).toBe("moving");
    }
    for (let i = 0; i <= 15; i++) {
      time += 100;
      controller.observe(calibrationObservation(sequence++, time, kind === "release" ? i * 0.01 : 0));
      controller.tick();
    }
    expect(controller.snapshot().references[kind]).toBeDefined();
    controller.next();
  }
  expect(controller.profile()).not.toBeNull();
  controller.repeat("hover");
  expect(controller.snapshot().references.rest).toBeDefined();
  expect(controller.snapshot().references.hover).toBeUndefined();
  expect(controller.snapshot().references.release).toBeUndefined();
  expect(controller.profile()).toBeNull();
});
