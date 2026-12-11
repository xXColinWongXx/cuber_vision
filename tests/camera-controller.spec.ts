import { expect, test } from "@playwright/test";
import { createCameraController, initialCameraState, type CameraState } from "../src/features/camera/camera-controller";

class CameraTrack extends EventTarget {
  readyState = "live";
  muted = false;
  stops = 0;
  constructor(readonly deviceId = "camera-a") { super(); }
  stop() { this.stops += 1; this.readyState = "ended"; }
  getSettings() { return { deviceId: this.deviceId, width: 640, height: 480, frameRate: 30 }; }
}

function cameraStream(deviceId?: string) {
  const track = new CameraTrack(deviceId);
  const stream = { getTracks: () => [track], getVideoTracks: () => [track] } as unknown as MediaStream;
  return { track, stream };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function harness(acquire: (constraints: MediaStreamConstraints) => Promise<MediaStream>) {
  let state: CameraState = initialCameraState;
  const requests: MediaStreamConstraints[] = [];
  const media = Object.assign(new EventTarget(), {
    getUserMedia: (constraints: MediaStreamConstraints) => { requests.push(constraints); return acquire(constraints); },
    enumerateDevices: async () => [
      { kind: "videoinput", deviceId: "camera-a", label: "Desk camera" },
      { kind: "videoinput", deviceId: "camera-b", label: "Side camera" },
      { kind: "audioinput", deviceId: "microphone", label: "Microphone" },
    ],
  });
  const controller = createCameraController(media as unknown as MediaDevices, true, (next) => { state = next; });
  return { controller, media, requests, state: () => state };
}

test("acquires video with ideal preferences, actual settings and video-only enumeration", async () => {
  const { stream, track } = cameraStream();
  const h = harness(async () => stream);
  h.controller.start();
  await expect.poll(() => h.state().status).toBe("active");
  expect(h.requests).toEqual([{ audio: false, video: { width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: 60 } } }]);
  expect(h.state().settings).toEqual(track.getSettings());
  await expect.poll(() => h.state().devices.length).toBe(2);
  h.controller.stop();
  expect(track.stops).toBe(1);
  expect(h.state().stream).toBeNull();
  expect(h.state().status).toBe("inactive");
  h.controller.dispose();
});

test("coalesces repeated activation and stops a late cancelled stream", async () => {
  const request = deferred<MediaStream>();
  const { stream, track } = cameraStream();
  const h = harness(() => request.promise);
  h.controller.start();
  h.controller.start();
  h.controller.start();
  expect(h.requests).toHaveLength(1);
  h.controller.stop();
  request.resolve(stream);
  await expect.poll(() => track.stops).toBe(1);
  expect(h.state().status).toBe("inactive");
  h.controller.dispose();
});

test("serializes rapid switches and only acquires the latest queued device", async () => {
  const first = deferred<MediaStream>();
  const old = cameraStream();
  const newest = cameraStream("camera-c");
  const h = harness(async () => h.requests.length === 1 ? first.promise : newest.stream);
  h.controller.start("camera-a");
  h.controller.start("camera-b");
  h.controller.start("camera-c");
  expect(h.requests).toHaveLength(1);
  first.resolve(old.stream);
  await expect.poll(() => h.state().status).toBe("active");
  expect(old.track.stops).toBe(1);
  expect(h.requests).toHaveLength(2);
  expect(h.requests[1].video).toMatchObject({ deviceId: { exact: "camera-c" } });
  expect(h.state().stream).toBe(newest.stream);
  h.controller.dispose();
  expect(newest.track.stops).toBe(1);
});

test("stops the active stream before acquiring its replacement", async () => {
  const old = cameraStream();
  const next = cameraStream("camera-b");
  const h = harness(async () => {
    if (h.requests.length === 1) return old.stream;
    expect(old.track.stops).toBe(1);
    return next.stream;
  });
  h.controller.start();
  await expect.poll(() => h.state().status).toBe("active");
  h.controller.start("camera-b");
  await expect.poll(() => h.state().selectedDeviceId).toBe("camera-b");
  await expect.poll(() => h.state().status).toBe("active");
  h.controller.dispose();
  expect(next.track.stops).toBe(1);
});

