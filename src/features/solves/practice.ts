import { synchronize } from "./sync";
import { header, type Change, type Library, type PracticeRepository, type Preferences } from "./repository";
import type { Solve, Timer } from "../timer/engine";

export const events = {
  "222": "2×2", "333": "3×3", "444": "4×4", "555": "5×5", "666": "6×6", "777": "7×7",
  pyram: "Pyraminx", minx: "Megaminx", skewb: "Skewb", sq1: "Square-1", clock: "Clock",
};
export type Puzzle = keyof typeof events;
export type Penalty = "none" | "+2" | "DNF";
export type Scramble = { puzzle: Puzzle; text: string };
export type Generator = ((puzzle: Puzzle) => Promise<string>) & { close?: () => void };
function browserGenerator(): Generator {
  let worker: Worker | undefined;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let pending: ((error: Error) => void) | undefined;
  function close() {
    clearTimeout(timeout);
    worker?.terminate();
    worker = undefined;
    pending?.(new Error("Scramble generation failed"));
    pending = undefined;
  }
  const generate: Generator = puzzle => new Promise<string>((resolve, reject) => {
    clearTimeout(timeout);
    const active = worker ??= new Worker("/scramble.worker.js", { type: "module" });
    pending = reject;
    timeout = setTimeout(close, 30000);
    active.onerror = active.onmessageerror = close;
    active.onmessage = ({ data }) => {
      if (typeof data !== "string" || !data.trim()) return close();
      clearTimeout(timeout);
      pending = undefined;
      timeout = setTimeout(close, 120000);
      resolve(data);
    };
    try { active.postMessage(puzzle); } catch { close(); }
  });
  generate.close = close;
  return generate;
}

export type Result = Omit<Solve, "start" | "stop" | "elapsedMs"> & {
  createdAt: string; updatedAt: string; position: number;
  sessionId: string; puzzle: Puzzle; scramble: string; generator: string;
  rawMs: number | null; penalty: Penalty; inspectionMs: number | null;
  source: "completed" | "inspection timeout"; inspectionPenalty: Penalty;
};
export type Session = { id: string; name: string; puzzle: Puzzle; createdAt: string; updatedAt: string; count: number; solves: Result[] };
type Attempt = Scramble & { id: string; sessionId: string };
type State = {
  sync?: string;
  loading: boolean; storage: "local" | "saving" | "temporary" | "conflict" | "failed";
  preferences: Preferences;
  sessions: Session[]; active: Session; current: Scramble | null; previous: Scramble | null;
  error: boolean; locked: boolean; undo: { solve: Result; token?: string } | null;
};

export function inspectionPenalty(ms: number): Penalty {
  return ms >= 17000 ? "DNF" : ms >= 15000 ? "+2" : "none";
}

export function effective(solve: Pick<Result, "rawMs" | "penalty">) {
  return solve.rawMs === null || solve.penalty === "DNF" ? null : solve.rawMs + (solve.penalty === "+2" ? 2000 : 0);
}

function id() {
  return crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint32Array(4))).join("-");
}

function newSession(puzzle: Puzzle, name: string): Session {
  const createdAt = new Date().toISOString();
  return { id: id(), puzzle, name: name.trim().slice(0, 60), createdAt, updatedAt: createdAt, count: 0, solves: [] };
}

