import { and, eq, gt, inArray, sql } from "drizzle-orm";
import type { PgDatabase, PgQueryResultHKT } from "drizzle-orm/pg-core";
import { validateHeader, validateHistory } from "../../features/solves/backup";
import { batchSize, byteLimit, type Batch, type Page } from "../../features/solves/protocol";
import { readJson, type createAccounts } from "../auth/service";
import { clocks, receipts, sessions, solves } from "./schema";

type Database = PgDatabase<PgQueryResultHKT>;
type Service = ReturnType<typeof createAccounts> & { db: Database };
const uuid = (s: string) => typeof s === "string" && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/.test(s);

function valid({ cursor, operations }: Batch) {
  if (!Number.isSafeInteger(cursor) || cursor < 0 || !Array.isArray(operations) || operations.length > batchSize ||
      new Set(operations.map(o => o.token)).size !== operations.length) return false;
  for (const op of operations) {
    const { kind, token, base, data } = op;
    if (Object.keys(op).length !== 4 || !uuid(token) || (base !== null && !uuid(base)) ||
        typeof data.id !== "string" || !/^[a-z0-9_-]{1,100}$/i.test(data.id)) return false;
    if (kind === "session" || kind === "rename") validateHeader(data);
    else if (kind === "solve" || kind === "edit") {
      if (typeof data.sessionId !== "string" || !/^[a-z0-9_-]{1,100}$/i.test(data.sessionId) || typeof data.puzzle !== "string") return false;
      validateHistory({ id: data.sessionId, puzzle: data.puzzle, count: 1, name: "", createdAt: "", updatedAt: "" }, [data]);
    } else if (!["remove", "drop", "restore"].includes(kind) || Object.keys(data).length !== 1) return false;
  }
  return true;
}

class Rejected extends Error {
  constructor(readonly status: number) { super(); }
}

async function upload(db: Database, { owner, operations }: Batch, revision: number) {
  const seen = new Map((await db.select().from(receipts).where(and(eq(receipts.owner, owner),
    inArray(receipts.token, operations.map(o => o.token))))).map(row => [row.token, row.conflict]));
  const fresh = operations.filter(op => !seen.has(op.token));
  const ids = fresh.map(op => op.data.id);
  const rows = new Map((await db.select().from(solves).where(and(eq(solves.owner, owner), inArray(solves.id, ids)))).map(row => [row.id, row]));
  const parents = [...ids, ...fresh.flatMap(op => "sessionId" in op.data ? [op.data.sessionId] : []),
    ...Array.from(rows.values(), row => row.parent)];
  const groups = new Map((await db.select().from(sessions).where(and(eq(sessions.owner, owner), inArray(sessions.id, parents)))).map(row => [row.id, row]));
  const start = revision;
  const accepted = [];
  for (const { token, base, kind, data } of fresh) {
    const { id } = data;
    const group = groups.get(id);
    const row = rows.get(id);
    let conflict = false;
    revision++;
    if (kind === "session" || kind === "rename" || kind === "drop") {
      if (kind === "session" && !group) {
        const { name, puzzle, createdAt, updatedAt } = data;
        groups.set(id, { owner, id, revision, token, deleted: false, data: { id, name, puzzle, createdAt, updatedAt } });
      } else if (!group) throw new Rejected(409);
      else {
        group.revision = revision;
        if (kind === "drop") {
          const [child] = await db.select({ id: solves.id }).from(solves).where(and(eq(solves.owner, owner),
            eq(solves.parent, id), eq(solves.deleted, false))).limit(1);
          if (child || [...rows.values()].some(r => r.parent === id && !r.deleted)) conflict = true;
          else { group.deleted = true; group.token = token; }
        } else if (kind === "rename" && !group.deleted && base === group.token) {
          group.data.name = data.name;
          group.data.updatedAt = data.updatedAt;
          group.token = token;
        } else conflict = !("name" in data) || group.deleted || data.name !== group.data.name || data.puzzle !== group.data.puzzle;
      }
    } else if (kind === "solve" && !row) {
      const parent = groups.get(data.sessionId);
      if (!parent || data.puzzle !== parent.data.puzzle) throw new Rejected(409);
      if (parent.deleted) {
        parent.deleted = false;
        parent.revision = revision++;
        parent.token = token;
        conflict = true;
      }
      rows.set(id, { owner, id, token, revision, deleted: false, parent: data.sessionId, data: { ...data, position: revision } });
    } else if (!row) throw new Rejected(409);
    else {
      if (kind === "edit" && (row.parent !== data.sessionId || row.data.puzzle !== data.puzzle)) throw new Rejected(409);
      row.revision = revision;
      if (kind === "remove" && !row.deleted) {
        row.deleted = true;
        row.token = token;
      } else if (kind === "restore" && row.deleted && base === row.token && !groups.get(row.parent)?.deleted) {
        row.deleted = false;
        row.token = token;
      } else if (kind === "edit" && base === row.token && !row.deleted && row.data.rawMs !== null) {
        row.data.penalty = data.penalty;
        row.data.updatedAt = data.updatedAt;
        row.token = token;
      } else conflict = kind !== "solve" || row.deleted || row.parent !== data.sessionId ||
        row.data.rawMs !== data.rawMs || row.data.penalty !== data.penalty || row.data.scramble !== data.scramble;
    }
    accepted.push({ owner, token, conflict });
  }
  const changed = { token: sql`excluded.token`, data: sql`excluded.data`, revision: sql`excluded.revision`, deleted: sql`excluded.deleted` };
  const headers = [...groups.values()].filter(r => r.revision > start);
  const results = [...rows.values()].filter(r => r.revision > start);
  if (headers.length) await db.insert(sessions).values(headers).onConflictDoUpdate({ target: [sessions.owner, sessions.id], set: changed });
  if (results.length) await db.insert(solves).values(results).onConflictDoUpdate({ target: [solves.owner, solves.id], set: changed });
  if (accepted.length) await db.insert(receipts).values(accepted);
  return { revision, conflict: accepted.some(r => r.conflict) || [...seen.values()].some(Boolean) };
}

