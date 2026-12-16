"use client";

import { PracticeControls, SessionHistory } from "./practice-controls";
import { createPractice } from "../solves/practice";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { CameraPreview } from "@/features/camera/camera-preview";
import { defaultHolds, durations, formatTime, primingProgress, inProgress, type Timer } from "../timer/engine";
import { defaultEvents, startOptions, stopOptions } from "../timer/palm-events";
import { sensors } from "../calibration/geometry";
import { createTimerSession, type TimerSession } from "../timer/session";
import { useTimerInput } from "../timer/use-timer-input";
import { WorkspaceDivider } from "./workspace-divider";
import styles from "./solving-workspace.module.css";

function Clock({ timer, session }: { timer: Timer; session: TimerSession }) {
  const display = useRef<HTMLParagraphElement>(null);
  const { inspection } = session.snapshot();
  const start = timer.start?.evidence;
  useLayoutEffect(() => {
    const element = display.current;
    if (!element || (inspection === null && (start === undefined || timer.phase !== "running"))) return;
    let frame = 0;
    const paint = () => {
      const now = performance.now();
      const remaining = inspection === null ? 0 : 15000 - (now - inspection);
      element.textContent = inspection === null ? formatTime(session.displayTime(now) - start!)
        : remaining <= -2000 ? "DNF" : remaining <= 0 ? "+2" : formatTime(Math.ceil(remaining / 10) * 10);
      frame = requestAnimationFrame(paint);
    };
    paint();
    return () => cancelAnimationFrame(frame);
  }, [start, timer.phase, session, inspection]);
  const elapsed = start !== undefined && timer.stop ? timer.stop.evidence - start : 0;
  return <p key={timer.phase + inspection} ref={display} className={styles.time} role="timer">{timer.reason === "Inspection DNF" ? "DNF" : formatTime(Math.round(elapsed))}</p>;
}

function HoldProgress({ timer, duration }: { timer: Timer; duration: number }) {
  const bar = useRef<HTMLProgressElement>(null);
  useLayoutEffect(() => {
    const element = bar.current;
    if (!element) return;
    let frame = 0;
    const paint = () => {
      element.value = primingProgress(timer, performance.now(), duration);
      if (timer.phase === "priming" && element.value < 1) frame = requestAnimationFrame(paint);
    };
    paint();
    return () => cancelAnimationFrame(frame);
  }, [timer, duration]);
  return <progress ref={bar} className={styles.progress} max={1} aria-label="Priming progress" />;
}

function hint(timer: Timer) {
  const camera = timer.method === "camera";
  switch (timer.phase) {
    case "idle": return camera ? timer.blocked ? "Lift hands, then place both palms" : timer.readiness === "Capture flat hands" ? "Capture flat hands in sensor setup" : timer.readiness ? "Place both palms on the sensors" : "Enable camera and tracking" : "Hold Space to get ready";
    case "priming": return camera ? "Keep both palms still" : "Keep holding Space";
    case "armed": return camera ? "Ready · Lift either hand" : "Ready · Release Space";
    case "running": return camera ? "Return both palms to stop" : "Press Space to stop";
    case "stopped": return camera ? "Lift and replace hands to repeat" : "Hold Space for the next solve";
    case "interrupted": return timer.reason + " · Reset to retry";
  }
}

function timestamp(event: Timer["start"]) {
  return event ? [event.evidence, event.confirmed, event.confirmed - event.evidence].map(value => value.toFixed(1)).join(" / ") + " ms" : "—";
}

