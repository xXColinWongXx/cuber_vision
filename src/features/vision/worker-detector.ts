import { trackingThresholds, type HandDetector, type InferenceResult } from "./hand-observation";

export function createWorkerDetector(signal: AbortSignal): Promise<HandDetector> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) { reject(new Error("Tracking stopped")); return; }
    if (typeof Worker === "undefined" || typeof OffscreenCanvas === "undefined" || typeof createImageBitmap !== "function") {
      reject(new DOMException("This browser does not support the tracking worker. Camera preview is still available.", "NotSupportedError"));
      return;
    }
    const worker = new Worker("/vision/hand-tracking.worker.js", { type: "module" });
    let closed = false;
    let initialized = false;
    let id = 0;
    let pending: { id: number; resolve: (result: InferenceResult) => void; reject: (error: Error) => void } | null = null;
    let timeout: ReturnType<typeof setTimeout>;

    function close() {
      if (closed) return;
      closed = true;
      clearTimeout(timeout);
      signal.removeEventListener("abort", close);
      pending?.reject(new Error("Tracking stopped"));
      pending = null;
      reject(new Error("Tracking stopped"));
      worker.postMessage({ type: "close" });
      worker.terminate();
    }

    function fail(message: string) {
      const error = new Error(message);
      reject(error);
      pending?.reject(error);
      close();
    }

    function armTimeout() {
      clearTimeout(timeout);
      timeout = setTimeout(() => fail(initialized ? "Tracking worker timed out. Please retry." : "Tracking model loading timed out. Please retry."), 30_000);
    }

    worker.onerror = () => fail("Tracking worker failed. Check browser support and local assets, then retry.");
    worker.onmessageerror = () => fail("Tracking result could not be read. Please retry.");
    worker.onmessage = ({ data }) => {
      if (closed) return;
      if (data.type === "ready") {
        initialized = true;
        clearTimeout(timeout);
        resolve({
          async detect(video, timestampMs) {
            if (closed || pending) throw new Error("Tracking worker is unavailable");
            const bitmap = await createImageBitmap(video);
            if (closed) { bitmap.close(); throw new Error("Tracking stopped"); }
            return new Promise<InferenceResult>((accept, decline) => {
              pending = { id: ++id, resolve: accept, reject: decline };
              armTimeout();
              try { worker.postMessage({ type: "frame", id, bitmap, timestampMs }, [bitmap]); }
              catch { bitmap.close(); fail("Camera frame could not be transferred. Please retry."); }
            });
          },
          close,
        });
      } else if (data.type === "result" && pending && pending.id === data.id) {
        clearTimeout(timeout);
        const request = pending;
        pending = null;
        const offset = data.origin - performance.timeOrigin;
        const started = offset + data.started, finished = offset + data.finished;
        const valid = Number.isFinite(started) && started >= 0 && finished >= started && finished <= performance.now();
        request.resolve({ result: data.result, inferenceDurationMs: data.inferenceDurationMs,
          inferenceStartMs: valid ? started : undefined, inferenceEndMs: valid ? finished : undefined });
      } else if (data.type === "error") fail(data.message);
    };
    signal.addEventListener("abort", close, { once: true });
    armTimeout();
    worker.postMessage({ type: "initialize", thresholds: trackingThresholds });
  });
}
