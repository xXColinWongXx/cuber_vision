import type { Batch, Page } from "./protocol";

export interface CloudRepository {
  next(): Promise<{ batch: Batch; keys: IDBValidKey[] }>;
  apply(batch: Batch, keys: IDBValidKey[], page: Page): Promise<boolean>;
  state(clear?: boolean): Promise<{ conflict: boolean; pending: boolean }>;
}

export function synchronize(owner: string, repository: CloudRepository, refresh: () => Promise<void>, status: (message: string) => void) {
  const controller = new AbortController();
  const { signal } = controller;
  const channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("practice:" + owner);
  let timeout: ReturnType<typeof setTimeout>;
  let running = false, repeat = false, failures = 0, generation = 0;

  function schedule(delay = 350) {
    if (signal.aborted) return;
    clearTimeout(timeout);
    if (running) repeat = true;
    else timeout = setTimeout(run, delay);
  }

  async function exchange() {
    let more = true;
    while (more && !signal.aborted) {
      const { batch, keys } = await repository.next();
      const response = await fetch("/api/practice", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(batch),
        signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
      });
      if (!response.ok) throw Error(String(response.status));
      const page: Page = await response.json();
      if (signal.aborted) return;
      if (!Array.isArray(page.acknowledged) || page.acknowledged.length !== keys.length ||
          batch.operations.some((op, i) => op.token !== page.acknowledged[i]) ||
          !Number.isSafeInteger(page.cursor) || page.cursor < batch.cursor || typeof page.more !== "boolean" ||
          !Array.isArray(page.sessions) || !Array.isArray(page.solves)) throw Error("Invalid sync response");
      more = await repository.apply(batch, keys, page);
    }
    if (!signal.aborted) await refresh();
  }

  async function report() {
    const current = generation;
    const { pending, conflict } = await repository.state();
    if (current !== generation || signal.aborted) return;
    status(pending ? "Changes pending" : conflict
      ? "Conflicting changes. Review history and reapply edits if needed." : "All changes synced");
  }

  async function run() {
    if (signal.aborted || running) return;
    running = true;
    status("Syncing…");
    try {
      if (navigator.locks) await navigator.locks.request("practice:" + owner, { signal }, exchange);
      else await exchange();
      if (signal.aborted) return;
      failures = 0;
      channel?.postMessage("complete");
      await report();
    } catch (error) {
      if (signal.aborted) return;
      const auth = error instanceof Error && ["401", "403"].includes(error.message);
      status(auth ? "Sign in again to resume sync" : navigator.onLine ? "Sync failed. Changes saved locally." : "Offline · Changes saved locally");
      if (!auth) timeout = setTimeout(run, Math.min(300000, 2000 * 2 ** Math.min(failures++, 8)));
    } finally {
      running = false;
      if (repeat) { repeat = false; schedule(); }
    }
  }

  const wake = () => { if (!document.hidden) schedule(); };
  const offline = () => status("Offline · Changes saved locally");
  if (channel) channel.onmessage = event => {
    if (event.data === "pending") {
      generation++;
      status("Changes pending");
    } else void report().catch(() => schedule());
    void refresh().catch(() => schedule());
  };
  window.addEventListener("online", wake, { signal });
  window.addEventListener("offline", offline, { signal });
  window.addEventListener("focus", wake, { signal });
  document.addEventListener("visibilitychange", wake, { signal });
  schedule();
  return {
    changed() {
      if (signal.aborted) return;
      generation++;
      status(navigator.onLine ? "Changes pending" : "Offline · Changes saved locally");
      channel?.postMessage("pending");
      schedule();
    },
    retry() {
      void repository.state(true).then(() => schedule(0)).catch(() => schedule(0));
    },
    stop() {
      controller.abort();
      clearTimeout(timeout);
      channel?.close();
    },
  };
}
