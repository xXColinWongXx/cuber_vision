"use client";

import { createContext, createElement, type ReactNode, useContext, useCallback, useEffect, useRef, useState } from "react";

type User = { id: string; name: string; email: string; password: boolean; emailVerified: boolean; expiresAt: string };
export type Identity = { configured: boolean; google?: boolean; user: User | null; unavailable?: boolean };

function useSession() {
  const [identity, setIdentity] = useState<Identity>();
  const channel = useRef<BroadcastChannel | null>(null);
  const sequence = useRef(0);
  const refresh = useCallback(async (announce = false) => {
    const request = ++sequence.current;
    if (announce) channel.current?.postMessage("refresh");
    try {
      const response = await fetch("/api/auth/get-session", { cache: "no-store", signal: AbortSignal.timeout(5000) });
      if (!response.ok) throw Error();
      const next: Identity = await response.json();
      if (request === sequence.current) setIdentity(next);
      return next;
    } catch {
      if (request === sequence.current) setIdentity(current =>
        !announce && !navigator.onLine && current?.user && Date.parse(current.user.expiresAt) > Date.now()
          ? current : { configured: false, user: null, unavailable: true });
    }
  }, []);
  useEffect(() => {
    const check = () => { if (!document.hidden) void refresh(); };
    const resume = (event: PageTransitionEvent) => { if (event.persisted) check(); };
    if (typeof BroadcastChannel !== "undefined") {
      channel.current = new BroadcastChannel("cuber-vision-identity");
      channel.current.onmessage = () => { setIdentity({ configured: false, user: null }); void refresh(); };
    }
    let active = true;
    queueMicrotask(() => {
      if (!active) return;
      const connected = new URLSearchParams(location.search).get("account") === "connected";
      if (connected) history.replaceState(history.state, "", location.pathname);
      void refresh(connected);
    });
    window.addEventListener("pageshow", resume);
    window.addEventListener("focus", check);
    window.addEventListener("online", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      active = false;
      channel.current?.close();
      window.removeEventListener("pageshow", resume);
      window.removeEventListener("focus", check);
      window.removeEventListener("online", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, [refresh]);
  useEffect(() => {
    if (!identity?.user) return;
    const delay = Math.max(1000, Date.parse(identity.user.expiresAt) - Date.now());
    const timeout = setTimeout(() => void refresh(), Math.min(delay, 300000));
    return () => clearTimeout(timeout);
  }, [identity, refresh]);
  return { identity, refresh };
}

const IdentityContext = createContext<ReturnType<typeof useSession> | null>(null);

export function IdentityProvider({ children }: { children: ReactNode }) {
  return createElement(IdentityContext.Provider, { value: useSession() }, children);
}

export function useIdentity() {
  return useContext(IdentityContext)!;
}
