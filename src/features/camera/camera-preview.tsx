"use client";

import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useHandTracking } from "../vision/use-hand-tracking";
import { TrackingControls } from "../vision/tracking-controls";
import { observeVideoFrames } from "./observe-video-frames";
import { useMirrorPreference } from "./use-mirror-preference";
import { useCamera } from "./use-camera";
import styles from "./camera-preview.module.css";

export function CameraPreview() {
  const { state, start, stop, failPreview } = useCamera();
  const videoRef = useRef<HTMLVideoElement>(null);
  const [readyStream, setReadyStream] = useState<MediaStream | null>(null);
  const stream = state.stream;
  const [mirrored, setMirrored] = useMirrorPreference();
  const { canvas: overlayRef, processFrame: processTrackingFrame, ...tracking } = useHandTracking(videoRef, stream, mirrored, state.muted);
  const [dimensions, setDimensions] = useState<{ stream: MediaStream | null; ratio: number }>({ stream: null, ratio: 16 / 9 });

  function updateDimensions(video: HTMLVideoElement) {
    if (video.videoWidth > 0 && video.videoHeight > 0 && video.srcObject === stream) {
      const ratio = video.videoWidth / video.videoHeight;
      setDimensions((previous) => previous.stream === stream && previous.ratio === ratio ? previous : { stream, ratio });
    }
  }

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !stream) return;
    let cancelled = false;
    let receivedFrame = false;
    video.srcObject = stream;
    const stopFrames = observeVideoFrames(video, (frame) => {
      processTrackingFrame(frame);
      if (!receivedFrame) {
        receivedFrame = true;
        setReadyStream(stream);
      }
    });
    void video.play().catch(() => {
      if (!cancelled) failPreview(stream);
    });
    return () => {
      cancelled = true;
      stopFrames();
      video.pause();
      video.srcObject = null;
    };
  }, [stream, failPreview, processTrackingFrame]);

  const active = state.status === "active";
  const requesting = state.status === "requesting";
  const ready = active && readyStream === stream && !state.muted;
  const message = active && !state.muted && !ready ? "Camera active. Waiting for video…" : state.message;
  const settings = state.settings;
  const width = settings?.width;
  const height = settings?.height;
  const frameRate = settings?.frameRate;
  const negotiatedRatio = width && height && width > 0 && height > 0 ? width / height : null;
  const aspectRatio = stream && dimensions.stream === stream ? dimensions.ratio : negotiatedRatio ?? dimensions.ratio;
  const settingsText = [
    width && height && width > 0 && height > 0 ? `${width} × ${height}` : null,
    frameRate && Number.isFinite(frameRate) && frameRate > 0 ? `${Number(frameRate.toFixed(2))} fps` : null,
  ].filter(Boolean).join(" · ");
  const missingSelection = Boolean(state.selectedDeviceId) && !state.devices.some((device) => device.deviceId === state.selectedDeviceId);
  const showDevices = state.devices.length > 1 || (!active && missingSelection);

  return (
    <section className={styles.camera} aria-labelledby="camera-heading">
      <div className={styles.heading}>
        <h2 id="camera-heading">Camera workspace</h2>
        <span>{active ? "Active" : requesting ? "Requesting access" : "Off"}</span>
      </div>
      <div className={styles.viewport} style={{ "--video-aspect": aspectRatio } as CSSProperties}>
        <video
          ref={videoRef}
          autoPlay
          muted
          playsInline
          aria-label="Live camera preview"
          className={`${styles.video} ${ready ? "" : styles.hidden} ${mirrored ? styles.mirrored : ""}`}
          onLoadedMetadata={(event) => updateDimensions(event.currentTarget)}
          onResize={(event) => updateDimensions(event.currentTarget)}
          onError={() => { if (stream) failPreview(stream); }}
        />
        <canvas ref={overlayRef} className={styles.overlay} aria-hidden="true" />
        {!ready && <p className={styles.message} aria-hidden="true">{message}</p>}
      </div>
      <p role="status" aria-label="Camera status" className="sr-only">{message}</p>
      <div className={styles.controls}>
        <div className={styles.actions}>
          {active || requesting ? (
            <button type="button" onClick={stop}>{requesting ? "Cancel request" : "Turn camera off"}</button>
          ) : (
            <button type="button" onClick={() => start()}>
              {state.status === "inactive" ? "Enable camera" : "Retry camera"}
            </button>
          )}
          <label className={styles.mirror}>
            <input type="checkbox" checked={mirrored} onChange={(event) => setMirrored(event.target.checked)} />
            Mirror preview
          </label>
          {showDevices && (
            <label className={styles.device}>
              <span className="sr-only">Camera device</span>
              <select value={state.selectedDeviceId} onChange={(event) => start(event.target.value)}>
                <option value="">Default camera</option>
                {missingSelection && <option value={state.selectedDeviceId}>Selected camera unavailable</option>}
                {state.devices.map((device) => <option key={device.deviceId} value={device.deviceId}>{device.label}</option>)}
              </select>
            </label>
          )}
        </div>
        <p className={styles.settings}>
          {active ? (settingsText ? `Negotiated: ${settingsText}` : "Camera settings not reported.") : "Live preview stays on this device."}
        </p>
        <TrackingControls
          available={ready}
          enabled={tracking.enabled}
          state={tracking.state}
          diagnostics={tracking.diagnostics}
          overlay={tracking.overlay}
          onStart={tracking.start}
          onStop={tracking.stop}
          onOverlay={tracking.setOverlay}
        />
      </div>
    </section>
  );
}
