import { effective, events, type Result, type Session } from "./practice";
import type { Header, Library, Workspace } from "./repository";

const solveLimit = 100000;
export const backupLimit = 64 * 1024 * 1024;

function check(condition: unknown): asserts condition {
  if (!condition) throw Error("Invalid practice data");
}

function fields(value: object, keys: string) {
  const allowed = keys.split(" ");
  check(value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === allowed.length && allowed.every(key => Object.hasOwn(value, key)));
}

function text(value: string, limit: number) {
  return typeof value === "string" && value.length <= limit && value.trim() && !/[\uD800-\uDFFF]/u.test(value) && !value.includes("\0");
}

function notation(value: string) {
  return text(value, 4096) && /^[a-zA-Z0-9'() +,./_\s-]+$/.test(value);
}

function id(value: string) {
  return typeof value === "string" && /^[a-z0-9_-]{1,100}$/i.test(value);
}

function date(value: string) {
  return typeof value === "string" && value.length === 24 && new Date(value).toISOString() === value;
}

function integer(value: number) {
  return Number.isSafeInteger(value) && value >= 0;
}

const sessionFields = "id name puzzle createdAt updatedAt count";

export function validateHeader(s: Header, full = false) {
  fields(s, sessionFields + (full ? " solves" : ""));
  check(id(s.id) && text(s.name, 60) && typeof s.puzzle === "string" && Object.hasOwn(events, s.puzzle) &&
    date(s.createdAt) && date(s.updatedAt) && integer(s.count));
}

export function validateWorkspace(w: Workspace, sessions: Header[]) {
  fields(w, "activeId current previous preferences");
  const active = sessions.find(s => s.id === w.activeId);
  check(active && new Set(sessions.map(s => s.id)).size === sessions.length);
  fields(w.preferences, "method inspection diagram");
  check(["camera", "keyboard"].includes(w.preferences.method) &&
    typeof w.preferences.inspection === "boolean" && typeof w.preferences.diagram === "boolean");
  for (const scramble of [w.current, w.previous]) {
    if (scramble === null) continue;
    fields(scramble, "puzzle text");
    check(scramble.puzzle === active.puzzle && notation(scramble.text));
  }
  return active;
}

export function validateHistory(session: Header, solves: Result[], ids = new Set<string>()) {
  check(Array.isArray(solves) && solves.length === session.count);
  let last = -1;
  for (const s of solves) {
    fields(s, "id sessionId puzzle scramble generator rawMs penalty inspectionMs source inspectionPenalty method detection valid completedAt createdAt updatedAt position");
    check(id(s.id) && !ids.has(s.id) && s.sessionId === session.id && s.puzzle === session.puzzle &&
      notation(s.scramble) && text(s.generator, 100) && s.valid === true && date(s.completedAt) &&
      date(s.createdAt) && date(s.updatedAt) && integer(s.position) && s.position > last &&
      (s.method === "keyboard" ? s.detection === null : s.method === "camera" && ["standard", "precision", null].includes(s.detection)));
    const ms = s.inspectionMs;
    check(ms === null || integer(ms) && ms <= 17000);
    if (s.source === "inspection timeout") {
      check(s.rawMs === null && ms === 17000 && s.penalty === "DNF" && s.inspectionPenalty === "DNF");
    } else {
      check(s.source === "completed" && s.rawMs !== null && integer(s.rawMs) && s.rawMs <= Number.MAX_SAFE_INTEGER - 2000 &&
        ["none", "+2", "DNF"].includes(s.penalty) &&
        (s.inspectionPenalty === "none" && (ms ?? 0) <= 15000 || s.inspectionPenalty === "+2" && ms !== null && ms >= 15000));
    }
    last = s.position;
    ids.add(s.id);
  }
  return solves;
}

export function parseBackup(raw: string): Library {
  check(raw.length <= backupLimit);
  const data = JSON.parse(raw);
  fields(data, "version sessions workspace");
  check(data.version === 1 && Array.isArray(data.sessions) && data.sessions.length <= 10000);
  const ids = new Set<string>();
  for (const session of data.sessions as Session[]) {
    validateHeader(session, true);
    validateHistory(session, session.solves, ids);
    check(ids.size <= solveLimit && (session.solves.at(-1)?.position ?? 0) <= Number.MAX_SAFE_INTEGER - solveLimit);
  }
  validateWorkspace(data.workspace, data.sessions);
  return { ...data.workspace, sessions: data.sessions };
}

export function backupJson({ sessions, ...workspace }: Library) {
  const raw = JSON.stringify({ version: 1, sessions, workspace });
  if (new Blob([raw]).size > backupLimit || sessions.length > 10000 || sessions.reduce((n,s) => n + s.count, 0) > solveLimit)
    throw Error("Backup too large");
  return raw;
}

function cell(value: string | number | null) {
  const raw = String(value ?? "");
  const prefix = /^[\t\n\r]|^\s*[=+@-]/.test(raw) ? "'" : "";
  return '"' + prefix + raw.replaceAll('"', '""') + '"';
}

export function historyCsv({ sessions }: Pick<Library, "sessions">) {
  const rows = ["Session,Puzzle,Scramble,Raw ms,Penalty,Effective ms,Method,Completed UTC,Inspection ms,Inspection penalty,Source,Solve ID"];
  for (const session of sessions) for (const s of session.solves) {
    rows.push([session.name, events[s.puzzle], s.scramble, s.rawMs, s.penalty, effective(s) ?? "DNF",
      s.method, s.completedAt, s.inspectionMs, s.inspectionPenalty, s.source, s.id].map(cell).join(","));
  }
  return rows.join("\r\n") + "\r\n";
}
