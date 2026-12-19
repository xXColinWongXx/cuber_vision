"use client";

import { useEffect, useRef, useState } from "react";
import type { CalibrationState } from "./calibration-controller";

export function useCaptureAudio(state: Pick<CalibrationState, "stage" | "collecting" | "countdown" | "capturePhase">) {
  const context = useRef<AudioContext | null>(null);
  const nodes = useRef<OscillatorNode[]>([]);
  const lastCue = useRef("");
  const [enabled, setEnabled] = useState(false);
  const [message, setMessage] = useState("");
  async function enable(value: boolean) {
    if (!value) {
      setEnabled(false);
      nodes.current.forEach((node) => { try { node.stop(); } catch {} });
      nodes.current = [];
      if (context.current) { void context.current.close().catch(() => {}); context.current = null; }
      return;
    }
    try {
      const audio = new AudioContext();
      context.current = audio;
      await audio.resume();
      if (context.current !== audio) { await audio.close(); return; }
      if (audio.state !== "running") { context.current = null; await audio.close(); setMessage("Audio unavailable. Follow the on-screen prompts."); return; }
      setEnabled(true); setMessage("");
    } catch { setEnabled(false); setMessage("Audio unavailable. Follow the on-screen prompts."); }
  }
  useEffect(() => {
    const key = `${state.capturePhase}:${state.capturePhase === "preparing" ? state.countdown : ""}`;
    if (!enabled || !context.current || lastCue.current === key) return;
    lastCue.current = key;
    const frequency = state.capturePhase === "preparing" ? 440 : state.capturePhase === "moving" ? 880 : state.capturePhase === "success" ? 660 : 0;
    if (!frequency) return;
    try {
      const audio = context.current, oscillator = audio.createOscillator(), gain = audio.createGain();
      oscillator.frequency.value = frequency;
      gain.gain.setValueAtTime(0.06, audio.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.15);
      oscillator.connect(gain); gain.connect(audio.destination);
      nodes.current.push(oscillator);
      oscillator.onended = () => { nodes.current = nodes.current.filter((node) => node !== oscillator); oscillator.disconnect(); gain.disconnect(); };
      oscillator.start(); oscillator.stop(audio.currentTime + 0.16);
    } catch {}
  }, [enabled, state.capturePhase, state.countdown]);
  useEffect(() => {
    if (state.collecting) return;
    if (state.capturePhase !== "success") nodes.current.forEach((node) => { try { node.stop(); } catch {} });
  }, [state.collecting, state.capturePhase]);
  useEffect(() => {
    if (state.stage !== "idle" || !context.current) return;
    const audio = context.current; context.current = null;
    void audio.close().catch(() => {}).then(() => { if (!context.current) setEnabled(false); });
  }, [state.stage]);
  useEffect(() => () => {
    nodes.current.forEach((node) => { try { node.stop(); } catch {} });
    if (context.current) { void context.current.close().catch(() => {}); context.current = null; }
  }, []);
  return { enabled, enable, message };
}
