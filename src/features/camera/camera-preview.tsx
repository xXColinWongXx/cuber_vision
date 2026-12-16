"use client";

import { inProgress } from "../timer/engine";
import type { TimerSession } from "../timer/session";
import { useContact } from "../vision/use-contact";
import type { HandObservation } from "../vision/hand-observation";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { initialRegions } from "../calibration/geometry";
import { cameraChanged } from "../calibration/profile";
import { useCalibration } from "../calibration/use-calibration";
import { CalibrationControls } from "../calibration/calibration-controls";
import { CapturePrompt } from "../calibration/capture-prompt";
import { SensorOverlay } from "../calibration/sensor-overlay";
import { useHandTracking } from "../vision/use-hand-tracking";
import { TrackingControls } from "../vision/tracking-controls";
import { observeVideoFrames } from "./observe-video-frames";
import { useCameraOrientation } from "./use-mirror-preference";
import { requests, type RequestMode } from "./camera-controller";
import { useCamera } from "./use-camera";
import styles from "./camera-preview.module.css";

export function CameraPreview({ timer, cameraHold }: { timer: TimerSession; cameraHold: number }) {
  const { state, start, stop, failPreview } = useCamera();
  const [request, setRequest] = useState<RequestMode>("720p · 60 fps");
  const videoRef = useRef<HTMLVideoElement>(null);
  const [readyStream, setReadyStream] = useState<MediaStream | null>(null);
  const stream = state.stream;
  const { mirrored, flipped, setMirrored, setFlipped } = useCameraOrientation();
  const cameraRef = useRef<HTMLElement>(null);
  const [dimensions, setDimensions] = useState<{ stream: MediaStream | null; ratio: number; width: number; height: number }>({ stream: null, ratio: 16 / 9, width: 0, height: 0 });
  const sourceWidth = dimensions.stream === stream ? dimensions.width : state.settings?.width ?? 0;
  const sourceHeight = dimensions.stream === stream ? dimensions.height : state.settings?.height ?? 0;
  const calibration = useCalibration(stream, sourceWidth, sourceHeight, state.settings?.deviceId ?? "", state.settings?.facingMode ?? "");
  const [polygon, setPolygon] = useState(false);
  const calibrating = calibration.state.stage !== "idle";
  useLayoutEffect(() => { timer.editing(calibrating); }, [timer, calibrating]);
  const { mode, sensitivity, placement, tolerance, setup } = calibration.state.settings;
  const standard = mode === "standard";
  const saved = calibration.state.saved;
  const base = setup ?? saved;
  const mismatch = Boolean(stream && base && cameraChanged(base.camera, {
    width: sourceWidth, height: sourceHeight, deviceId: state.settings?.deviceId ?? "", facingMode: state.settings?.facingMode ?? "",
  }));
  const regions = standard && !calibrating ? base?.regions ?? initialRegions : calibration.state.regions;
  const virtual = useMemo(() => ({ regions, sensitivity, placement, tolerance, camera: { width: sourceWidth, height: sourceHeight } }), [regions, sensitivity, placement, tolerance, sourceWidth, sourceHeight]);
  const precision = calibrating || calibration.state.mismatch ? null : saved;
  const { snapshot, trial, captureFlat, observe: observeContact } = useContact(standard ? virtual : precision, stream, timer);
  const observeCalibration = calibration.observe;
  const observe = useCallback((frame: HandObservation | null) => {
    observeCalibration(frame);
    observeContact(frame);
  }, [observeCalibration, observeContact]);
  const { canvas: overlayRef, processFrame: processTrackingFrame, ...tracking } = useHandTracking(videoRef, stream, mirrored, state.muted, flipped, observe);

  const { expanded } = calibration.state;
  const { setExpanded } = calibration.controller;
  useEffect(() => { calibration.controller.setTracking(tracking.enabled && tracking.state?.status === "active"); }, [calibration.controller, tracking.enabled, tracking.state?.status]);
  useEffect(() => {
    if (!expanded || !calibrating) return;
    const previous = document.activeElement as HTMLElement | null;
    const root = cameraRef.current;
    root?.querySelector<HTMLButtonElement>('[data-expand]')?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") { setExpanded(false); return; }
      if (event.key !== "Tab" || !root) return;
      const controls = [...root.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), summary')].filter((element) => element.tabIndex >= 0 && element.getClientRects().length);
      const first = controls[0], last = controls.at(-1);
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("keydown", key); previous?.focus(); };
  }, [expanded, calibrating, setExpanded]);

  function updateDimensions(video: HTMLVideoElement) {
    if (video.videoWidth > 0 && video.videoHeight > 0 && video.srcObject === stream) {
      const ratio = video.videoWidth / video.videoHeight;
      setDimensions((previous) => previous.stream === stream && previous.width === video.videoWidth && previous.height === video.videoHeight ? previous : { stream, ratio, width: video.videoWidth, height: video.videoHeight });
    }
  }

  useEffect(() => {
    const video = videoRef.current;
    if (!video || !stream) return;
    let cancelled = false;
    let receivedFrame = false;
    video.srcObject = stream;
    const stopFrames = observeVideoFrames(video, (frame) => {
      const disposition = processTrackingFrame(frame);
      if (disposition) trial.deliver(frame, disposition, request);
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
  }, [stream, failPreview, processTrackingFrame, trial, request]);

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
    <section id="camera-panel" ref={cameraRef} className={`${styles.camera} ${calibrating ? styles.calibrating : ""} ${expanded && calibrating ? styles.expanded : ""}`} data-calibrating={calibrating} aria-labelledby="camera-heading" role={expanded && calibrating ? "dialog" : undefined} aria-modal={expanded && calibrating ? true : undefined}>
      <div className={styles.heading}>
        <h2 id="camera-heading">Camera workspace</h2>
        <span>{active ? "Active" : requesting ? "Requesting access" : "Off"}</span>
        {calibrating && <button type="button" data-expand onClick={() => setExpanded(!expanded)}>{expanded ? "Exit expanded view" : "Expand camera"}</button>}
      </div>
      <div className={styles.previewColumn}>
      <div className={styles.frameSpace}>
      <div className={styles.viewport} style={{ "--video-aspect": aspectRatio } as CSSProperties}>
        <video
          ref={videoRef}
          autoPlay
          muted
          playsInline
          aria-label="Live camera preview"
          className={`${styles.video} ${ready ? "" : styles.hidden}`}
          style={{ transform: `scale(${mirrored ? -1 : 1}, ${flipped ? -1 : 1})` }}
          onLoadedMetadata={(event) => updateDimensions(event.currentTarget)}
          onResize={(event) => updateDimensions(event.currentTarget)}
          onError={() => { if (stream) failPreview(stream); }}
        />
        <canvas ref={overlayRef} className={styles.overlay} aria-hidden="true" />
        {ready && (standard || calibrating || saved) && <SensorOverlay polygon={polygon && standard} reading={calibrating && !standard ? undefined : snapshot?.reading ?? null} regions={regions} editable={calibration.state.stage === "regions"} mirrored={mirrored} flipped={flipped} occupied={calibration.state.occupied} width={sourceWidth} height={sourceHeight} onChange={calibration.controller.setRegions} />}
        <CapturePrompt state={calibration.state} />
        {!ready && <p className={styles.message} aria-hidden="true">{message}</p>}
      </div>
      </div>
      <p role="status" aria-label="Camera status" className="sr-only">{message}</p>
      <details className={styles.deviceControls} open={!calibrating}><summary>Camera & tracking controls</summary>
      <div className={styles.controls}>
        <div className={styles.actions}>
          {active || requesting ? (
            <button type="button" onClick={stop}>{requesting ? "Cancel request" : "Turn camera off"}</button>
          ) : (
            <button type="button" onClick={() => start(undefined, request)}>
              {state.status === "inactive" ? "Enable camera" : "Retry camera"}
            </button>
          )}
          <label className={styles.mirror}>
            <input type="checkbox" checked={mirrored} onChange={(event) => setMirrored(event.target.checked)} />
            Mirror preview
          </label>
          <label className={styles.mirror}><input type="checkbox" checked={flipped} onChange={(event) => setFlipped(event.target.checked)} /> Flip vertically</label>
          {showDevices && (
            <label className={styles.device}>
              <span className="sr-only">Camera device</span>
              <select value={state.selectedDeviceId} onChange={(event) => start(event.target.value, request)}>
                <option value="">Default camera</option>
                {missingSelection && <option value={state.selectedDeviceId}>Selected camera unavailable</option>}
                {state.devices.map((device) => <option key={device.deviceId} value={device.deviceId}>{device.label}</option>)}
              </select>
            </label>
          )}
        </div>
        <p className={styles.settings}>
          {active ? (settingsText ? `Negotiated: ${settingsText}` : "Camera settings not reported.") : <>Live preview stays on this device.{" "}
            <select aria-label="Camera request" className={styles.request} disabled={requesting} value={request} onChange={event => setRequest(event.target.value as RequestMode)}>
              {Object.keys(requests).map(mode => <option key={mode} value={mode}>Request {mode}</option>)}
            </select>
          </>}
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
      </div></details>
      </div>
      <div className={styles.calibrationPanel}><CalibrationControls captureFlat={captureFlat} locked={inProgress(timer.snapshot().timer) || timer.snapshot().inspection !== null} timing={timer.snapshot().settings} cameraHold={cameraHold} polygon={polygon} onPolygon={setPolygon} trial={trial} onSetup={() => calibration.controller.startStandard(regions)} onSaveStandard={calibration.saveStandard} onSettings={calibration.updateSettings} cameraChanged={mismatch} contact={snapshot} state={calibration.state} controller={calibration.controller} cameraReady={ready} onSave={calibration.save} onDelete={calibration.remove} /></div>
    </section>
  );
}
