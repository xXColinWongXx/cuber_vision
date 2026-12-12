import type { HandObservation } from "../../src/features/vision/hand-observation";
export function calibrationObservation(sequence: number, time: number, shift = 0): HandObservation {
  return {
    sessionId: 1, frame: { source: "video-frame", sequence, observedAtMs: time, mediaTimeSeconds: time / 1000, width: 640, height: 480, discontinuity: false }, inferenceTimestampMs: time, completedAtMs: time + 5, inferenceDurationMs: 4, frameToResultMs: 5,
    hands: [0.24, 0.76].map((x, detectionIndex) => {
      const landmarks = Array.from({ length: 21 }, (_, i) => ({ x: x + (i % 4 - 1.5) * 0.02, y: 0.68 - Math.floor(i / 4) * 0.01 - shift, z: 0, visibility: 0 }));
      landmarks[0] = { x, y: 0.8 - shift, z: 0, visibility: 0 };
      for (const [i, offset] of [[5, -0.04], [9, -0.012], [13, 0.014], [17, 0.04]]) landmarks[i] = { x: x + offset, y: 0.69 - shift, z: 0, visibility: 0 };
      return { detectionIndex, landmarks, worldLandmarks: [], handedness: [] };
    }),
  };
}
