import type { Solve, Timer } from "../timer/engine";

export const events = {
  "222": "2×2", "333": "3×3", "444": "4×4", "555": "5×5", "666": "6×6", "777": "7×7",
  pyram: "Pyraminx", minx: "Megaminx", skewb: "Skewb", sq1: "Square-1", clock: "Clock",
};
export type Puzzle = keyof typeof events;
export type Penalty = "none" | "+2" | "DNF";
type Scramble = { puzzle: Puzzle; text: string };
export type Generator = (puzzle: Puzzle) => Promise<string>;
function browserGenerator(): Generator {
  let worker: Worker | undefined;
  let idle: ReturnType<typeof setTimeout> | undefined;
  return puzzle => new Promise((resolve, reject) => {
    clearTimeout(idle);
    const active = worker ??= new Worker("/scramble.worker.js", { type: "module" });
    function fail() {
      clearTimeout(timeout);
      active.terminate();
      if (worker === active) worker = undefined;
      reject(new Error("Scramble generation failed"));
    }
    const timeout = setTimeout(fail, 30000);
    active.onerror = fail;
    active.onmessageerror = fail;
    active.onmessage = ({ data }) => {
      if (typeof data !== "string" || !data.trim()) return fail();
      clearTimeout(timeout);
      idle = setTimeout(() => {
        active.terminate();
        worker = undefined;
      }, 120000);
      resolve(data);
    };
    active.postMessage(puzzle);
  });
}

export type Result = Omit<Solve, "start" | "stop" | "elapsedMs"> & {
  sessionId: string; puzzle: Puzzle; scramble: string; generator: string;
  rawMs: number | null; penalty: Penalty; inspectionMs: number | null;
  source: "completed" | "inspection timeout"; inspectionPenalty: Penalty;
};
export type Session = { id: string; name: string; puzzle: Puzzle; solves: Result[] };
type Attempt = Scramble & { id: string; sessionId: string };
type State = {
  sessions: Session[]; active: Session; current: Scramble | null; previous: Scramble | null;
  error: boolean; locked: boolean; undo: { solve: Result; index: number } | null;
};

export function inspectionPenalty(ms: number): Penalty {
  return ms >= 17000 ? "DNF" : ms >= 15000 ? "+2" : "none";
}

export function effective(solve: Pick<Result, "rawMs" | "penalty">) {
  return solve.rawMs === null || solve.penalty === "DNF" ? null : solve.rawMs + (solve.penalty === "+2" ? 2000 : 0);
}

export function createPractice(generator: Generator = browserGenerator()) {
  const initial: Session = { id: "initial", name: "Practice", puzzle: "333", solves: [] };
  let state: State = { sessions: [initial], active: initial, current: null, previous: null, locked: false, error: false, undo: null };
  const listeners = new Set<() => void>();
  let attempt: Attempt | undefined;
  let spare: Scramble | null = null;
  let revision = 0, busy = false, sequence = 0;
  const id = () => crypto.randomUUID?.() ?? String(++sequence);
  function update(change: Partial<State>) {
    state = { ...state, ...change };
    listeners.forEach(listener => listener());
  }
  function replace(active: Session, change: Partial<State> = {}) {
    update({ active, sessions: state.sessions.map(s => s.id === active.id ? active : s), ...change });
  }
  async function fill() {
    if (busy || spare || state.error) return;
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
  function advance(change: Partial<State> = {}) {
    const current = spare;
    spare = null;
    if (!state.current) revision++;
    update({ current, previous: state.current ?? state.previous, error: false, ...change });
    void fill();
  }
  function activate(active: Session, sessions = state.sessions) {
    if (state.locked) return;
    revision++;
    spare = null;
    update({ active, sessions, previous: null, current: null, undo: null, error: false });
    void fill();
  }
  function create(puzzle: Puzzle, name: string, sessions = state.sessions) {
    if (state.locked || !name.trim()) return;
    const active = { id: id(), puzzle, name: name.trim().slice(0, 60), solves: [] };
    activate(active, [...sessions, active]);
  }
  return {
    snapshot: () => state,
    attemptId: () => attempt?.id,
    subscribe(listener: () => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    prepare: fill,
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
      if (!state.locked && name.trim()) replace({ ...state.active, name: name.trim().slice(0, 60) });
    },
    deleteSession() {
      const remaining = state.sessions.filter(s => s.id !== state.active.id);
      if (remaining.length) activate(remaining[0], remaining);
      else create(state.active.puzzle, "Practice", []);
    },
    begin() {
      if (attempt) return true;
      if (!state.current || state.current.puzzle !== state.active.puzzle) return false;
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
      const solve: Result = { id: attempt.id, sessionId: attempt.sessionId, puzzle: attempt.puzzle,
        scramble: attempt.text, generator: "cubing@0.66.1", completedAt: new Date().toISOString(),
        rawMs: timeout ? null : Math.round(timer.stop!.evidence - timer.start!.evidence),
        method: timer.method, detection: timer.detection, valid: true, inspectionMs: inspectionMs === null ? null : Math.round(inspectionMs),
        inspectionPenalty: penalty, penalty, source: timeout ? "inspection timeout" : "completed" };
      attempt = undefined;
      const active = { ...state.active, solves: [...state.active.solves, solve] };
      advance({ locked: false, active, sessions: state.sessions.map(s => s.id === active.id ? active : s) });
    },
    penalize(solveId: string, penalty: Penalty) {
      if (state.locked) return;
      replace({ ...state.active, solves: state.active.solves.map(s => s.id === solveId && s.rawMs !== null ? { ...s, penalty } : s) });
    },
    remove(solveId: string) {
      if (state.locked) return;
      const solves = state.active.solves.slice();
      const index = solves.findIndex(s => s.id === solveId);
      if (index < 0) return;
      const [solve] = solves.splice(index, 1);
      replace({ ...state.active, solves }, { undo: { solve, index } });
    },
    restore() {
      if (state.locked || !state.undo) return;
      const solves = state.active.solves.slice();
      solves.splice(state.undo.index, 0, state.undo.solve);
      replace({ ...state.active, solves }, { undo: null });
    },
  };
}

export type Practice = ReturnType<typeof createPractice>;
