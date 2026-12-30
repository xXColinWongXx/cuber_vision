import { copy, enqueue, pending, range, read, receive, record } from "./outbox";
import { validateHeader, validateHistory, validateWorkspace } from "../../features/solves/backup";
import { header, type Header, type PracticeRepository, type Workspace } from "../../features/solves/repository";
import type { Result } from "../../features/solves/practice";

const stores = ["sessions", "solves", "workspace"];
type Checkpoint = { revision: number; value: Workspace };

function connect(owner: string | null) {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(owner ? "cuber_vision.practice.user." + owner : "cuber_vision.practice", owner ? 3 : 2);
    let blocked = false;
    request.onblocked = () => { blocked = true; reject(Error("blocked")); };
    request.onerror = () => reject(request.error);
    request.onupgradeneeded = event => {
      if (blocked) return request.transaction!.abort();
      const db = request.result;
      if (event.oldVersion < 1) {
        db.createObjectStore("sessions", { keyPath: "id" });
        db.createObjectStore("solves", { keyPath: "id" });
        db.createObjectStore("workspace");
      }
      if (owner && event.oldVersion < 3) {
        db.createObjectStore("sync");
        db.createObjectStore("outbox", { autoIncrement: true });
        const solves = request.transaction!.objectStore("solves");
        if (event.oldVersion >= 2) solves.deleteIndex("sessionOrder");
        solves.createIndex("sessionOrder", ["sessionId", "position"]);
      } else if (event.oldVersion < 2)
        request.transaction!.objectStore("solves").createIndex("sessionOrder", ["sessionId", "position"], { unique: true });
    };
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      if (blocked) db.close();
      else resolve(db);
    };
  });
}

async function history(store: IDBObjectStore, session: Header) {
  const rows: Result[] = await read(store.index("sessionOrder").getAll(range(session.id)));
  if (!store.index("sessionOrder").unique) {
    for (let i = 1; i < rows.length; i++) rows[i].position = Math.max(rows[i].position, rows[i-1].position + 1);
  }
  return validateHistory(session, rows);
}

export function browserPractice(owner: string | null = null): PracticeRepository {
  let db: IDBDatabase | undefined;
  let revision = 0;

  async function transaction<T>(mode: IDBTransactionMode, action: (tx: IDBTransaction) => Promise<T>) {
    if (!db) throw Error("unavailable");
    const tx = db.transaction(owner ? [...stores, "sync", "outbox"] : stores, mode);
    const completed = new Promise<void>((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error ?? Error("aborted"));
    });
    try {
      const [value] = await Promise.all([action(tx), completed]);
      return value;
    } catch (error) {
      try { tx.abort(); } catch {}
      throw error;
    }
  }

  async function write(value: Workspace, apply: (sessions: IDBObjectStore, solves: IDBObjectStore, tx: IDBTransaction) => void | Promise<void>) {
    const next = await transaction("readwrite", async tx => {
      const workspace = tx.objectStore("workspace");
      const before: Checkpoint | undefined = await read(workspace.get("active"));
      if (!owner && (before?.revision ?? 0) !== revision) throw Error("conflict");
      await apply(tx.objectStore("sessions"), tx.objectStore("solves"), tx);
      if (owner && before && !await read(tx.objectStore("sessions").get(value.activeId))) value = before.value;
      const next = (before?.revision ?? 0) + 1;
      workspace.put({ revision: next, value }, "active");
      return next;
    });
    revision = next;
  }

  return {
    cloud: owner ? {
      next: () => transaction("readonly", tx => pending(tx, owner)),
      apply: (batch, keys, page) => transaction("readwrite", tx => receive(tx, batch, keys, page)),
      state: clear => transaction("readwrite", async tx => {
        const meta = tx.objectStore("sync");
        if (clear) meta.delete("conflict");
        return { conflict: !!await read(meta.get("conflict")), pending: !!await read(tx.objectStore("outbox").count()) };
      }),
    } : undefined,
    async open() {
      if (!db) {
        db = await connect(owner);
        if (owner) await transaction("readwrite", async tx => {
          const meta = tx.objectStore("sync");
          if (await read(meta.get("initialized"))) return;
          const headers: Header[] = await read(tx.objectStore("sessions").getAll());
          for (const data of headers) {
            validateHeader(data);
            await enqueue(tx, { kind: "session", data });
            const rows = await history(tx.objectStore("solves"), data);
            await Promise.all(rows.map(data => enqueue(tx, { kind: "solve", data })));
          }
          meta.put(true, "initialized");
        });
      }
      return transaction("readonly", async tx => {
        const solves = tx.objectStore("solves");
        const [record, headers, count, keys]: [Checkpoint | undefined, Header[], number, number] = await Promise.all([
          read(tx.objectStore("workspace").get("active")), read(tx.objectStore("sessions").getAll()),
          read(solves.count()), read(tx.objectStore("workspace").count()),
        ]);
        if (!keys && !headers.length && !count) return null;
        if (!record || keys !== 1 || !Number.isSafeInteger(record.revision) || record.revision < 1) throw Error("invalid");
        headers.forEach(s => validateHeader(s));
        if (headers.reduce((sum, s) => sum + s.count, 0) !== count) throw Error("invalid");
        const active = validateWorkspace(record.value, headers);
        const rows = await history(solves, active);
        revision = record.revision;
        headers.sort((a, b) => a.createdAt.localeCompare(b.createdAt));
        return { ...record.value, sessions: headers.map(s => ({ ...s, solves: s === active ? rows : [] })) };
      });
    },
    history(session) {
      return transaction("readonly", async tx => {
        const checkpoint: Checkpoint | undefined = await read(tx.objectStore("workspace").get("active"));
        if (checkpoint?.revision !== revision) throw Error("conflict");
        return history(tx.objectStore("solves"), session);
      });
    },
    commit(change) {
      return write(change.workspace, async (sessions, solves, tx) => {
        if (owner) return record(tx, change);
        if (change.removeSession) {
          const keys = await read(solves.index("sessionOrder").getAllKeys(range(change.removeSession)));
          for (const key of keys) solves.delete(key);
          sessions.delete(change.removeSession);
        }
        if (change.session) sessions.put(change.session);
        if (change.insert) solves.add(change.insert);
        if (change.edit) solves.put(change.edit);
        if (change.remove) solves.delete(change.remove);
      });
    },
    replace({ sessions, ...workspace }) {
      return write(workspace, (headers, solves, tx) => {
        if (owner) return copy(tx, { sessions, ...workspace });
        headers.clear();
        solves.clear();
        for (const session of sessions) {
          headers.add(header(session));
          for (const solve of session.solves) solves.add(solve);
        }
      });
    },
    close() { db?.close(); db = undefined; },
  };
}
