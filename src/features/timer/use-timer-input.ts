import { useEffect } from "react";
import type { TimerSession } from "./session";

export function useTimerInput(session: TimerSession) {
  useEffect(() => {
    session.restoreHolds();
    function key(event: KeyboardEvent) {
      if (event.code !== "Space" || session.snapshot().timer.method !== "keyboard") return;
      const editing = event.target instanceof Element && ((event.target instanceof HTMLElement && event.target.isContentEditable) ||
        event.target.closest("input,textarea,select,button,a,summary,dialog,#preferences,[contenteditable=true],[role=dialog],[role=separator],[role=button],[role=textbox],[role=checkbox],[role=switch],[role=slider],[role=combobox],[role=menuitem]"));
      if (editing || event.defaultPrevented || event.isComposing || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey ||
          document.visibilityState === "hidden" || document.querySelector("[data-calibrating=true],dialog[open],[aria-modal=true]:not([hidden])")) {
        if (event.type === "keyup") session.releaseKeyboard();
        return;
      }
      const now = performance.now();
      const time = event.timeStamp > 0 && event.timeStamp <= now ? event.timeStamp : now;
      if (session.key(event.type === "keydown" ? "down" : "up", time, event.repeat)) event.preventDefault();
    }
    function suspend() {
      if (session.snapshot().timer.method === "camera") session.cameraLost("Page hidden");
      else session.releaseKeyboard();
    }
    function resume() {
      if (session.snapshot().timer.method === "keyboard") session.tick(performance.now());
    }
    function visibility() {
      if (document.visibilityState === "hidden") suspend();
      else resume();
    }
    const interval = setInterval(() => session.tick(performance.now()), 25);
    window.addEventListener("keydown", key);
    window.addEventListener("keyup", key);
    window.addEventListener("blur", session.releaseKeyboard);
    window.addEventListener("focus", resume);
    window.addEventListener("pagehide", suspend);
    window.addEventListener("pageshow", resume);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      clearInterval(interval);
      window.removeEventListener("keydown", key);
      window.removeEventListener("keyup", key);
      window.removeEventListener("blur", session.releaseKeyboard);
      window.removeEventListener("focus", resume);
      window.removeEventListener("pagehide", suspend);
      window.removeEventListener("pageshow", resume);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [session]);
}
