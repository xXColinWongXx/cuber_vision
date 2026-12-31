"use client";

import { AccountControl } from "../account/account-control";
import { useIdentity } from "../account/use-identity";
import { PracticeControls, SessionHistory } from "./practice-controls";
import { browserPractice } from "../../lib/storage/practice";
import { DataSettings } from "./data-settings";
import { createPractice, type Practice } from "../solves/practice";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { CameraPreview } from "@/features/camera/camera-preview";
import { defaultHolds, durations, formatTime, primingProgress, inProgress, type Timer } from "../timer/engine";
import { defaultEvents, startOptions, stopOptions } from "../timer/palm-events";
import { sensors } from "../calibration/geometry";
import { createTimerSession, type TimerSession } from "../timer/session";
import { useTimerInput } from "../timer/use-timer-input";
import { Icon } from "./icon";
import { WorkspaceWidth, WorkspaceDivider } from "./workspace-divider";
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
    function refresh() {
      cancelAnimationFrame(frame);
      if (!document.hidden) paint();
    }
    refresh();
    window.addEventListener("focus", refresh);
    window.addEventListener("pageshow", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("focus", refresh);
      window.removeEventListener("pageshow", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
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

function hint(timer: Timer, preparing: boolean, inspecting: boolean, ready: boolean, error: boolean, setup: string) {
  const camera = timer.method === "camera";
  if (timer.phase === "interrupted") return timer.reason + " · Reset to retry";
  if (timer.phase === "running") return camera ? "Return both hands flat to stop." : "Press Space to stop.";
  if (timer.phase === "armed") {
    if (preparing && camera) return "Lift either hand to begin inspection.";
    return camera ? "Lift either hand to start." : "Release Space to start.";
  }
  if (timer.phase === "priming") {
    if (preparing && camera) return "Hold to prepare inspection.";
    return camera ? "Hold your hands still." : "Keep holding Space.";
  }
  if (camera && setup) return setup;
  if (!ready) return error ? "Retry scramble to continue." : "Preparing next scramble…";
  if (!camera && timer.phase === "stopped") return preparing ? "Scramble again, then tap Space to inspect." : "Scramble again, then hold Space.";
  if (!camera) return preparing ? "Tap Space to begin inspection." : "Hold Space to prime.";
  if (timer.blocked) return timer.phase === "stopped" ? "Lift your hands and scramble again." : "Lift both hands to reset.";
  if (inspecting && timer.motion) return "Inspect the cube.";
  return preparing ? "Place both hands to begin inspection." : "Place both hands flat.";
}

function Guide({ camera, enabled, hold }: { camera: boolean; enabled: boolean; hold: number }) {
  const guide = useRef<HTMLDialogElement>(null);
  return <>
    <button className="quiet" onClick={() => guide.current?.showModal()}><Icon name="help" />How to use</button>
    <dialog className={styles.guide} aria-label="How to use" ref={guide}>
      <h2>{camera ? "Camera" : "Keyboard"} timing{enabled ? " with inspection" : ""}</h2>
      <p>Scramble your cube using the moves above.</p>
      <ol>
        {camera ? <>
          <li>Choose Set up camera timing. Frame your desk, fit both sensors, capture flat hands and pass the timing test. For each solve, place one open palm down inside each sensor.</li>
          {enabled && <li>Hold for {hold} ms after placement settles. At blue Inspection ready, lift either hand to inspect. Put the cube down and return both hands flat for a second hold. The countdown continues.</li>}
          <li>Hold still for {hold} ms after placement settles. Amber means priming. At green Armed, lift either hand to start. Return both hands flat to stop.</li>
          <li>Lift away, scramble again and replace both hands for the next attempt.</li>
        </> : <>
          <li>Select Keyboard timing to focus the timer.</li>
          {enabled && <li>Tap and release Space to inspect. The countdown continues through the next hold.</li>}
          <li>Hold Space for {hold} ms. Amber means priming. At green Armed, release Space to start. Press Space to stop, then release it.</li>
          <li>Scramble again and {enabled ? "tap Space to inspect" : "hold Space to prime"} for the next attempt.</li>
        </>}
      </ol>
      {enabled && <p>Start before 15 seconds. From 15 seconds, +2 applies. At 17 seconds the attempt is DNF.</p>}
      <button className="primary" onClick={() => { guide.current?.close(); document.getElementById("workspace")?.focus({ preventScroll: true }); }}>Got it</button>
    </dialog>
  </>;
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
    <p>Attempt · {data.attempt ?? "none"} · Priming elapsed {ms(data.primingMs)}</p>
    <p>Last rejection · {rejected || "none"} · Last reset · {data.resetReason || "none"}</p>
    {session.snapshot().timer.method === "camera" && <>
      <p>Left · {data.left} · Right · {data.right}</p>
      <p>Armed baseline · {data.baseline}</p>
      <p>Inspection departure · {timestamp(data.inspectionStart)}</p>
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
    </>}
  </>;
}

export function SolvingWorkspace() {
  const accounts = useIdentity();
  const owner = accounts.identity?.user?.id ?? null;
  const [scope, setScope] = useState(() => ({ owner: null as string | null, recovery: new Map<string | null, Practice>(), practice: createPractice(undefined, browserPractice()) }));
  const { practice } = scope;
  const identified = !!accounts.identity;
  useEffect(() => {
    void practice.prepare();
    const close = (event: PageTransitionEvent) => { if (!event.persisted) practice.close(); };
    window.addEventListener("pagehide", close);
    return () => window.removeEventListener("pagehide", close);
  }, [practice]);
  const book = useSyncExternalStore(practice.subscribe, practice.snapshot, practice.snapshot);
  useEffect(() => {
    const hasRecovery = [...scope.recovery.values()].some(store => store.snapshot().sessions.some(s => s.count));
    if (!hasRecovery && (book.storage === "local" || book.loading || (book.storage === "temporary" && !book.sessions.some(s => s.count)))) return;
    function warn(event: BeforeUnloadEvent) { event.preventDefault(); }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [book.storage, book.loading, book.sessions, scope.recovery]);
  const available = book.storage !== "temporary";
  useEffect(() => {
    if (owner && scope.owner === owner && available) return practice.connect(owner);
  }, [owner, scope.owner, practice, available]);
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
  const switching = identified && owner !== scope.owner;
  if (switching && !busy && !book.loading && book.storage !== "saving") {
    const recovery = new Map(scope.recovery);
    if (book.storage !== "local") recovery.set(scope.owner, practice);
    const next = recovery.get(owner) ?? createPractice(undefined, browserPractice(owner));
    recovery.delete(owner);
    setScope({ owner, practice: next, recovery });
  }
  useLayoutEffect(() => {
    session.usePractice(practice);
    return () => practice.close(practice.snapshot().storage !== "local");
  }, [practice, session]);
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
  const camera = timer.method === "camera";
  const enabled = mode !== "off" && !diagnostic;
  const preparing = enabled && inspection === null && timer.phase !== "running" && timer.phase !== "interrupted";
  const inspectionReady = camera && preparing && timer.phase === "armed";
  const inspectionPhase = diagnostic ? "diagnostic" : !enabled ? "off" : inspection !== null ? "countdown"
    : inspectionReady ? "ready" : timer.phase === "running" ? "finished" : timer.phase === "interrupted" ? "interrupted" : "preparing";
  const completion = timer.reason === "Inspection DNF" ? "Inspection DNF" : "Solve completed";
  const label = inspectionReady ? "Inspection ready" : inspection !== null ? "Inspection"
    : timer.phase === "stopped" ? completion : "";
  const showPhase = !inspectionReady && timer.phase !== "stopped" && timer.phase !== "idle";
  const [panel, setPanel] = useState(false);
  const { diagram, method: preferred, inspection: inspectEnabled } = book.preferences;
  function setDiagram(diagram: boolean) { practice.preferences({ diagram }); }
  useLayoutEffect(() => {
    session.select(preferred);
    session.inspectionMode(inspectEnabled ? preferred === "camera" ? "hands-free" : "manual" : "off");
  }, [session, preferred, inspectEnabled]);
  const [setup, setSetup] = useState("Set up your camera.");
  const [hands, setHands] = useState<HTMLDivElement | null>(null);
  const [devices, setDevices] = useState<HTMLDivElement | null>(null);
  const [sensorsPanel, setSensorsPanel] = useState<HTMLDivElement | null>(null);
  const [advanced, setAdvanced] = useState<HTMLDivElement | null>(null);
  const prompt = hint(timer, preparing, inspection !== null, Boolean(book.current) || diagnostic, book.error, setup);
  function focusTimer() { document.getElementById("workspace")?.focus({ preventScroll: true }); }
  function preferences(open: boolean, target = "preferences") {
    setPanel(open);
    requestAnimationFrame(() => {
      const element = document.getElementById(open ? target : "workspace-settings");
      element?.focus({ preventScroll: true });
      element?.scrollIntoView({ block: open ? "start" : "nearest" });
    });
  }
  function inspectionControl(primary: boolean) {
    return <label><Icon name="timer" />Inspection
      <select aria-label={primary ? "Inspection" : "Inspection preference"} disabled={busy || book.loading} value={mode} onChange={event => {
        practice.preferences({ inspection: event.target.value !== "off" });
        if (primary) focusTimer();
      }}>
        <option value="off">Off</option>
        {camera ? <option value="hands-free">Hands-free</option> : <option value="manual">On</option>}
      </select>
    </label>;
  }
  return (
    <main id="workspace" className={styles.workspace} tabIndex={-1}>
      <PracticeControls switching={switching} account={<AccountControl sync={book.storage === "local" ? book.sync : undefined} retry={practice.syncNow} {...accounts} disabled={busy || switching || (!!accounts.identity?.configured && book.storage === "saving")} pause={session.editing} />} practice={practice} book={book} show={diagram} setShow={setDiagram} settings={panel} openSettings={() => preferences(!panel)} />
      <div className={styles.practiceSurface}>
        <section id="timer-panel" className={styles.timer} aria-labelledby="timer-heading" data-phase={timer.phase} data-inspection-ready={inspectionReady}>
          <h2 id="timer-heading" className="sr-only">Timer</h2>
          <div className={styles.methods} role="group" aria-label="Timing method">
            {(["camera", "keyboard"] as const).map(method => <button key={method} type="button"
              aria-label={method === "camera" ? "Camera timing" : "Keyboard timing"}
              disabled={busy || book.loading} aria-pressed={timer.method === method}
              onClick={() => { practice.preferences({ method }); focusTimer(); }}>
              <Icon name={method}/>{method === "camera" ? "Camera" : "Keyboard"}
            </button>)}
          </div>
          <div className={styles.inspection}>
            {inspectionControl(true)}
            {enabled && !camera && !busy && <button disabled={!book.current || timer.phase === "interrupted"}
              onClick={() => { session.inspect(); focusTimer(); }}>Start inspection</button>}
          </div>
          <div className={styles.readout}>
            <Clock timer={timer} session={session} />
            <HoldProgress timer={timer} duration={holdMs} />
            <div role="status" aria-label="Timer status" className={styles.status}>
              <span className={!label && !showPhase ? "sr-only" : undefined}>
                {label}<span className={showPhase ? undefined : "sr-only"}>{label && " · "}{timer.phase}</span>
              </span>
              <strong>{prompt}</strong>
              {inspection !== null && timer.phase === "idle" && camera && <small>Return both hands to prime the solve.</small>}
              {preparing && camera && timer.phase === "idle" && !setup && <small>First lift starts inspection. Second lift starts timing.</small>}
            </div>
          </div>
          <div ref={setHands} hidden={!camera} />
          {!camera && <p className={styles.keyTip}><kbd>Space</kbd> {timer.phase === "running" ? "Press once to finish"
            : preparing && !busy ? "Tap to inspect · Hold to prime" : "Hold to prime · Release to start"}</p>}
          <div className={styles.timerTools}>
            <Guide camera={camera} enabled={enabled} hold={holdMs} />
            <button className="quiet" type="button" onClick={() => { session.reset(); focusTimer(); }}>
              <Icon name="reset" />{inspection !== null || (preparing && inProgress(timer)) ? "Cancel inspection" : inProgress(timer) ? "Cancel solve" : "Reset timer"}
            </button>
          </div>
        </section>
        <WorkspaceDivider />
        <CameraPreview cameraHold={holds.camera} timer={session} hands={hands} devices={devices} sensorsPanel={sensorsPanel}
          advanced={advanced} onSetup={setSetup} cameraSettings={() => preferences(true, "camera-settings")} />
      </div>
      {!switching && <SessionHistory busy={busy} key={book.active.id} practice={practice} book={book} />}
      <section id="preferences" aria-label="Settings" className={styles.preferences} hidden={!panel} tabIndex={-1}
        onKeyDown={event => { if (event.key === "Escape") preferences(false); }}>
        <div className={styles.panelTitle}><h2>Settings</h2><button onClick={() => preferences(false)}><Icon name="close"/>Close settings</button></div>
        <div className={styles.groups}>
          <section><h3>Timing</h3>
          {inspectionControl(false)}
          <label><input type="checkbox" onChange={event => sound(event.target.checked)} /> {audioError ? "Audio unavailable" : "Audio cues at 8 and 12 seconds"}</label>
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
          </section>
          <section id="camera-settings" tabIndex={-1}><h3>Camera</h3><div ref={setDevices}/></section>
          <section><h3>Sensors</h3><div ref={setSensorsPanel}/>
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
          </section>
          <section><h3>Appearance</h3>
            <WorkspaceWidth />
            <label><input type="checkbox" checked={diagram} onChange={event => setDiagram(event.target.checked)} />Scramble diagram</label>
          </section>
        </div>
        {!switching && <DataSettings owner={owner} key={scope.owner ?? "guest"} practice={practice} book={book} busy={busy} onRestore={() => session.reset()} />}
        <section><h3>Advanced diagnostics</h3>
          <details className={styles.diagnostics} onToggle={event => setInspect(event.currentTarget.open)}>
            <summary>Timer diagnostics</summary>
            <p>{timer.method} · {timer.detection ?? (timer.method === "keyboard" ? "manual" : "awaiting sensors")} · {timer.phase} · hold {holdMs} ms</p>
            <p>Inspection phase · {inspectionPhase} · Scramble · {book.current ? "ready" : book.error ? "unavailable" : "generating"}</p>
            {timer.method === "camera" && <p>Placement · {timer.readiness || "unavailable"}</p>}
            {timer.start && timer.method === "camera" && <p>Start · {timer.departed} palm movement{timer.stop && " · Stop · confirmed bilateral return"}</p>}
            <p>Evidence / confirmation / delay</p>
            <p>Start · {timestamp(timer.start)}</p>
            <p>Stop · {timestamp(timer.stop)}</p>
            {inspect && <TimingDetails session={session} />}
            {timer.reason && <p>{timer.reason}</p>}
          </details>
          <div ref={setAdvanced}/>
        </section>
      </section>
    </main>
  );
}
