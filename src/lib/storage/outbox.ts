import { batchSize, byteLimit, type Batch, type Mutation, type Operation, type Page } from "../../features/solves/protocol";
import type { Change, Header, Library, Workspace } from "../../features/solves/repository";
import { header } from "../../features/solves/repository";
import type { Result } from "../../features/solves/practice";

export function read<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export function range(id: string) {
  return IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]);
}

export async function enqueue(tx: IDBTransaction, mutation: Mutation, deletionToken?: string) {
  const meta = tx.objectStore("sync");
  const key = ["session", "rename", "drop"].includes(mutation.kind) ? "s:" + mutation.data.id : "r:" + mutation.data.id;
  const token = mutation.kind === "remove" && deletionToken ? deletionToken : crypto.randomUUID();
  const base = mutation.kind === "restore" ? deletionToken : await read(meta.get(key)) ?? null;
  meta.put(token, key);
  tx.objectStore("outbox").add({ ...mutation, token, base });
}

export async function copy(tx: IDBTransaction, library: Library) {
  const meta = tx.objectStore("sync");
  const sessions = tx.objectStore("sessions");
  const solves = tx.objectStore("solves");
  const known = new Set(await read(meta.getAllKeys()));
  for (const session of library.sessions) {
    const existing: Header | undefined = await read(sessions.get(session.id));
    if (!existing && known.has("s:" + session.id)) continue;
    if (existing && existing.puzzle !== session.puzzle) throw Error("conflict");
    const group = existing ?? { ...header(session), count: 0 };
    if (!existing) await enqueue(tx, { kind: "session", data: group });
    const last = await read(solves.index("sessionOrder").openCursor(range(group.id), "prev"));
    let position = last?.value.position ?? -1;
    const queue = [];
    for (const result of session.solves) {
      if (known.has("r:" + result.id)) continue;
      const data = { ...result, position: ++position };
      solves.add(data);
      group.count++;
      queue.push(enqueue(tx, { kind: "solve", data }));
    }
    await Promise.all(queue);
    sessions.put(group);
  }
}

export async function record(tx: IDBTransaction, change: Change) {
  const sessions = tx.objectStore("sessions");
  const solves = tx.objectStore("solves");
  const meta = tx.objectStore("sync");
  const { session, insert, edit, remove, removeSession } = change;
  if (removeSession) {
    const confirmed = new Set(change.confirmedSolves);
    const all = await read(solves.index("sessionOrder").getAllKeys(range(removeSession)));
    const keys = all.filter(key => confirmed.has(String(key)));
    await Promise.all(keys.map(id => enqueue(tx, { kind: "remove", data: { id: String(id) } })));
    for (const key of keys) solves.delete(key);
    if (await read(meta.get("s:" + removeSession))) await enqueue(tx, { kind: "drop", data: { id: removeSession } });
    if (all.length === keys.length) sessions.delete(removeSession);
    else {
      const remaining = await read(sessions.get(removeSession));
      sessions.put({ ...remaining, count: all.length - keys.length });
    }
  }
  if (!session) return;
  const current: Header | undefined = await read(sessions.get(session.id));
  const group = { ...(current ?? session), count: current?.count ?? 0 };
  const known = await read(meta.get("s:" + session.id));
  if (!current && known && !insert) {
    meta.put(true, "conflict");
    return;
  }
  if (!known && (insert || change.previousName || change.created)) {
    group.name = session.name;
    await enqueue(tx, { kind: "session", data: group });
    if (await read(meta.get("blank")) === group.id) meta.delete("blank");
  } else if (!known) meta.put(group.id, "blank");
  else if (change.previousName && current?.name !== change.previousName) meta.put(true, "conflict");
  else if (change.previousName) {
    group.name = session.name;
    await enqueue(tx, { kind: "rename", data: group });
  }
  group.updatedAt = session.updatedAt;
  if (insert) {
    if (change.deletionToken && await read(meta.get("r:" + insert.id)) !== change.deletionToken) {
      meta.put(true, "conflict");
      return;
    }
    solves.add(insert);
    group.count++;
    if (change.deletionToken) await enqueue(tx, { kind: "restore", data: { id: insert.id } }, change.deletionToken);
    else await enqueue(tx, { kind: "solve", data: insert });
  } else if (edit) {
    const previous: Result | undefined = await read(solves.get(edit.id));
    if (!previous || previous.penalty !== change.previousPenalty) meta.put(true, "conflict");
    else {
      solves.put({ ...previous, penalty: edit.penalty, updatedAt: edit.updatedAt });
      await enqueue(tx, { kind: "edit", data: edit });
    }
  } else if (remove && await read(solves.get(remove))) {
    solves.delete(remove);
    group.count--;
    await enqueue(tx, { kind: "remove", data: { id: remove } }, change.deletionToken);
  }
  sessions.put(group);
}

