import type { Category, HandLandmarkerResult, Landmark, NormalizedLandmark } from "@mediapipe/tasks-vision";
import type { VideoFrameObservation } from "../camera/observe-video-frames";

type WorkerTimes = { inferenceStartMs?: number; inferenceEndMs?: number };
export type HandObservation = WorkerTimes & {
  sessionId: number;
  frame: VideoFrameObservation;
  inferenceTimestampMs: number;
  completedAtMs: number;
  inferenceDurationMs: number;
  frameToResultMs: number;
  hands: {
    detectionIndex: number;
    landmarks: NormalizedLandmark[];
    worldLandmarks: Landmark[];
    handedness: Category[];
  }[];
};

export type InferenceResult = WorkerTimes & { result: HandLandmarkerResult; inferenceDurationMs: number };
export type HandDetector = {
  detect: (video: HTMLVideoElement, timestampMs: number) => Promise<InferenceResult>;
  close: () => void;
};

export const trackingThresholds = { detection: 0.5, presence: 0.5, tracking: 0.5 };

export function makeObservation(sessionId: number, frame: VideoFrameObservation, timestamp: number, completed: number, inference: InferenceResult): HandObservation {
  return {
    inferenceStartMs: inference.inferenceStartMs, inferenceEndMs: inference.inferenceEndMs,
    sessionId,
    frame,
    inferenceTimestampMs: timestamp,
    completedAtMs: completed,
    inferenceDurationMs: inference.inferenceDurationMs,
    frameToResultMs: Math.max(0, completed - frame.observedAtMs),
    hands: inference.result.landmarks.slice(0, 2).flatMap((landmarks, index) => landmarks.length === 21 && landmarks.every((point) => Number.isFinite(point.x) && Number.isFinite(point.y) && Number.isFinite(point.z)) ? [{
      detectionIndex: index,
      landmarks,
      worldLandmarks: inference.result.worldLandmarks[index] ?? [],
      handedness: inference.result.handedness[index] ?? [],
    }] : []),
  };
}
