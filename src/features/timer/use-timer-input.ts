import { useEffect } from "react";
import type { TimerSession } from "./session";

export function useTimerInput(session: TimerSession) {
  useEffect(() => {
    session.restoreHolds();
    function key(event: KeyboardEvent) {
      if (event.code !== "Space" || session.snapshot().timer.method !== "keyboard") return;
      const editing = event.target instanceof HTMLElement && (event.target.isContentEditable ||
        event.target.closest("input,textarea,select,button,a,summary,dialog,#preferences,[role=dialog],[role=separator],[role=button],[role=textbox]"));
      if (editing || event.defaultPrevented || event.isComposing || event.ctrlKey || event.altKey || event.metaKey || event.shiftKey ||
          document.visibilityState === "hidden" || document.querySelector("[data-calibrating=true],dialog[open]")) {
        if (event.type === "keyup") {
          if (["priming", "armed"].includes(session.snapshot().timer.phase)) session.invalidate("Space released outside timer");
          else session.key("up", performance.now());
        }
        return;
      }
      event.preventDefault();
      if (!event.repeat) session.key(event.type === "keydown" ? "down" : "up", performance.now());
    }
    function blur() {
      if (session.snapshot().timer.method === "keyboard") session.invalidate("Keyboard focus lost");
    }
    function visibility() { if (document.visibilityState === "hidden") session.invalidate("Page hidden"); }
    const interval = setInterval(() => session.tick(performance.now()), 25);
    window.addEventListener("keydown", key);
    window.addEventListener("keyup", key);
    window.addEventListener("blur", blur);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      clearInterval(interval);
      window.removeEventListener("keydown", key);
      window.removeEventListener("keyup", key);
      window.removeEventListener("blur", blur);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [session]);
}