export async function pending(tx: IDBTransaction, owner: string) {
  const queue = tx.objectStore("outbox");
  const cursor = await read(tx.objectStore("sync").get("cursor")) ?? 0;
  const rows: Operation[] = await read(queue.getAll(undefined, batchSize));
  const keys = await read(queue.getAllKeys(undefined, batchSize));
  const operations: Operation[] = [];
  let size = 512;
  for (const op of rows) {
    size += new TextEncoder().encode(JSON.stringify(op)).length + 1;
    if (size > byteLimit || op.kind === "drop" && operations.length) break;
    operations.push(op);
    if (op.kind === "drop") break;
  }
  return { batch: { owner, cursor, operations }, keys: keys.slice(0, operations.length) };
}

export async function receive(tx: IDBTransaction, batch: Batch, keys: IDBValidKey[], page: Page) {
  const meta = tx.objectStore("sync");
  const queue = tx.objectStore("outbox");
  if (page.conflict) meta.put(true, "conflict");
  if (keys.length) {
    for (const key of keys) queue.delete(key);
    return true;
  }
  if (await read(queue.count()) || (await read(meta.get("cursor")) ?? 0) !== batch.cursor) return true;
  if (page.cursor === batch.cursor) return false;
  const sessions = tx.objectStore("sessions");
  const solves = tx.objectStore("solves");
  const workspace = tx.objectStore("workspace");
  const checkpoint: { value: Workspace; revision: number } = await read(workspace.get("active")) ?? {
    revision: 0, value: { activeId: "", current: null, previous: null,
      preferences: { method: "camera", inspection: false, diagram: false } },
  };
  const groups = new Map<string, Header>();
  for (const { data, token, deleted } of page.sessions) {
    meta.put(token, "s:" + data.id);
    if (deleted) {
      const keys = await read(solves.index("sessionOrder").getAllKeys(range(data.id)));
      for (const key of keys) solves.delete(key);
      sessions.delete(data.id);
    } else {
      const current = await read(sessions.get(data.id));
      groups.set(data.id, { ...data, count: current?.count ?? 0 });
    }
  }
  await Promise.all(page.solves.map(async ({ data, token, deleted }) => {
    meta.put(token, "r:" + data.id);
    const group = groups.get(data.sessionId);
    const previous: Result | undefined = await read(solves.get(data.id));
    if (deleted) {
      if (previous && group) group.count--;
      solves.delete(data.id);
    } else {
      if (!group) throw Error("parent");
      if (!previous) group.count++;
      solves.put(data);
    }
  }));
  for (const group of groups.values()) sessions.put(group);
  const blank = await read(meta.get("blank"));
  if (blank && groups.size) {
    sessions.delete(blank);
    meta.delete("blank");
  }
  if (!await read(sessions.get(checkpoint.value.activeId))) {
    const first = await read(sessions.openCursor());
    if (first) checkpoint.value = { ...checkpoint.value, activeId: first.value.id, current: null, previous: null };
    else {
      const id = crypto.randomUUID(), now = new Date().toISOString();
      sessions.put({ id, name: "Practice", puzzle: "333", count: 0, createdAt: now, updatedAt: now });
      meta.put(id, "blank");
      checkpoint.value = { ...checkpoint.value, activeId: id, current: null, previous: null };
    }
  }
  workspace.put({ ...checkpoint, revision: checkpoint.revision + 1 }, "active");
  meta.put(page.cursor, "cursor");
  return page.more;
}
