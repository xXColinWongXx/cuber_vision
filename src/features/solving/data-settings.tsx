import { useRef, useState } from "react";
import { backupJson, backupLimit, historyCsv, parseBackup } from "../solves/backup";
import type { Practice, Session } from "../solves/practice";
import type { Library } from "../solves/repository";
import styles from "./solving-workspace.module.css";

type Book = ReturnType<Practice["snapshot"]>;

export function storageMessage(book: Book) {
  if (book.loading) return "Loading practice…";
  switch (book.storage) {
    case "local": return "Saved in this browser";
    case "saving": return "Saving changes…";
    case "temporary": return "Temporary session. Saved data unavailable. Export before leaving.";
    case "failed": return "Changes unsaved. Retry or export in Settings → Data.";
    case "conflict": return "Data changed or unavailable. Export this tab before reloading.";
  }
}

function totals(sessions: Session[]) {
  const count = sessions.reduce((n, s) => n + s.count, 0);
  return sessions.length + (sessions.length === 1 ? " session" : " sessions") + " and " + count + (count === 1 ? " solve" : " solves");
}

export function DataSettings({ practice, book, busy, onRestore }: {
  practice: Practice; book: Book; busy: boolean; onRestore: () => void;
}) {
  const [preview, setPreview] = useState<Library>();
  const [message, setMessage] = useState("");
  const [partial, setPartial] = useState(false);
  const [working, setWorking] = useState(false);
  const file = useRef<HTMLInputElement>(null);
  async function download(csv: boolean, loadedOnly = false) {
    setWorking(true);
    try {
      const library = await practice.library(loadedOnly);
      const blob = new Blob([csv ? historyCsv(library) : backupJson(library)], { type: csv ? "text/csv;charset=utf-8" : "application/json" });
      const link = document.createElement("a");
      link.href = URL.createObjectURL(blob);
      link.download = "cuber-vision-" + new Date().toISOString().slice(0, 10) + (csv ? ".csv" : ".json");
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
      setMessage(loadedOnly ? "Partial backup started. Only sessions loaded in this tab are included." : "Download started.");
    } catch {
      setPartial(book.sessions.some(s => s.count !== s.solves.length));
      setMessage("Could not export all sessions. Keep this tab open and try again.");
    }
    finally { setWorking(false); }
  }
  async function inspect(input: File) {
    setPreview(undefined);
    setMessage("");
    setWorking(true);
    try {
      if (input.size > backupLimit) throw Error();
      setPreview(parseBackup(await input.text()));
    } catch { setMessage("Invalid or unsupported backup. Choose a Cuber Vision v1 JSON file up to 64 MB. Nothing changed."); }
    finally { setWorking(false); }
  }
  async function restore() {
    if (!preview) return;
    setWorking(true);
    if (await practice.importLibrary(preview)) {
      onRestore();
      setPreview(undefined);
      setMessage("Backup restored in this browser.");
    } else setMessage("Restore failed. Existing data was kept.");
    setWorking(false);
  }
  return <section className={styles.data}>
    <h3>Data</h3>
    <p>{storageMessage(book)}</p>
    {book.storage === "failed" && <button onClick={practice.retry}>Retry saving</button>}
    <p>Practice stays in this browser. Clearing site data can erase it. There’s no cloud backup or device sync.</p>
    <p>JSON includes all sessions, solves, current and previous scrambles, timing method, inspection and diagram preferences. Camera setup, calibration, layout, hold durations, sensitivity and audio are excluded.</p>
    <fieldset disabled={busy || book.locked || working}>
      <button onClick={() => download(false)}>Back up practice (JSON)</button>
      <button onClick={() => download(true)}>Export history (CSV)</button>
      {partial && <button onClick={() => download(false, true)}>Back up loaded sessions only</button>}
      <input hidden ref={file} type="file" accept=".json,application/json" aria-label="Practice backup" onChange={event => {
        const input = event.target.files?.[0];
        event.target.value = "";
        if (input) void inspect(input);
      }}/>
      <button disabled={book.storage !== "local"} onClick={() => file.current?.click()}>Restore backup (JSON)</button>
      {preview && <>
        <p>Replace {totals(book.sessions)} with {totals(preview.sessions)}? This cannot be undone. Export a backup first.</p>
        <button disabled={book.storage !== "local"} onClick={restore}>Replace all practice data</button>
        <button onClick={() => setPreview(undefined)}>Cancel import</button>
      </>}
    </fieldset>
    <p role="status">{message}</p>
  </section>;
}
