"use client";

import { createPortal } from "react-dom";
import { Icon } from "../solving/icon";
import { feedback, HandStatus } from "./hand-status";
import { fitIssue } from "../vision/placement";
import { SetupGuide, SetupPrompt } from "./setup-guide";
import { compareReferences } from "../vision/contact";
import { inProgress } from "../timer/engine";
import type { TimerSession } from "../timer/session";
import { useContact } from "../vision/use-contact";
import type { HandObservation } from "../vision/hand-observation";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { initialRegions } from "../calibration/geometry";
import { cameraChanged } from "../calibration/profile";
import { useCalibration } from "../calibration/use-calibration";
import { CalibrationControls, Diagnostics } from "../calibration/calibration-controls";
import { CapturePrompt } from "../calibration/capture-prompt";
import { SensorOverlay } from "../calibration/sensor-overlay";
import { useHandTracking } from "../vision/use-hand-tracking";
import { TrackingControls } from "../vision/tracking-controls";
import { observeVideoFrames } from "./observe-video-frames";
import { useCameraOrientation } from "./use-mirror-preference";
import { requests, type RequestMode } from "./camera-controller";
import { useCamera } from "./use-camera";
import styles from "./camera-preview.module.css";

type Props = {
  timer: TimerSession; cameraHold: number; hands: HTMLDivElement | null; devices: HTMLDivElement | null;
  sensorsPanel: HTMLDivElement | null; advanced: HTMLDivElement | null; onSetup: (text: string) => void; cameraSettings: () => void;
};