export function createPractice(generator: Generator = browserGenerator(), repository?: PracticeRepository) {
  const initial: Session = repository
    ? { id: "", name: "Loading…", puzzle: "333", count: 0, solves: [], createdAt: "", updatedAt: "" }
    : newSession("333", "Practice");
  let state: State = { sessions: [initial], active: initial, current: null, previous: null, locked: !!repository,
    loading: !!repository, storage: "temporary", preferences: { method: "camera", inspection: false, diagram: false },
    error: false, undo: null };
  const listeners = new Set<() => void>();
  let attempt: Attempt | undefined;
  let spare: Scramble | null = null;
  let revision = 0, busy = false, ready = false, writing = false;
  let paused = false;
  let cloud: ReturnType<typeof synchronize> | undefined;
  let refreshNeeded = false;
  async function refresh() {
    if (!repository?.cloud || paused) return;
    refreshNeeded = true;
    if (state.locked || state.storage !== "local") return;
    const before = state;
    const data = await repository.open();
    if (paused || !data) return;
    if (before.active !== state.active || state.locked || state.storage !== "local") return;
    refreshNeeded = false;
    const sessions = data.sessions;
    let active = sessions.find(s => s.id === state.active.id);
    if (!active) {
      active = sessions.find(s => s.id === data.activeId)!;
      revision++;
      spare = null;
      publish({ sessions, active, current: null, previous: null, undo: null, error: false });
      void fill();
    } else {
      if (active.solves.length !== active.count) {
        active.solves = await repository.history(header(active));
        if (paused || before.active !== state.active || state.locked) return;
      }
      publish({ sessions, active, undo: state.undo && active.solves.some(s => s.id === state.undo?.solve.id) ? null : state.undo });
    }
  }
  let opening: Promise<void> | undefined;
  const pending: Change[] = [];
  function publish(change: Partial<State>) {
    state = { ...state, ...change };
    listeners.forEach(listener => listener());
    if (refreshNeeded && (change.locked === false || change.storage === "local") && !state.locked && state.storage === "local")
      queueMicrotask(() => void refresh().catch(() => cloud?.changed()));
  }
  function workspace() {
    const { active, current, previous, preferences } = state;
    return { activeId: active.id, current, previous, preferences };
  }
  async function flush() {
    if (!repository || writing || !ready || !pending.length) return;
    writing = true;
    if (state.storage !== "saving") publish({ storage: "saving" });
    try {
      let changed = false;
      while (pending.length) {
        const change = pending[0];
        changed ||= !!(change.insert || change.edit || change.remove || change.removeSession || change.created || change.previousName);
        await repository.commit(pending[0]);
        pending.shift();
      }
      publish({ storage: "local" });
      if (changed) cloud?.changed();
    } catch (error) {
      publish({ storage: error instanceof Error && error.message === "conflict" ? "conflict" : "failed" });
    } finally { writing = false; }
  }
  function update(change: Partial<State>, mutation: Partial<Change> = {}) {
    const previous = state;
    if (!ready || state.storage === "conflict" || !("current" in change || change.active || change.preferences)) return publish(change);
    const save = (change.storage ?? state.storage) === "local";
    publish(save ? { ...change, storage: "saving" } : change);
    const removed = change.sessions && previous.active.id && !state.sessions.some(s => s.id === previous.active.id);
    pending.push({ workspace: workspace(), session: change.active ? header(change.active) : undefined,
      confirmedSolves: removed && repository?.cloud ? previous.active.solves.map(s => s.id) : undefined,
      removeSession: removed ? previous.active.id : undefined, ...mutation });
    if (save) queueMicrotask(() => void flush());
  }
  function replace(active: Session, change: Partial<State> = {}, mutation: Partial<Change> = {}) {
    active = { ...active, count: active.solves.length, updatedAt: new Date().toISOString() };
    update({ active, sessions: state.sessions.map(s => s.id === active.id ? active : s), ...change }, mutation);
  }
  function load({ sessions, activeId, current, previous, preferences }: Library) {
    revision++;
    spare = null;
    publish({ sessions, active: sessions.find(s => s.id === activeId)!, current, previous, preferences,
      undo: null, error: false, locked: false, loading: false, storage: "local" });
  }
  async function initialize() {
    try {
      const data = await repository!.open();
      ready = true;
      if (data) {
        const undo = state.undo;
        load(data);
        if (undo && undo.solve.sessionId === data.activeId && !state.active.solves.some(s => s.id === undo.solve.id))
          publish({ undo });
      } else {
        const active = newSession("333", "Practice");
        update({ active, sessions: [active], locked: false, loading: false, storage: "local" });
      }
    } catch {
      const active = newSession("333", "Practice");
      publish({ active, sessions: [active], locked: false, loading: false, storage: "temporary" });
    }
    void fill();
  }
  async function library(loadedOnly = false): Promise<Library> {
    const snapshot = workspace();
    const available = loadedOnly ? state.sessions.filter(s => s.solves.length === s.count) : state.sessions;
    const sessions = await Promise.all(available.map(async s => s.count === s.solves.length ? s :
      { ...s, solves: await repository!.history(header(s)) }));
    return { ...snapshot, sessions };
  }
  async function importLibrary(data: Library) {
    if (!repository || state.locked || state.storage !== "local") return false;
    revision++;
    publish({ locked: true, loading: true, storage: "saving" });
    try {
      await repository.replace(repository.cloud ? { ...workspace(), sessions: data.sessions } : data);
      load(repository.cloud ? (await repository.open())! : data);
      cloud?.changed();
      void fill();
      return true;
    } catch (error) {
      publish({ locked: false, loading: false, storage: error instanceof Error && error.message === "conflict" ? "conflict" : "local" });
      void fill();
      return false;
    }
  }
  async function fill() {
    if (paused || state.loading || busy || spare || state.error) return;
    const token = revision, puzzle = state.active.puzzle;
    busy = true;
    try {
      const text = (await generator(puzzle)).trim();
      if (!text) throw Error();
      if (token !== revision) return;
      if (state.current) spare = { puzzle, text };
      else { update({ current: { puzzle, text } }); queueMicrotask(() => void fill()); }
    } catch {
      if (token === revision && !state.current) update({ error: true });
    } finally {
      busy = false;
      if (token !== revision || (!spare && !state.current && !state.error)) void fill();
    }
  }
  function advance(change: Partial<State> = {}, mutation: Partial<Change> = {}) {
    const current = spare;
    spare = null;
    if (!state.current) revision++;
    update({ current, previous: state.current ?? state.previous, error: false, ...change }, mutation);
    void fill();
  }
  async function activate(active: Session, sessions = state.sessions, created = false) {
    if (state.locked) return;
    revision++;
    spare = null;
    if (active.solves.length !== active.count) {
      publish({ locked: true, loading: true });
      try {
        active = { ...active, solves: await repository!.history(header(active)) };
        sessions = sessions.map(s => s.id === active.id ? active : s);
      } catch {
        publish({ locked: false, loading: false, storage: "conflict" });
        void fill();
        return;
      }
    }
    update({ active, sessions, loading: false, locked: false, previous: null, current: null, undo: null, error: false }, { created });
    void fill();
  }
  function create(puzzle: Puzzle, name: string, sessions = state.sessions) {
    if (state.locked || !name.trim()) return;
    const active = newSession(puzzle, name);
    activate(active, [...sessions, active], true);
  }
  return {
    snapshot: () => state,
    attemptId: () => attempt?.id,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    prepare() {
      paused = false;
      if (repository && !opening) {
        if (!state.loading) publish({ loading: true, locked: true });
        opening = initialize();
      }
      return opening ? opening.then(fill) : fill();
    },
    connect(owner: string) {
      if (!repository?.cloud) return;
      cloud?.stop();
      const connection = synchronize(owner, repository.cloud, refresh, sync => publish({ sync }));
      cloud = connection;
      return () => {
        connection.stop();
        if (connection === cloud) cloud = undefined;
      };
    },
    syncNow() { cloud?.retry(); },
    close(keepStorage = false) {
      paused = true;
      cloud?.stop();
      revision++;
      generator.close?.();
      if (!keepStorage) {
        repository?.close();
        if (ready) {
          opening = undefined;
          ready = false;
        }
      }
    },
    retry: flush, library, importLibrary,
    preferences(change: Partial<Preferences>) {
      if (!state.loading) update({ preferences: { ...state.preferences, ...change } });
    },
    next() { if (!state.locked) advance(); },
    previous() {
      if (state.locked || !state.previous) return;
      revision++;
      spare = state.current;
      update({ current: state.previous, previous: null, error: false });
    },
    puzzle(puzzle: Puzzle) {
      const existing = state.sessions.find(s => s.puzzle === puzzle);
      if (existing) activate(existing);
      else create(puzzle, events[puzzle] + " practice");
    },
    select(sessionId: string) {
      const target = state.sessions.find(s => s.id === sessionId);
      if (target) activate(target);
    },
    create(name: string) { create(state.active.puzzle, name); },
    rename(name: string) {
      if (!state.locked && name.trim()) replace({ ...state.active, name: name.trim().slice(0, 60) }, {}, { previousName: state.active.name });
    },
    deleteSession() {
      const remaining = state.sessions.filter(s => s.id !== state.active.id);
      if (remaining.length) activate(remaining[0], remaining);
      else create(state.active.puzzle, "Practice", []);
    },
    begin() {
      if (attempt) return true;
      if (state.locked || !state.current || state.current.puzzle !== state.active.puzzle) return false;
      attempt = { ...state.current, sessionId: state.active.id, id: id() };
      update({ locked: true });
      return true;
    },
    cancel() {
      if (!attempt) return;
      attempt = undefined;
      update({ locked: false });
    },
    finish(timer: Timer, inspectionMs: number | null, timeout = false) {
      if (!attempt || (!timeout && (timer.phase !== "stopped" || !timer.start || !timer.stop))) return;
      const penalty = inspectionPenalty(inspectionMs ?? 0);
      const createdAt = new Date().toISOString();
      const position = Math.max(state.active.solves.at(-1)?.position ?? -1, state.undo?.solve.position ?? -1) + 1;
      const solve: Result = { id: attempt.id, sessionId: attempt.sessionId, puzzle: attempt.puzzle,
        scramble: attempt.text, generator: "cubing@0.66.1", completedAt: createdAt, createdAt, updatedAt: createdAt, position,
        rawMs: timeout ? null : Math.round(timer.stop!.evidence - timer.start!.evidence),
        method: timer.method, detection: timer.detection, valid: true, inspectionMs: inspectionMs === null ? null : Math.floor(inspectionMs),
        inspectionPenalty: penalty, penalty, source: timeout ? "inspection timeout" : "completed" };
      attempt = undefined;
      const active = { ...state.active, updatedAt: createdAt, count: state.active.count + 1, solves: [...state.active.solves, solve] };
      advance({ locked: false, active, sessions: state.sessions.map(s => s.id === active.id ? active : s) }, { insert: solve });
    },
    penalize(solveId: string, penalty: Penalty) {
      if (state.locked) return;
      const solve = state.active.solves.find(s => s.id === solveId);
      if (!solve || solve.rawMs === null || solve.penalty === penalty) return;
      const edit = { ...solve, penalty, updatedAt: new Date().toISOString() };
      replace({ ...state.active, solves: state.active.solves.map(s => s === solve ? edit : s) }, {}, { edit, previousPenalty: solve.penalty });
    },
    remove(solveId: string) {
      if (state.locked) return;
      const solves = state.active.solves.slice();
      const index = solves.findIndex(s => s.id === solveId);
      if (index < 0) return;
      const [solve] = solves.splice(index, 1);
      const token = repository?.cloud ? crypto.randomUUID() : undefined;
      replace({ ...state.active, solves }, { undo: { solve, token } }, { remove: solveId, deletionToken: token });
    },
    restore() {
      if (state.locked || !state.undo) return;
      const solves = state.active.solves.slice();
      solves.push(state.undo.solve);
      solves.sort((a, b) => a.position - b.position);
      replace({ ...state.active, solves }, { undo: null }, { insert: state.undo.solve, deletionToken: state.undo.token });
    },
  };
}

export type Practice = ReturnType<typeof createPractice>;
