"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createCameraController, initialCameraState, type RequestMode } from "./camera-controller";

export function useCamera() {
  const [state, setState] = useState(initialCameraState);
  const controller = useRef<ReturnType<typeof createCameraController> | null>(null);

  useEffect(() => {
    const camera = createCameraController(navigator.mediaDevices, window.isSecureContext, setState);
    controller.current = camera;
    const hide = () => camera.stop("Camera is off. Enable it to resume.");
    const visibility = () => {
      if (document.visibilityState === "hidden") hide();
    };
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("pagehide", hide);
    return () => {
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("pagehide", hide);
      camera.dispose();
      controller.current = null;
    };
  }, []);

  const start = useCallback((deviceId?: string, mode?: RequestMode) => controller.current?.start(deviceId, mode), []);
  const stop = useCallback(() => controller.current?.stop(), []);
  const failPreview = useCallback((stream: MediaStream) => controller.current?.failPreview(stream), []);

  return { state, start, stop, failPreview };
}