export function CameraPreview({ timer, cameraHold, hands, devices, sensorsPanel, advanced, onSetup, cameraSettings }: Props) {
  const { state, start, stop, failPreview } = useCamera();
  const autoTrack = useRef(false);
  const [large, setLarge] = useState(false);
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
  const [guide, setGuide] = useState(false);
  const [temporary, setTemporary] = useState(false);
  const { stage, candidate } = calibration.state;
  const editing = stage !== "idle";
  const { mode, sensitivity, placement, tolerance, setup } = calibration.state.settings;
  const standard = mode === "standard";
  const saved = calibration.state.saved;
  const base = standard ? setup ?? saved : saved;
  const mismatch = Boolean(stream && base && cameraChanged(base.camera, {
    width: sourceWidth, height: sourceHeight, deviceId: state.settings?.deviceId ?? "", facingMode: state.settings?.facingMode ?? "",
  }));
  const regions = !editing ? base?.regions ?? initialRegions : calibration.state.regions;
  const virtual = useMemo(() => ({ regions, sensitivity, placement, tolerance, camera: { width: sourceWidth, height: sourceHeight } }), [regions, sensitivity, placement, tolerance, sourceWidth, sourceHeight]);
  const precision = candidate ?? (editing || calibration.state.mismatch ? null : saved);
  const invalidProfile = !standard && (!precision || (["left", "right"] as const).some(key =>
    compareReferences(precision.references.rest[key], precision.references.hover[key], precision.camera.height / precision.camera.width).issue));
  const { snapshot, trial, act, finishTest, observe: observeContact } = useContact(
    standard || !precision ? virtual : precision, stream, timer, stage === "flat" || invalidProfile);
  const verified = !invalidProfile && snapshot?.stage === "verified";
  if (guide && verified && !editing) setGuide(false);
  const calibrating = editing || (guide && !verified && (state.status === "requesting" || !!stream));
  useLayoutEffect(() => { timer.editing(calibrating); }, [timer, calibrating]);
  const observeCalibration = calibration.observe;
  const observe = useCallback((frame: HandObservation | null) => {
    observeCalibration(frame);
    observeContact(frame);
  }, [observeCalibration, observeContact]);
  const { canvas: overlayRef, processFrame: processTrackingFrame, ...tracking } = useHandTracking(videoRef, stream, mirrored, state.muted, flipped, observe);

  const expanded = editing ? calibration.state.expanded : large && Boolean(stream);
  const setExpanded = editing ? calibration.controller.setExpanded : setLarge;
  useEffect(() => { calibration.controller.setTracking(tracking.enabled && tracking.state?.status === "active"); }, [calibration.controller, tracking.enabled, tracking.state?.status]);
  useEffect(() => {
    if (!expanded) return;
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
  const trackingActive = tracking.state?.status === "active";
  const failed = tracking.state?.status === "error" || tracking.state?.status === "unavailable";
  useEffect(() => {
    if (ready && autoTrack.current) {
      autoTrack.current = false;
      tracking.start();
    }
  }, [ready, tracking]);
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

  const { timer: clock, inspection, diagnostic } = timer.snapshot();
  const locked = inProgress(clock) || inspection !== null || diagnostic;
  const contact = trackingActive ? snapshot : null;
  const threshold = clock.phase === "running" || contact?.test.phase === "running" ? timer.snapshot().settings.stop : undefined;
  const messages = { left: feedback(contact, "left", threshold), right: feedback(contact, "right", threshold) };
  if (stage === "regions" && contact) {
    for (const side of ["left", "right"] as const) {
      const item = contact.reading[side];
      if (!fitIssue(item, item.observedAtMs ?? -1)) messages[side] = "Fits";
    }
  }
  const guidance = requesting ? "Allow camera access." : !active ? state.status === "inactive" ? "Set up your camera." : "Check camera access."
    : !ready ? "Waiting for video…" : failed ? "Retry hand tracking." : !trackingActive ? tracking.enabled ? "Starting hand tracking…" : "Resume hand tracking."
    : invalidProfile ? "Calibrate Precision or select Standard." : !snapshot ? "Waiting for tracking…"
    : verified ? "" : snapshot.warning || (snapshot.calibrated ? "Verify camera timing." : "Complete camera setup.");
  useEffect(() => { onSetup(guidance); }, [guidance, onSetup]);
  function editRegions() {
    if (locked) return;
    setLarge(false);
    setGuide(true);
    if (verified) calibration.controller.begin();
    window.scrollTo(0, 0);
  }
  function enable(guided: boolean) {
    setLarge(false);
    setGuide(guided);
    autoTrack.current = true;
    start(undefined, request);
    window.scrollTo(0, 0);
  }
  function exit() {
    if (stage === "idle" && (contact?.capturing || contact?.stage === "testing")) act("cancel");
    setGuide(false);
    setLarge(false);
    calibration.controller.cancel();
    if (requesting) stop();
  }
  function finish() {
    const result = finishTest();
    if (!result) return;
    setTemporary(!calibration.complete(result));
    setGuide(false);
    window.scrollTo(0, 0);
  }
  const positioning = stage === "setup" || (stage === "idle" && (invalidProfile || contact?.stage === "position"));
  const connected = ready && trackingActive && (!!contact || editing);
  const calibrationControls = <CalibrationControls advanced={advanced} locked={locked} timing={timer.snapshot().settings} cameraHold={cameraHold} polygon={polygon} onPolygon={setPolygon} trial={trial} onSetup={editRegions} onSettings={calibration.updateSettings} cameraChanged={mismatch} contact={snapshot} state={calibration.state} controller={calibration.controller} cameraReady={ready} onDelete={calibration.remove} />;
  const toggles = [
    { name: "mirror", label: "Mirror preview", value: mirrored, change: setMirrored },
    { name: "flip", label: "Flip vertically", value: flipped, change: setFlipped },
    { name: "hands", label: "Show landmarks", value: tracking.overlay, change: tracking.setOverlay },
  ] as const;
  const trackingControls = (
        <TrackingControls
          available={ready}
          enabled={tracking.enabled}
          state={tracking.state}
          diagnostics={tracking.diagnostics}
          onStart={tracking.start}
          onStop={tracking.stop}
          advanced={advanced}
        />
  );
  return (
    <section id="camera-panel" ref={cameraRef} className={`${styles.camera} ${calibrating ? styles.calibrating : ""} ${expanded ? styles.expanded : ""}`} data-calibrating={calibrating} aria-labelledby="camera-heading" role={expanded ? "dialog" : undefined} aria-modal={expanded || undefined}>
      <div className={styles.heading}>
        <h2 id="camera-heading" aria-label="Camera workspace"><Icon name="camera"/>Camera</h2>
        <span className={styles.state} data-error={failed} data-live={trackingActive}>{requesting ? "Connecting" : !active ? "Off" : failed ? "Tracking error" : !trackingActive ? tracking.enabled ? "Starting tracking" : "Tracking off" : "Tracking on"}</span>
        {calibrating && !expanded && <button onClick={exit}>{requesting ? "Cancel request" : "Exit setup"}</button>}
        {ready && !calibrating && !expanded && trackingActive && <button className={verified ? "" : "primary"}
          disabled={locked} onClick={editRegions}>{verified ? "Reconfigure camera" : "Set up camera timing"}</button>}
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
        {ready && (standard || calibrating || saved) && <SensorOverlay messages={stage === "regions" || (editing && stage !== "flat") ? undefined : messages} polygon={polygon && standard} reading={editing && !standard && stage !== "flat" ? undefined : snapshot?.reading ?? null} regions={regions} editable={calibration.state.stage === "regions"} mirrored={mirrored} flipped={flipped} occupied={calibration.state.occupied} width={sourceWidth} height={sourceHeight} onChange={calibration.controller.setRegions} />}
        <CapturePrompt state={calibration.state} />
      </div>
      {calibrating && connected && contact && !positioning && (stage === "flat" || stage === "idle") && <SetupPrompt snapshot={contact} hold={cameraHold}/>}
      {!ready && <div className={styles.message}>
        <svg className={styles.framing} width="220" height="110" viewBox="0 0 220 110" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinejoin="round">
          <path d="M25 7H6v18m189-18h19v18M6 85v18h19m170 0h19V85"/>
          <g strokeDasharray="4 4" strokeWidth="1.5"><rect x="24" y="40" width="43" height="46" rx="5"/><rect x="153" y="40" width="43" height="46" rx="5"/></g>
          <g stroke="var(--accent)" strokeWidth="1.6">
            <path d="M110 19l30 16v34l-30 16-30-16V35z" fill="#312e49"/>
            <path d="M110 19l30 16-30 16-30-16z" fill="#514b77"/>
            <path d="M110 51v34M90 30l30 16v34m-20-55 30 16v33M130 30l-30 16v34m20-55L90 41v33M80 46l30 16 30-16M80 57l30 16 30-16"/>
          </g>
        </svg>
        <h3>{requesting ? "Allow access in your browser" : active ? "Connecting camera" : state.status === "inactive" ? "Time solves with your hands" : "Camera unavailable"}</h3>
        <p>{state.status === "inactive" ? "Frame your cube and both hands. We’ll guide you through the sensor setup." : message}</p>
        {!active && !calibrating && (requesting ? <button onClick={stop}>Cancel request</button> : <button className="primary" onClick={() => enable(clock.method === "camera")}><Icon name="camera"/>{state.status !== "inactive" ? "Retry camera" : clock.method === "camera" ? "Set up camera timing" : "Enable camera"}</button>)}
        <small><Icon name="lock" size={14}/>Video stays on this device</small>
      </div>}
      {ready && !calibrating && (failed || clock.method === "keyboard") && guidance && <div className={styles.prompt}>{failed ? tracking.state?.message : guidance}</div>}
      </div>
      <p role="status" aria-label="Camera status" className="sr-only">{message}</p>
      <div className={styles.toolbar}>
        {ready && !trackingActive && (!tracking.enabled || failed) && <button onClick={tracking.start}>{failed ? "Try tracking again" : "Resume hand tracking"}</button>}
        {active && <button title="Turn camera off" aria-label="Turn camera off" onClick={stop}><Icon name="power"/></button>}
        {toggles.map(item => <label key={item.name} className="action" title={item.label}>
          <input aria-label={item.label} type="checkbox" checked={item.value} onChange={event => item.change(event.target.checked)}/><Icon name={item.name}/>
        </label>)}
        <span>{verified && !calibrating ? temporary ? "Verified for this page only" : "Timing verified" : ready ? standard ? "Standard setup" : "Precision setup" : requesting || active ? "Connecting…" : "Camera is off."}</span>
        {!calibrating && !expanded && <button title="Camera settings" aria-label="Camera settings" onClick={cameraSettings}><Icon name="settings"/></button>}
        <button data-expand disabled={!active} title={expanded ? "Exit expanded view" : "Expand camera"} aria-label={expanded ? "Exit expanded view" : "Expand camera"} onClick={() => setExpanded(!expanded)}><Icon name={expanded ? "close" : "expand"}/></button>
      </div>
      {calibrating && <details className={styles.deviceControls}><summary>Camera &amp; tracking controls</summary>{trackingControls}</details>}
      </div>
      {calibrating && <div className={styles.calibrationPanel}>
        <SetupGuide state={positioning ? "setup" : stage} standard={standard} connected={connected}
          error={failed ? tracking.state?.message ?? guidance : guidance} snapshot={contact} messages={messages}
          act={act} begin={() => stage === "setup" ? calibration.controller.next() : calibration.controller.startRegions(regions)}
          back={() => stage === "idle" ? calibration.controller.begin() : calibration.controller.back()} finish={finish}>
          {calibrationControls}
        </SetupGuide>
        {contact && <Diagnostics contact={contact} sensitivity={sensitivity} stage={stage}/>}
      </div>}
      {!calibrating && sensorsPanel && createPortal(calibrationControls, sensorsPanel)}
      {hands && createPortal(<>
        <HandStatus messages={messages}/>
        {verified && !calibrating && <small>Moved the camera? Reconfigure before timing.</small>}
      </>, hands)}
      {devices && createPortal(<>
          {!active && !requesting && clock.method === "camera" && <button onClick={() => enable(false)}>Enable camera preview</button>}
          {showDevices && (
            <label className={styles.device}>
              <span>Camera device</span>
              <select disabled={requesting} value={state.selectedDeviceId} onChange={(event) => {
                if (locked && !window.confirm("Interrupt timing and change camera?")) return;
                autoTrack.current = !active;
                start(event.target.value, request);
              }}>
                <option value="">Default camera</option>
                {missingSelection && <option value={state.selectedDeviceId}>Selected camera unavailable</option>}
                {state.devices.map((device) => <option key={device.deviceId} value={device.deviceId}>{device.label}</option>)}
              </select>
            </label>
          )}

        <p className={styles.settings}>
          {active ? (settingsText ? `Negotiated: ${settingsText}` : "Camera settings not reported.") : <>Live preview stays on this device.{" "}
            <select aria-label="Camera request" className={styles.request} disabled={requesting} value={request} onChange={event => setRequest(event.target.value as RequestMode)}>
              {Object.keys(requests).map(mode => <option key={mode} value={mode}>Request {mode}</option>)}
            </select>
          </>}
        </p>
        <div className={styles.orientation}>{toggles.map(item => <label key={item.name}>
          <input type="checkbox" checked={item.value} onChange={event => item.change(event.target.checked)}/>{{ mirror: "Horizontal reflection", flip: "Vertical reflection", hands: "Landmark overlay" }[item.name]}
        </label>)}</div>
        {!calibrating && trackingControls}
      </>, devices)}
    </section>
  );
}
