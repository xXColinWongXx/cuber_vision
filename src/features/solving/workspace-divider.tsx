import { useLayoutEffect, useRef } from "react";
import styles from "./solving-workspace.module.css";

const storageKey = "cuber_vision.workspace.timerPercent";
const minimum = 24, maximum = 48, initial = 30;

function resize(element: HTMLElement, percent: number, save = true) {
  const value = Math.max(minimum, Math.min(maximum, Math.round(percent)));
  element.parentElement?.style.setProperty("--timer-share", value + "%");
  element.setAttribute("aria-valuenow", String(value));
  element.setAttribute("aria-valuetext", value + "% timer, " + (100 - value) + "% camera");
  const range = document.querySelector<HTMLInputElement>("#timer-width");
  if (range) range.value = String(value);
  if (save) {
    try { localStorage.setItem(storageKey, String(value)); } catch {}
  }
}

export function WorkspaceWidth() {
  return <label>Timer width<input type="range" id="timer-width" min={minimum} max={maximum} defaultValue={initial} onChange={event => {
    const divider = document.querySelector<HTMLElement>('[aria-controls="timer-panel camera-panel"]');
    if (divider) resize(divider, Number(event.target.value));
  }} /></label>;
}

export function WorkspaceDivider() {
  const divider = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = divider.current;
    if (!element) return;
    try {
      const value = Number(localStorage.getItem(storageKey));
      if (Number.isInteger(value) && value >= minimum && value <= maximum) resize(element, value, false);
    } catch {}
  }, []);
  return <div className={styles.divider} ref={divider} role="separator" aria-label="Timer and camera split"
    tabIndex={0} aria-orientation="vertical" aria-valuemin={minimum} aria-valuemax={maximum}
    aria-valuenow={initial} aria-controls="timer-panel camera-panel"
    title="Drag or use arrow keys to resize. Double-click or press Enter to reset."
    onPointerDown={event => {
      if (event.button === 0 && event.isPrimary) event.currentTarget.setPointerCapture(event.pointerId);
    }}
    onPointerMove={event => {
      const element = event.currentTarget;
      if (!element.hasPointerCapture(event.pointerId)) return;
      const box = element.parentElement!.getBoundingClientRect();
      resize(element, 100 * (event.clientX - box.left) / box.width, false);
    }}
    onLostPointerCapture={event => resize(event.currentTarget, Number(event.currentTarget.getAttribute("aria-valuenow")))}
    onDoubleClick={event => resize(event.currentTarget, initial)}
    onKeyDown={event => {
      const current = Number(event.currentTarget.getAttribute("aria-valuenow"));
      const step = event.shiftKey ? 5 : 1;
      const keys: Record<string, number> = { ArrowLeft: current - step, ArrowRight: current + step, Home: minimum, End: maximum, Enter: initial };
      if (!Object.hasOwn(keys, event.key)) return;
      event.preventDefault();
      resize(event.currentTarget, keys[event.key]);
    }}
  />;
}