async function exchange(db: Database, batch: Batch): Promise<Page> {
  const { owner, cursor, operations } = batch;
  return db.transaction(async tx => {
    const minute = Math.floor(Date.now() / 60000);
    const [clock] = await tx.insert(clocks).values({ owner, revision: 0, minute, requests: 1 })
      .onConflictDoUpdate({ target: clocks.owner, set: { minute,
        requests: sql`case when ${clocks.minute} = ${minute} then ${clocks.requests} + 1 else 1 end` } }).returning();
    if (clock.requests > 180) throw new Rejected(429);
    if (cursor > clock.revision) throw new Rejected(409);
    const empty = { acknowledged: operations.map(op => op.token), cursor, sessions: [], solves: [], conflict: false, more: false };
    if (operations.length) {
      const { revision, conflict } = await upload(tx, batch, clock.revision);
      await tx.update(clocks).set({ revision }).where(eq(clocks.owner, owner));
      return { ...empty, more: true, conflict };
    }
    if (cursor === clock.revision) return empty;
    const headers = await tx.select().from(sessions).where(and(eq(sessions.owner, owner), gt(sessions.revision, cursor)))
      .orderBy(sessions.revision).limit(batchSize);
    const results = await tx.select().from(solves).where(and(eq(solves.owner, owner), gt(solves.revision, cursor)))
      .orderBy(solves.revision).limit(batchSize);
    const end = [...headers, ...results].sort((a,b) => a.revision - b.revision).slice(0, batchSize).at(-1)?.revision ?? clock.revision;
    const page = results.filter(r => r.revision <= end);
    const groups = new Map(headers.filter(r => r.revision <= end).map(r => [r.id, r]));
    const missing = [...new Set(page.map(r => r.parent).filter(id => !groups.has(id)))];
    if (missing.length) {
      for (const row of await tx.select().from(sessions).where(and(eq(sessions.owner, owner), inArray(sessions.id, missing))))
        groups.set(row.id, row);
    }
    const fields = <T,>({ data, revision, token, deleted }: { data: T; revision: number; token: string; deleted: boolean }) =>
      ({ data, revision, token, deleted });
    return { acknowledged: [], cursor: end, more: end < clock.revision, conflict: false, sessions: [...groups.values()].map(fields), solves: page.map(fields) };
  });
}

export async function handleSync(request: Request, service: Service | null) {
  const reply = (status: number, data: object = {}) => Response.json(data, { status, headers: { "Cache-Control": "private, no-store" } });
  if (!service) return reply(503);
  if (request.method !== "POST" || request.headers.get("origin") !== service.origin || new URL(request.url).origin !== service.origin)
    return reply(403);
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json" ||
      Number(request.headers.get("content-length")) > byteLimit) return reply(400);
  try {
    const session = await service.auth.api.getSession({ headers: request.headers, query: { disableCookieCache: true } });
    if (!session) return reply(401);
    const batch = await readJson(request, byteLimit).catch(() => null);
    try {
      if (!batch || Object.keys(batch).length !== 3 || !valid(batch)) return reply(400);
    } catch { return reply(400); }
    if (batch.owner !== session.user.id) return reply(403);
    return reply(200, await exchange(service.db, { ...batch, owner: session.user.id }));
  } catch (error) { return reply(error instanceof Rejected ? error.status : 503); }
}