test("disposal stops late streams without publishing or starting queued requests", async () => {
  const request = deferred<MediaStream>();
  const { stream, track } = cameraStream();
  const h = harness(() => request.promise);
  h.controller.start();
  h.controller.start("camera-b");
  const before = h.state();
  h.controller.dispose();
  request.resolve(stream);
  await expect.poll(() => track.stops).toBe(1);
  expect(h.state()).toBe(before);
  expect(h.requests).toHaveLength(1);
});

for (const [name, status] of [
  ["NotAllowedError", "permission-denied"],
  ["NotFoundError", "unavailable"],
  ["NotReadableError", "error"],
  ["AbortError", "error"],
  ["UnknownError", "error"],
]) {
  test(`maps ${name} and supports explicit recovery`, async () => {
    const { stream, track } = cameraStream();
    const h = harness(async () => {
      if (h.requests.length === 1) throw new DOMException("Device failure", name);
      return stream;
    });
    h.controller.start();
    await expect.poll(() => h.state().status).toBe(status);
    expect(h.requests).toHaveLength(1);
    h.controller.start();
    await expect.poll(() => h.state().status).toBe("active");
    h.controller.dispose();
    expect(track.stops).toBe(1);
  });
}

test("relaxes resolution and frame rate once while retaining explicit device selection", async () => {
  const { stream } = cameraStream("camera-b");
  const h = harness(async () => {
    if (h.requests.length === 1) throw new DOMException("Constraints", "OverconstrainedError");
    return stream;
  });
  h.controller.start("camera-b");
  await expect.poll(() => h.state().status).toBe("active");
  expect(h.requests[1]).toEqual({ audio: false, video: { deviceId: { exact: "camera-b" } } });
  h.controller.dispose();
});

test("does not retry an abandoned overconstrained request", async () => {
  const request = deferred<MediaStream>();
  const h = harness(() => request.promise);
  h.controller.start();
  h.controller.stop();
  request.reject(new DOMException("Constraints", "OverconstrainedError"));
  await request.promise.catch(() => {});
  expect(h.requests).toHaveLength(1);
  expect(h.state().status).toBe("inactive");
  h.controller.dispose();
});

test("preserves a working stream when enumeration fails", async () => {
  const { stream } = cameraStream();
  const h = harness(async () => stream);
  h.media.enumerateDevices = async () => { throw new Error("Enumeration denied"); };
  h.controller.start();
  await expect.poll(() => h.state().status).toBe("active");
  expect(h.state().devices).toEqual([]);
  expect(h.state().stream).toBe(stream);
  h.controller.dispose();
});

test("handles device events, mute/unmute and ended tracks", async () => {
  const { stream, track } = cameraStream();
  const h = harness(async () => stream);
  h.controller.start();
  await expect.poll(() => h.state().devices.length).toBe(2);
  h.media.enumerateDevices = async () => [];
  h.media.dispatchEvent(new Event("devicechange"));
  await expect.poll(() => h.state().devices.length).toBe(0);
  track.muted = true;
  track.dispatchEvent(new Event("mute"));
  expect(h.state().muted).toBe(true);
  track.muted = false;
  track.dispatchEvent(new Event("unmute"));
  expect(h.state().muted).toBe(false);
  track.dispatchEvent(new Event("ended"));
  expect(h.state().status).toBe("unavailable");
  expect(track.stops).toBe(1);
  h.controller.dispose();
});

test("stops tracks on preview failure and ignores obsolete preview failures", async () => {
  const { stream, track } = cameraStream();
  const h = harness(async () => stream);
  h.controller.start();
  await expect.poll(() => h.state().status).toBe("active");
  h.controller.failPreview(cameraStream().stream);
  expect(h.state().status).toBe("active");
  h.controller.failPreview(stream);
  expect(h.state().status).toBe("error");
  expect(track.stops).toBe(1);
  h.controller.dispose();
});

test("rejects insecure contexts and missing browser APIs without acquisition", () => {
  for (const secure of [true, false]) {
    let state = initialCameraState;
    const controller = createCameraController(undefined, secure, (next) => { state = next; });
    controller.start();
    expect(state.status).toBe("unavailable");
    expect(state.message).toContain(secure ? "not supported" : "HTTPS");
    controller.dispose();
  }
});
