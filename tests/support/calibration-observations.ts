import type { Placement, Reference } from "../../src/features/vision/placement";
import type { HandObservation } from "../../src/features/vision/hand-observation";
import { initialRegions, palmGeometry } from "../../src/features/calibration/geometry";
import type { CalibrationProfile } from "../../src/features/calibration/profile";
import { summarize } from "../../src/features/calibration/sampling";

export const flatReference: Reference = {
  left: { label: "Right", normal: [0, 0, -1] }, right: { label: "Left", normal: [0, 0, 1] },
};

export function placement(id: number): Placement {
  return { id, label: id ? "Left" : "Right", facing: 1, assigned: true, inside: true, matched: true, deviation: 0, extended: 4, curls: [0, 0, 0, 0] };
}

export function calibrationObservation(sequence: number, time: number, shift = 0): HandObservation {
  return {
    sessionId: 1, frame: { source: "video-frame", sequence, observedAtMs: time, mediaTimeSeconds: time / 1000, width: 640, height: 480, discontinuity: false }, inferenceTimestampMs: time, completedAtMs: time + 5, inferenceDurationMs: 4, frameToResultMs: 5,
    hands: [0.24, 0.76].map((x, detectionIndex) => {
      const direction = detectionIndex ? 1 : -1;
      const point = (x: number, y: number) => ({ x, y, z: 0, visibility: 1 });
      const worldLandmarks = [point(detectionIndex ? 0.012 : 0, 0)];
      for (let j = 1; j <= 4; j++) worldLandmarks.push(point(direction * 0.015 * j, -0.02 * j));
      const offsets = detectionIndex ? [0.04, 0, -0.01, -0.04] : [-0.04, -0.012, 0.014, 0.04];
      for (const offset of offsets) {
        for (let j = 0; j <= 3; j++) worldLandmarks.push(point(offset, -0.11 - j * 0.023));
      }
      const landmarks = worldLandmarks.map(p => point(x + p.x, 0.8 + p.y - shift));
      const categoryName = detectionIndex ? "Left" : "Right";
      return { detectionIndex, landmarks, worldLandmarks, handedness: [{ categoryName, score: 0.98, displayName: categoryName, index: detectionIndex }] };
    }),
  };
}


export function contactProfile(): CalibrationProfile {
  function capture(shift: number, moving = false) {
    return summarize(Array.from({ length: 16 }, (_, i) => {
      const [left, right] = calibrationObservation(i, i * 100, moving ? shift * i / 15 : shift).hands.map(hand => palmGeometry(hand, 640, 480)!);
      return { time: i * 100, assignment: { left, right } };
    }), initialRegions, 0.75);
  }
  return {
    version: 2, model: "hand-landmarker-float16-1/tasks-vision-1.3.0", createdAt: new Date(0).toISOString(),
    regions: structuredClone(initialRegions), camera: { width: 640, height: 480, deviceId: "camera-a", facingMode: "" },
    references: { rest: capture(0), hover: capture(0.06), release: capture(0.12, true) },
  };
}
