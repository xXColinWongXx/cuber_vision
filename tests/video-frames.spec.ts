import { expect, test } from "@playwright/test";
import { observeVideoFrames, type VideoFrameObservation } from "../src/features/camera/observe-video-frames";

test("uses presented-frame metadata, flags timeline resets and cancels callbacks", () => {
  let callback!: VideoFrameRequestCallback;
  let scheduled = 0;
  let cancelled = 0;
  const video = {
    readyState: 2, paused: false, ended: false,
    requestVideoFrameCallback: (next: VideoFrameRequestCallback) => { callback = next; return ++scheduled; },
    cancelVideoFrameCallback: (handle: number) => { cancelled = handle; },
  } as unknown as HTMLVideoElement;
  const observations: VideoFrameObservation[] = [];
  const stop = observeVideoFrames(video, (frame) => observations.push(frame));
  const metadata = { mediaTime: 2, presentedFrames: 60, width: 640, height: 480, presentationTime: 100, expectedDisplayTime: 110, processingDuration: .01 };
  callback(105, metadata);
  callback(120, metadata);
  callback(140, { ...metadata, mediaTime: 1, presentedFrames: 61 });
  expect(observations).toHaveLength(2);
  expect(observations[0]).toMatchObject({ source: "video-frame", sequence: 1, observedAtMs: 105, mediaTimeSeconds: 2, presentationTimeMs: 100, expectedDisplayTimeMs: 110, presentedFrames: 60, discontinuity: false });
  expect(observations[1].discontinuity).toBe(true);
  stop();
  expect(cancelled).toBe(scheduled);
  callback(160, { ...metadata, mediaTime: 3 });
  expect(observations).toHaveLength(2);
});

test("fallback deduplicates playback time instead of counting display refreshes", () => {
  const originalRequest = globalThis.requestAnimationFrame;
  const originalCancel = globalThis.cancelAnimationFrame;
  let callback!: FrameRequestCallback;
  let scheduled = 0;
  let cancelled = 0;
  globalThis.requestAnimationFrame = (next) => { callback = next; return ++scheduled; };
  globalThis.cancelAnimationFrame = (handle) => { cancelled = handle; };
  try {
    const video = { readyState: 2, paused: false, ended: false, currentTime: 0, videoWidth: 640, videoHeight: 480 } as HTMLVideoElement;
    const frames: VideoFrameObservation[] = [];
    const stop = observeVideoFrames(video, (frame) => frames.push(frame));
    callback(10);
    callback(20);
    video.currentTime = 1 / 30;
    callback(40);
    expect(frames).toHaveLength(2);
    expect(frames[1]).toMatchObject({ source: "playback-time", observedAtMs: 40, mediaTimeSeconds: 1 / 30, width: 640, height: 480 });
    expect(frames[1].presentedFrames).toBeUndefined();
    stop();
    expect(cancelled).toBe(scheduled);
    callback(60);
    expect(frames).toHaveLength(2);
  } finally {
    globalThis.requestAnimationFrame = originalRequest;
    globalThis.cancelAnimationFrame = originalCancel;
  }
});
