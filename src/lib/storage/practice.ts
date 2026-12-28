import { validateHeader, validateHistory, validateWorkspace } from "../../features/solves/backup";
import { header, type Header, type PracticeRepository, type Workspace } from "../../features/solves/repository";
import type { Result } from "../../features/solves/practice";

const stores = ["sessions", "solves", "workspace"];
type Checkpoint = { revision: number; value: Workspace };

function connect(owner: string | null) {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(owner ? "cuber_vision.practice.user." + owner : "cuber_vision.practice", 2);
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
      if (event.oldVersion < 2)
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

function read<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function range(id: string) {
  return IDBKeyRange.bound([id, 0], [id, Number.MAX_SAFE_INTEGER]);
}

async function history(store: IDBObjectStore, session: Header) {
  const rows: Result[] = await read(store.index("sessionOrder").getAll(range(session.id)));
  return validateHistory(session, rows);
}

export function browserPractice(owner: string | null = null): PracticeRepository {
  let db: IDBDatabase | undefined;
  let revision = 0;

  async function transaction<T>(mode: IDBTransactionMode, action: (tx: IDBTransaction) => Promise<T>) {
    if (!db) throw Error("unavailable");
    const tx = db.transaction(stores, mode);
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

  async function write(value: Workspace, apply: (sessions: IDBObjectStore, solves: IDBObjectStore) => void | Promise<void>) {
    await transaction("readwrite", async tx => {
      const workspace = tx.objectStore("workspace");
      const before: Checkpoint | undefined = await read(workspace.get("active"));
      if ((before?.revision ?? 0) !== revision) throw Error("conflict");
      await apply(tx.objectStore("sessions"), tx.objectStore("solves"));
      workspace.put({ revision: revision + 1, value }, "active");
    });
    revision++;
  }

  return {
    async open() {
      db = await connect(owner);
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
      return write(change.workspace, async (sessions, solves) => {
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
      return write(workspace, (headers, solves) => {
        headers.clear();
        solves.clear();
        for (const session of sessions) {
          headers.add(header(session));
          for (const solve of session.solves) solves.add(solve);
        }
      });
    },
    close() { db?.close(); },
  };
}
