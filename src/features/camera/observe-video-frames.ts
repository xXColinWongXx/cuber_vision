export type VideoFrameObservation = {
  source: "video-frame" | "playback-time";
  sequence: number;
  observedAtMs: number;
  mediaTimeSeconds: number;
  width: number;
  height: number;
  captureTimeMs?: number;
  presentedFrames?: number;
  presentationTimeMs?: number;
  expectedDisplayTimeMs?: number;
  discontinuity: boolean;
};

export function observeVideoFrames(
  video: HTMLVideoElement,
  onFrame: (observation: VideoFrameObservation) => void,
) {
  const native = typeof video.requestVideoFrameCallback === "function";
  let handle = 0;
  let stopped = false;
  let previousTime = -1;
  let sequence = 0;
  let zeroFrame: number | undefined;

  function deliver(now: number, mediaTime: number, metadata?: VideoFrameCallbackMetadata) {
    if (stopped || video.readyState < 2 || video.paused || video.ended || !Number.isFinite(mediaTime) || mediaTime === previousTime) return;
    const discontinuity = previousTime >= 0 && mediaTime < previousTime;
    previousTime = mediaTime;
    const capture = (metadata as { captureTime?: number } | undefined)?.captureTime;
    onFrame({
      source: metadata && mediaTime === metadata.mediaTime ? "video-frame" : "playback-time",
      sequence: ++sequence,
      observedAtMs: now,
      mediaTimeSeconds: mediaTime,
      width: metadata?.width ?? video.videoWidth,
      height: metadata?.height ?? video.videoHeight,
      captureTimeMs: capture !== undefined && capture > 0 && capture <= now ? capture : undefined,
      presentedFrames: metadata?.presentedFrames,
      presentationTimeMs: metadata?.presentationTime,
      expectedDisplayTimeMs: metadata?.expectedDisplayTime,
      discontinuity,
    });
  }

  function frame(now: number, metadata: VideoFrameCallbackMetadata) {
    if (stopped) return;
    const observedAt = Math.min(now, performance.now());
    if (metadata.mediaTime !== 0) {
      zeroFrame = undefined;
      deliver(observedAt, metadata.mediaTime, metadata);
    } else if (zeroFrame === undefined || metadata.presentedFrames > zeroFrame) {
      deliver(observedAt, zeroFrame === undefined ? 0 : video.currentTime, metadata);
      zeroFrame = metadata.presentedFrames;
    }
    if (!stopped) handle = video.requestVideoFrameCallback(frame);
  }

  function animation(now: number) {
    if (stopped) return;
    deliver(now, video.currentTime);
    if (!stopped) handle = requestAnimationFrame(animation);
  }

  handle = native ? video.requestVideoFrameCallback(frame) : requestAnimationFrame(animation);
  return () => {
    stopped = true;
    if (native) video.cancelVideoFrameCallback(handle);
    else cancelAnimationFrame(handle);
  };
}
