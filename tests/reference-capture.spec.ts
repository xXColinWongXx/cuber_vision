import { expect, test } from "@playwright/test";
import { createReferenceCapture } from "../src/features/calibration/reference-capture";
import { initialRegions, changeRegion, sourcePoint } from "../src/features/calibration/geometry";
import { displayPoint } from "../src/features/camera/preview-transform";
import { calibrationObservation } from "./support/calibration-observations";

for (const kind of ["rest", "hover"] as const) test(`${kind} prepares with no hands, waits, then captures automatically`, () => {
  let time = 0, sequence = 1;
  const capture = createReferenceCapture(kind, initialRegions, 1500, 5000, () => time);
  const empty = calibrationObservation(sequence++, time); empty.hands = [];
  capture.observe(empty);
  expect(capture.snapshot()).toMatchObject({ phase: "preparing", countdown: 5 });
  time = 4000; capture.tick();
  expect(capture.snapshot().countdown).toBe(1);
  time = 5000; capture.tick();
  expect(capture.snapshot().phase).toBe("waiting");
  for (let i = 0; i <= 15; i++) { capture.observe(calibrationObservation(sequence++, time)); time += 100; }
  expect(capture.snapshot().phase).toBe("success");
  expect(capture.snapshot().result?.count).toBe(16);
});

test("release holds stable, prompts explicitly, and records convergence outside the regions", () => {
  let time = 0, sequence = 1;
  const capture = createReferenceCapture("release", initialRegions, 1500, 5000, () => time);
  time = 5000; capture.tick();
  for (let i = 0; i <= 10; i++) { capture.observe(calibrationObservation(sequence++, time)); time += 100; }
  expect(capture.snapshot()).toMatchObject({ phase: "moving", message: "MOVE NOW", count: 0 });
  for (let i = 1; i <= 15; i++) {
    const observation = calibrationObservation(sequence++, time, i * 0.012);
    observation.hands.forEach((hand, index) => hand.landmarks.forEach((point) => { point.x += (index ? -1 : 1) * i * 0.016; }));
    if (i % 2) observation.hands.reverse();
    capture.observe(observation); time += 100;
  }
  expect(capture.snapshot().phase).toBe("success");
  expect(capture.snapshot().result?.durationMs).toBe(1500);
  expect(capture.snapshot().result!.left.displacement).toBeGreaterThan(1);
});

test("brief loss retries resting placement without resetting preparation; long waits and cancellation end capture", () => {
  let time = 5000;
  const capture = createReferenceCapture("rest", initialRegions, 1500, 0, () => time);
  capture.observe(calibrationObservation(1, time));
  const missing = calibrationObservation(2, time += 100); missing.hands = [];
  capture.observe(missing);
  expect(capture.snapshot().phase).toBe("waiting");
  capture.observe(calibrationObservation(3, time += 100));
  expect(capture.snapshot().phase).toBe("recording");
  capture.cancel();
  time += 10000; capture.tick(); capture.observe(calibrationObservation(4, time));
  expect(capture.snapshot().phase).toBe("failure");
  const waiting = createReferenceCapture("rest", initialRegions, 1500, 5000, () => time);
  time += 21000; waiting.tick();
  expect(waiting.snapshot().message).toContain("timed out");
});

test("release tolerates short missing observations but rejects sustained ambiguity", () => {
  let time = 0, sequence = 1;
  const capture = createReferenceCapture("release", initialRegions, 1500, 0, () => time);
  for (let i = 0; i <= 10; i++) { capture.observe(calibrationObservation(sequence++, time)); time += 100; }
  const missing = calibrationObservation(sequence++, time); missing.hands = [];
  capture.observe(missing); time += 100;
  expect(capture.snapshot().phase).toBe("paused");
  capture.observe(calibrationObservation(sequence++, time, 0.01)); time += 100;
  expect(capture.snapshot().phase).toBe("moving");
  const ambiguous = calibrationObservation(sequence++, time);
  ambiguous.hands[1] = structuredClone(ambiguous.hands[0]);
  capture.observe(ambiguous); time += 400; capture.tick();
  expect(capture.snapshot().phase).toBe("failure");
});

for (const mirrored of [false, true]) for (const flipped of [false, true]) test(`forward/inverse and resize geometry for horizontal ${mirrored}, vertical ${flipped}`, () => {
  const display = displayPoint(0.2, 0.7, 1280, 720, 800, 600, mirrored, flipped);
  const point = sourcePoint({ x: display.x + 10, y: display.y + 20 }, { left: 10, top: 20, width: 800, height: 600 }, { width: 1280, height: 720 }, mirrored, flipped)!;
  expect(point.x).toBeCloseTo(0.2); expect(point.y).toBeCloseTo(0.7);
  const delta = { x: mirrored ? -0.02 : 0.02, y: flipped ? -0.02 : 0.02 };
  const next = changeRegion(initialRegions, "left", initialRegions.left, delta, true, mirrored, flipped)!;
  expect(next.left.width).toBeCloseTo(0.34); expect(next.left.height).toBeCloseTo(0.37);
  expect(next.left.x).toBeCloseTo(mirrored ? 0.06 : 0.08);
  expect(next.left.y).toBeCloseTo(flipped ? 0.53 : 0.55);
});
