"use client";

import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import type { VideoFrameObservation } from "../camera/observe-video-frames";
import type { HandObservation } from "./hand-observation";
import { drawHands } from "./draw-hands";
import { createTrackingSession, type TrackingDiagnostics, type TrackingState } from "./tracking-session";
import { createWorkerDetector } from "./worker-detector";

export function useHandTracking(video: RefObject<HTMLVideoElement | null>, stream: MediaStream | null, mirrored: boolean, muted: boolean, flipped: boolean, onObservation: (observation: HandObservation | null) => void) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const session = useRef<ReturnType<typeof createTrackingSession> | null>(null);
  const observation = useRef<HandObservation | null>(null);
  const presentation = useRef({ mirrored, flipped, visible: true });
  const [request, setRequest] = useState<{ stream: MediaStream; id: number } | null>(null);
  const [state, setState] = useState<TrackingState | null>(null);
  const [diagnostics, setDiagnostics] = useState<TrackingDiagnostics | null>(null);
  const [overlay, setOverlay] = useState(true);
  const enabled = Boolean(stream && request?.stream === stream && !muted);

  const render = useCallback(() => {
    if (canvas.current) drawHands(canvas.current, presentation.current.visible ? observation.current : null, presentation.current.mirrored, presentation.current.flipped);
  }, []);

  useEffect(() => {
    presentation.current = { mirrored, flipped, visible: overlay };
    render();
  }, [mirrored, flipped, overlay, render]);

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const resize = new ResizeObserver(render);
    resize.observe(element);
    window.addEventListener("resize", render);
    return () => { resize.disconnect(); window.removeEventListener("resize", render); };
  }, [render]);

  useEffect(() => {
    if (!enabled) { observation.current = null; render(); return; }
    const activeSession = createTrackingSession(createWorkerDetector, setState, (next) => {
      observation.current = next;
      onObservation(next);
      render();
    });
    session.current = activeSession;
    const interval = setInterval(() => {
      setDiagnostics(activeSession.diagnostics());
      render();
    }, 250);
    return () => {
      clearInterval(interval);
      activeSession.stop();
      session.current = null;
    };
  }, [enabled, request, render, onObservation]);

  const processFrame = useCallback((frame: VideoFrameObservation) => {
    if (video.current) return session.current?.process(video.current, frame);
  }, [video]);

  return {
    canvas,
    processFrame,
    enabled,
    state: enabled ? state : null,
    diagnostics: enabled && state?.status === "active" ? diagnostics : null,
    overlay,
    setOverlay,
    start() { if (stream) { setDiagnostics(null); setRequest({ stream, id: (request?.id ?? 0) + 1 }); } },
    stop() { session.current?.stop(); setRequest(null); },
  };
}