function TimingDetails({ session }: { session: TimerSession }) {
  const [data, update] = useState(session.diagnostics);
  useLayoutEffect(() => {
    const id = setInterval(() => update(session.diagnostics()), 150);
    return () => clearInterval(id);
  }, [session]);
  const { frameTime, interval, inference, departure, arrival, rejected, motion, age } = data;
  const ms = (time?: number | null) => time == null ? "—" : time.toFixed(1) + " ms";
  return <>
    {frameTime > 0 && <>
      <p>Frame {ms(frameTime)} · age {ms(age)} · interval {ms(interval)}</p>
      <p>Result {ms(inference)} · latency {ms(inference - frameTime)}</p>
    </>}
    {departure && <p>Start result / paint callback · {ms(departure.result)} / {ms(departure.paint)}</p>}
    {arrival && <p>Stop result / paint callback · {ms(arrival.result)} / {ms(arrival.paint)}</p>}
    {motion && <>
      {sensors.map(key => {
        const { base, displacement, noise, candidate, previous, speed } = motion[key];
        return <p key={key}>{key} · armed x/y/width { [base.x, base.y, base.width].map(n => n.toFixed(3)).join("/") }
          {" "}· angle {base.angle?.toFixed(2)} rad · movement {displacement.toFixed(3)} palms · noise {noise.toFixed(3)}
          {" "}· speed {speed.toFixed(2)} palms/s · area {previous ? Math.round(previous.area * 100) + "%" : "—"} · departure candidate {ms(candidate)}</p>;
      })}
      <p>Arrival candidate {ms(motion.arrival)}</p>
      <p>{motion.rejection}</p>
    </>}
    {rejected && <p>Last failed start · {rejected}</p>}
  </>;
}

