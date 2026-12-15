import { FilesetResolver, HandLandmarker } from "./tasks-vision-1.3.0/vision_bundle.mjs";

let model;
let closed = false;

self.onmessage = async ({ data }) => {
  if (data.type === "initialize") {
    try {
      const files = await FilesetResolver.forVisionTasks(new URL("./tasks-vision-1.3.0", self.location.href).href, true);
      const instance = await HandLandmarker.createFromOptions(files, {
        baseOptions: {
          modelAssetPath: new URL("./hand-landmarker-float16-1/hand_landmarker.task", self.location.href).href,
          delegate: "CPU",
        },
        runningMode: "VIDEO",
        numHands: 2,
        minHandDetectionConfidence: data.thresholds.detection,
        minHandPresenceConfidence: data.thresholds.presence,
        minTrackingConfidence: data.thresholds.tracking,
        canvas: new OffscreenCanvas(1, 1),
      });
      if (closed) instance.close();
      else {
        model = instance;
        self.postMessage({ type: "ready" });
      }
    } catch {
      self.postMessage({ type: "error", message: "Tracking model could not load. Check local assets and retry." });
    }
  } else if (data.type === "frame") {
    try {
      if (!model || closed) throw new Error("Tracking is not ready");
      const started = performance.now();
      const result = model.detectForVideo(data.bitmap, data.timestampMs);
      const finished = performance.now();
      self.postMessage({ type: "result", id: data.id, result, inferenceDurationMs: finished - started, started, finished, origin: performance.timeOrigin });
    } catch {
      self.postMessage({ type: "error", message: "Hand tracking failed. Stop and retry tracking." });
    } finally {
      data.bitmap.close();
    }
  } else if (data.type === "close") {
    closed = true;
    model?.close();
    model = undefined;
  }
};
