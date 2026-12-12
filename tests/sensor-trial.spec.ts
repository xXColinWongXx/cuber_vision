import { expect, test } from "@playwright/test";
import { initialRegions } from "../src/features/calibration/geometry";
import { createContactClassifier } from "../src/features/vision/contact";
import { palmArea } from "../src/features/vision/palm-area";
import { createTrialRecorder, replayTrial } from "../src/features/vision/trial";
import { calibrationObservation } from "./support/calibration-observations";

test("clipping handles unordered hulls, interior points and zero area", () => {
  const points = [{ x: 1, y: 1 }, { x: 0, y: 0 }, { x: 0.4, y: 0.4 }, { x: 1, y: 0 }, { x: 0, y: 1 }];
  const region = { x: 0.1, y: 0.2, width: 0.5, height: 0.6 };
  expect(palmArea(points, region)?.fraction).toBeCloseTo(0.3);
  expect(palmArea(points.map(p => ({ ...p, y: 0 })), region)).toBeNull();
  expect(palmArea(points.slice(1), region)).toBeNull();
});

test("explicit countdown and numerical replay reproduce live results and support independent release tuning", () => {
  const settings = { sensitivity: "balanced" as const, camera: { width: 640, height: 480 }, regions: initialRegions };
  const detector = createContactClassifier(settings);
  const trial = createTrialRecorder();
  trial.begin(0, "releasing");
  expect(trial.tick(2999)).toBeFalsy();
  expect(trial.data()).toBeNull();
  expect(trial.tick(3000)).toBeTruthy();
  for (const time of [3000, 3120, 3240, 3300, 3360]) {
    const observation = calibrationObservation(time, time, time >= 3300 ? 0.018 : 0);
    trial.append(detector.observe(observation, time + 6), settings, time, time + 6);
  }
  trial.tick(33000);
  expect(trial.snapshot()).toBe("Ready");
  const json = JSON.stringify(trial.data());
  expect(json).not.toMatch(/polygon|anchors|landmarks|deviceId|bitmap/i);
  expect(replayTrial(json, settings).every(row => row.stable === row.original)).toBeTruthy();
  expect(replayTrial(json, { sensitivity: "responsive" }).at(-1)?.stable).toBe("released");
  expect(() => replayTrial("{}", settings)).toThrow();
  trial.discard();
  expect(trial.data()).toBeNull();
});