export function SolvingWorkspace() {
  const [practice] = useState(() => createPractice());
  useEffect(() => { void practice.prepare(); }, [practice]);
  const book = useSyncExternalStore(practice.subscribe, practice.snapshot, practice.snapshot);
  const [session] = useState(() => createTimerSession(undefined, practice));
  const { timer, inspection, mode, diagnostic, holds, settings } = useSyncExternalStore(session.subscribe, session.snapshot, session.snapshot);
  useTimerInput(session);
  const [inspect, setInspect] = useState(false);
  useLayoutEffect(() => {
    const frame = requestAnimationFrame(() => session.paint(timer.phase, performance.now()));
    return () => cancelAnimationFrame(frame);
  }, [session, timer.phase]);
  const holdMs = holds[timer.method];
  const busy = inProgress(timer) || inspection !== null || diagnostic;
  const audio = useRef<AudioContext | null>(null);
  useEffect(() => () => { session.warnings(); void audio.current?.close(); }, [session]);
  const [audioError, setAudioError] = useState(false);
  async function sound(enabled: boolean) {
    if (!enabled) return session.warnings();
    try {
      const context = audio.current ??= new AudioContext();
      await context.resume();
      if (context.state !== "running") throw Error();
      setAudioError(false);
      session.warnings(seconds => {
        if (context.state !== "running") return;
        const tone = context.createOscillator();
        const gain = context.createGain();
        gain.gain.value = 0.08;
        tone.frequency.value = seconds === 8 ? 660 : 880;
        tone.connect(gain).connect(context.destination);
        tone.start();
        tone.stop(context.currentTime + 0.2);
      });
    } catch { setAudioError(true); }
  }
  const prompt = inspection === null && mode !== "off" && !diagnostic && !inProgress(timer) && timer.phase !== "interrupted"
    ? timer.method === "keyboard" ? "Press Space to inspect" : mode === "manual" ? "Start inspection when tracking is ready" : "Hold and lift to inspect"
    : mode === "hands-free" && inspection === null && timer.method === "camera" && timer.phase === "armed" && !diagnostic
      ? "Lift either hand to inspect" : hint(timer);
  return (
    <main id="workspace" className={styles.workspace} tabIndex={-1}>
      <PracticeControls practice={practice} book={book} />
      <div className={styles.practiceSurface}>
        <section id="timer-panel" className={styles.timer} aria-labelledby="timer-heading" data-phase={timer.phase}>
          <h2 id="timer-heading" className="sr-only">Timer</h2>
          <div className={styles.methods} role="group" aria-label="Timing method">
            {(["camera", "keyboard"] as const).map(method => <button key={method} type="button"
              disabled={busy || !book.current} aria-pressed={timer.method === method}
              onClick={() => { session.select(method); document.getElementById("workspace")?.focus({ preventScroll: true }); }}>
              {method === "camera" ? "Camera timing" : "Keyboard timing"}
            </button>)}
          </div>
          <div className={styles.selection}>
            <label>Inspection <select aria-label="Inspection" disabled={busy} value={mode} onChange={event => {
              session.inspectionMode(event.target.value as typeof mode);
              document.getElementById("workspace")?.focus({ preventScroll: true });
            }}>
              <option value="off">Off</option><option value="manual">Manual</option><option value="hands-free">Hands-free</option>
            </select></label>
            <label><input type="checkbox" onChange={event => sound(event.target.checked)} /> {audioError ? "Audio unavailable" : "Audio cues"}</label>
            {mode !== "off" && !busy && <button disabled={!book.current || timer.phase === "interrupted" || (timer.method === "camera" && !timer.readiness)}
              onClick={() => { session.inspect(); document.getElementById("workspace")?.focus({ preventScroll: true }); }}>Start inspection</button>}
          </div>
          <Clock timer={timer} session={session} />
          <HoldProgress timer={timer} duration={holdMs} />
          <p role="status" aria-label="Timer status" className={styles.status}><strong>{inspection !== null ? "Inspection · " : ""}{timer.phase}</strong> · {prompt}</p>
          <button className={styles.reset} type="button" onClick={() => { session.reset(); document.getElementById("workspace")?.focus({ preventScroll: true }); }}>
            {inspection !== null ? "Cancel inspection" : inProgress(timer) ? "Cancel solve" : "Reset timer"}
          </button>
          <details className={styles.diagnostics}>
            <summary>Priming duration · {holdMs} ms</summary>
            <fieldset className={styles.holds} disabled={inspection !== null || timer.phase === "armed" || timer.phase === "running"}>
              {(["camera", "keyboard"] as const).map(method => <label key={method}>
                {method === "camera" ? "Camera" : "Keyboard"}
                <select aria-label={method === "camera" ? "Camera priming duration" : "Keyboard priming duration"}
                  value={holds[method]} onChange={event => session.configure({ ...holds, [method]: Number(event.target.value) })}>
                  {durations.map(ms => <option key={ms} value={ms}>{ms} ms</option>)}
                </select>
              </label>)}
              <button type="button" onClick={() => session.configure(defaultHolds)}>Reset durations</button>
            </fieldset>
          </details>
          <details className={styles.diagnostics}>
            <summary>Timing sensitivity</summary>
            <fieldset className={styles.holds} disabled={busy}>
              <label>Start movement<select value={settings.start} onChange={event => session.configureEvents({ ...settings, start: Number(event.target.value) })}>
                {startOptions.map(value => <option key={value} value={value}>{value} palms</option>)}
              </select></label>
              <label>Stop palm area<select value={settings.stop} onChange={event => session.configureEvents({ ...settings, stop: Number(event.target.value) })}>
                {stopOptions.map(value => <option key={value} value={value}>{value * 100}%</option>)}
              </select></label>
              <button type="button" onClick={() => session.configureEvents(defaultEvents)}>Reset timing sensitivity</button>
            </fieldset>
          </details>
          <details className={styles.diagnostics} onToggle={event => setInspect(event.currentTarget.open)}>
            <summary>Timer diagnostics</summary>
            <p>{timer.method} · {timer.detection ?? (timer.method === "keyboard" ? "manual" : "awaiting sensors")} · {timer.phase} · hold {holdMs} ms</p>
            {timer.method === "camera" && <p>Placement · {timer.readiness || "unavailable"}</p>}
            {timer.start && timer.method === "camera" && <p>Start · {timer.departed} palm movement{timer.stop && " · Stop · confirmed bilateral return"}</p>}
            <p>Evidence / confirmation / delay</p>
            <p>Start · {timestamp(timer.start)}</p>
            <p>Stop · {timestamp(timer.stop)}</p>
            {inspect && timer.method === "camera" && <TimingDetails session={session} />}
            {timer.reason && <p>{timer.reason}</p>}
          </details>
        </section>
        <WorkspaceDivider />
        <CameraPreview cameraHold={holds.camera} timer={session} />
      </div>
      <SessionHistory key={book.active.id} practice={practice} book={book} />
    </main>
  );
}
