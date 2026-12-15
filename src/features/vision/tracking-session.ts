import type { VideoFrameObservation } from "../camera/observe-video-frames";
import { makeObservation, type HandDetector, type HandObservation } from "./hand-observation";

export type TrackingState = { status: "loading" | "active" | "unavailable" | "error"; message: string };
export type TrackingDiagnostics = {
  observedFps: number | null;
  observationSource: VideoFrameObservation["source"] | null;
  processedFps: number | null;
  inferenceMs: number | null;
  inferenceP95Ms: number | null;
  latencyP95Ms: number | null;
  hands: number | null;
  skipped: number;
  presentationGaps: number | null;
};

let nextSession = 0;

export function createTrackingSession(
  initialize: (signal: AbortSignal) => Promise<HandDetector>,
  onState: (state: TrackingState) => void,
  onObservation: (observation: HandObservation | null) => void,
  now = () => performance.now(),
) {
  const sessionId = ++nextSession;
  const abort = new AbortController();
  let detector: HandDetector | null = null;
  let stopped = false;
  let busy = false;
  let lastSequence = 0;
  let lastMediaTime: number | null = null;
  let lastTimestamp = -1;
  let due = -Infinity;
  let lastPresented: number | null = null;
  let skipped = 0;
  let presentationGaps: number | null = null;
  let latest: HandObservation | null = null;
  let source: VideoFrameObservation["source"] | null = null;
  const delivered: number[] = [];
  const completed: number[] = [];
  const durations: { time: number; inference: number; latency: number }[] = [];

  function stop() {
    if (stopped) return;
    stopped = true;
    abort.abort();
    detector?.close();
    detector = null;
    latest = null;
    delivered.length = completed.length = durations.length = 0;
    onObservation(null);
  }

  onState({ status: "loading", message: "Loading hand tracking…" });
  void initialize(abort.signal).then((instance) => {
    if (stopped) { instance.close(); return; }
    detector = instance;
    onState({ status: "active", message: "Hand tracking active." });
  }).catch((error: unknown) => {
    if (stopped) return;
    stop();
    onState({ status: error instanceof Error && error.name === "NotSupportedError" ? "unavailable" : "error", message: error instanceof Error ? error.message : "Tracking could not start. Please retry." });
  });

  function trim(time: number) {
    while (delivered.length && delivered[0] < time - 2000) delivered.shift();
    while (completed.length && completed[0] < time - 2000) completed.shift();
    while (durations.length && durations[0].time < time - 2000) durations.shift();
  }

  return {
    stop,
    process(video: HTMLVideoElement, frame: VideoFrameObservation): "loading" | "busy" | "limit" | "submitted" | undefined {
      if (stopped || frame.sequence <= lastSequence || frame.mediaTimeSeconds === lastMediaTime) return;
      if (!Number.isFinite(frame.observedAtMs) || !Number.isFinite(frame.mediaTimeSeconds)) return;
      lastSequence = frame.sequence;
      lastMediaTime = frame.mediaTimeSeconds;
      source = frame.source;
      const time = now();
      delivered.push(time);
      if (delivered.length > 240) delivered.shift();
      if (frame.presentedFrames !== undefined) {
        presentationGaps ??= 0;
        if (lastPresented !== null) presentationGaps += Math.max(0, frame.presentedFrames - lastPresented - 1);
        lastPresented = frame.presentedFrames;
      }
      trim(time);
      if (!detector || busy || time + 1 < due) {
        skipped += 1;
        return !detector ? "loading" : busy ? "busy" : "limit";
      }
      busy = true;
      due = Math.max(due, time - 2) + 1000 / 30;
      lastTimestamp = Math.max(frame.observedAtMs, lastTimestamp + 0.001);
      const timestamp = lastTimestamp;
      void detector.detect(video, timestamp).then((result) => {
        if (stopped) return;
        const finished = now();
        latest = makeObservation(sessionId, frame, timestamp, finished, result);
        completed.push(finished);
        durations.push({ time: finished, inference: result.inferenceDurationMs, latency: latest.frameToResultMs });
        if (completed.length > 120) completed.shift();
        if (durations.length > 120) durations.shift();
        trim(finished);
        if (finished - frame.observedAtMs > 500) latest = null;
        onObservation(latest);
      }).catch(() => {
        if (stopped) return;
        stop();
        onState({ status: "error", message: "Hand tracking failed. Please retry tracking." });
      }).finally(() => { busy = false; });
      return "submitted";
    },
    diagnostics(): TrackingDiagnostics {
      const time = now();
      trim(time);
      if (latest && time - latest.frame.observedAtMs > 500) { latest = null; onObservation(null); }
      const fps = (values: number[]) => values.length < 2 || values.at(-1) === values[0] ? null : (values.length - 1) * 1000 / (values.at(-1)! - values[0]);
      const percentile = (values: number[]) => values.length ? values.sort((a, b) => a - b)[Math.ceil(values.length * 0.95) - 1] : null;
      return {
        observedFps: fps(delivered),
        observationSource: source,
        processedFps: fps(completed),
        inferenceMs: latest?.inferenceDurationMs ?? null,
        inferenceP95Ms: percentile(durations.map((sample) => sample.inference)),
        latencyP95Ms: percentile(durations.map((sample) => sample.latency)),
        hands: latest?.hands.length ?? null,
        skipped,
        presentationGaps,
      };
    },
  };
}
