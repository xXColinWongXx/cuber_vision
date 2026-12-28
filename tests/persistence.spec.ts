import { expect, test, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { backupJson, historyCsv, parseBackup } from "../src/features/solves/backup";
import { createPractice } from "../src/features/solves/practice";
import { initialTimer } from "../src/features/timer/engine";
import { header, type Change, type Library } from "../src/features/solves/repository";
import { openSettings } from "./support/settings";

function fixture(count: number): Library {
  const date = "2026-01-02T03:04:05.000Z";
  return {
    activeId: "practice",
    preferences: { method: "keyboard", inspection: false, diagram: false },
    current: { puzzle: "333", text: "F D" }, previous: { puzzle: "333", text: "R U" },
    sessions: [{ id: "practice", name: ' =SUM(1,2)"', puzzle: "333", createdAt: date, updatedAt: date, count,
      solves: Array.from({ length: count }, (_, position) => ({
        id: "solve-" + position, sessionId: "practice", puzzle: "333", position, scramble: "R U", generator: "cubing@0.66.1",
        rawMs: 10000 + position, penalty: position ? "none" : "+2", valid: true, method: "keyboard", detection: null,
        createdAt: date, completedAt: date, updatedAt: date, inspectionMs: 15001, inspectionPenalty: "+2", source: "completed",
      })) }],
  };
}

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const saved = (page: Page) => expect(page.locator("small").filter({ hasText: "Saved in this browser" })).toBeVisible();
const shot = (page: Page, name: string) => page.screenshot({ path: ".local/validation/persistence/" + name + ".png" });
const data = (page: Page) => page.getByRole("heading", { name: "Data", exact: true }).locator("..");
async function load(page: Page) {
  await page.route("**/scramble.worker.js", route => route.fulfill({ contentType: "text/javascript",
    body: 'let n = 0; onmessage = () => postMessage(++n === 1 ? "L B" : "R U")' }));
  await page.goto("/");
  await expect(button(page, "Copy")).toBeEnabled();
}
async function upload(page: Page, raw: string) {
  await page.getByLabel("Practice backup").setInputFiles({ name: "practice.json", mimeType: "application/json", buffer: Buffer.from(raw) });
}
async function download(page: Page, type: string) {
  const pending = page.waitForEvent("download");
  await button(page, type === "CSV" ? "Export history (CSV)" : "Back up practice (JSON)").click();
  return readFile(await (await pending).path(), "utf8");
}

test("backup rejects malformed records, broken relations, duplicates and unsupported versions", () => {
  const source = fixture(2);
  const raw = backupJson(source);
  expect(parseBackup(raw)).toEqual(source);
  for (const patch of [{ scramble: "<script>" }, { rawMs: -1 }, { rawMs: 0.5 }, { rawMs: null }, { id: "solve-1" },
    { position: 1 }, { sessionId: "missing" }, { penalty: "invalid" }, { puzzle: "clock" },
    { completedAt: "yesterday" }, { inspectionMs: 19000 }, { landmarks: [] }, { method: "other" }]) {
    const copy = JSON.parse(raw);
    Object.assign(copy.sessions[0].solves[0], patch);
    expect(() => parseBackup(JSON.stringify(copy))).toThrow();
  }
  expect(() => parseBackup(raw.replace('"version":1', '"version":2'))).toThrow();
  expect(() => parseBackup(raw.replace('"activeId":"practice"', '"activeId":"unknown"'))).toThrow();
  expect(() => parseBackup("{")).toThrow();
  expect(historyCsv(source)).toContain('"\' =SUM(1,2)"""');
});

test("backup preview, atomic replacement, statistics, penalty edits, undo, deletion and downloads", async ({ page }) => {
  await load(page);
  await saved(page);
  await shot(page, "empty");
  await openSettings(page);
  const panel = data(page);
  await panel.screenshot({ path: ".local/validation/persistence/data.png" });
  await upload(page, "{}");
  await expect(panel).toContainText("Invalid or unsupported");
  await expect(page.getByText("0 solves", { exact: true })).toBeVisible();
  const raw = backupJson(fixture(5));
  await upload(page, raw);
  await expect(panel).toContainText("1 session and 5 solves");
  await panel.screenshot({ path: ".local/validation/persistence/preview.png" });
  await button(page, "Cancel import").click();
  await expect(page.getByText("0 solves", { exact: true })).toBeVisible();
  await upload(page, raw);
  await button(page, "Replace all practice data").click();
  await expect(panel).toContainText("Backup restored");
  await panel.screenshot({ path: ".local/validation/persistence/restored.png" });
  expect(parseBackup(await download(page, "JSON"))).toEqual(fixture(5));
  expect(await download(page, "CSV")).toBe(historyCsv(fixture(5)));
  await page.reload();
  await expect(page.getByText("5 solves", { exact: true })).toBeVisible();
  await expect(page.getByText("Ao5", { exact: true }).first().locator("..")).toContainText("10.00");
  await page.getByText("History & averages").click();
  await page.getByText(/^#5 ·/).click();
  await button(page, "DNF").click();
  await button(page, "Delete solve").click();
  await button(page, "Undo deletion").click();
  await saved(page);
  await page.reload();
  await expect(page.getByText(/^Latest ·/)).toContainText("DNF");
  await page.getByText("History & averages").click();
  await page.getByText(/^#5 ·/).click();
  await button(page, "No penalty").click();
  await button(page, "Delete solve").click();
  await saved(page);
  await page.reload();
  await expect(page.getByText("4 solves", { exact: true })).toBeVisible();
  await openSettings(page);
  const result = parseBackup(await download(page, "JSON"));
  expect(result.sessions[0].solves).toEqual(fixture(4).sessions[0].solves);
});

test("lazy histories, active selection, rename and transactional session removal survive reopening", async ({ page }) => {
  await load(page);
  await saved(page);
  await openSettings(page);
  await upload(page, backupJson(fixture(3)));
  await button(page, "Replace all practice data").click();
  await expect(data(page)).toContainText("Backup restored");
  await page.getByLabel("Puzzle", { exact: true }).selectOption("222");
  await button(page, "Manage").click();
  await page.getByLabel("Session name").fill("Warmup");
  await button(page, "Rename").click();
  await saved(page);
  await page.reload();
  const options = page.getByLabel("Practice session");
  await expect(options.locator("option:checked")).toContainText("Warmup");
  await options.selectOption("practice");
  await expect(page.getByText("3 solves", { exact: true })).toBeVisible();
  await button(page, "Manage").click();
  page.once("dialog", dialog => dialog.accept());
  await button(page, "Delete session").click();
  await saved(page);
  await page.reload();
  await expect(options.locator("option:checked")).toContainText("Warmup");
  await expect(options.locator("option")).toHaveCount(1);
  await saved(page);
});

test("aborted solve write is recoverable, running reload stays idle with one completed attempt", async ({ page }) => {
  await load(page);
  await button(page, "Keyboard timing").click();
  await saved(page);
  await page.evaluate(() => {
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function(...args) {
      const request = add.apply(this, args);
      if (this.name === "solves") {
        IDBObjectStore.prototype.add = add;
        this.transaction.abort();
      }
      return request;
    };
  });
  await page.keyboard.down("Space");
  await expect(page.getByLabel("Timer status")).toContainText("armed");
  await page.keyboard.up("Space");
  await page.keyboard.press("Space");
  await expect(page.getByText("1 solve", { exact: true })).toBeVisible();
  await expect(page.locator("small").filter({ hasText: "Changes unsaved" })).toBeVisible();
  await openSettings(page);
  await data(page).screenshot({ path: ".local/validation/persistence/failed.png" });
  const backup = parseBackup(await download(page, "JSON"));
  await button(page, "Retry saving").click();
  await saved(page);
  await button(page, "Close settings").click();
  await expect(button(page, "Settings")).toBeFocused();
  await page.getByRole("main").focus();
  await page.keyboard.down("Space");
  await expect(page.getByLabel("Timer status")).toContainText("armed");
  await page.keyboard.up("Space");
  await expect(page.getByLabel("Timer status")).toContainText("running");
  await page.reload();
  await expect(page.getByLabel("Timer status")).toContainText("idle");
  await expect(page.getByText("1 solve", { exact: true })).toBeVisible();
  await openSettings(page);
  expect(parseBackup(await download(page, "JSON"))).toEqual(backup);
});

test("blocked storage still permits keyboard practice and recovery exports", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, "indexedDB", { get() { throw Error(); } }));
  await load(page);
  await expect(page.locator("small").filter({ hasText: "Temporary session" })).toBeVisible();
  await button(page, "Keyboard timing").click();
  await page.keyboard.down("Space");
  await expect(page.getByLabel("Timer status")).toContainText("armed");
  await page.keyboard.up("Space");
  await page.keyboard.press("Space");
  await openSettings(page);
  expect(parseBackup(await download(page, "JSON")).sessions[0].count).toBe(1);
});

test("a stale tab cannot overwrite a newer checkpoint", async ({ page, context }) => {
  await load(page);
  await saved(page);
  const other = await context.newPage();
  await load(other);
  await saved(other);
  await button(page, "Keyboard timing").click();
  await saved(page);
  await button(other, "New scramble").click();
  await expect(other.locator("small").filter({ hasText: "Export this tab" })).toBeVisible();
  await other.reload();
  await expect(button(other, "Keyboard timing")).toHaveAttribute("aria-pressed", "true");
  await expect(other.locator("[data-scramble]")).toHaveText("L B");
});

for (const scenario of ["upgrade", "invalid", "newer", "duplicate position"]) {
  test("database compatibility · " + scenario, async ({ page }) => {
    await page.route("**/seed", route => route.fulfill({ contentType: "text/html", body: "<title>Seed</title>" }));
    await page.goto("/seed");
    const { sessions, ...value } = fixture(2);
    const [session] = sessions;
    if (scenario === "invalid") session.solves[0].rawMs = -1;
    if (scenario === "duplicate position") session.solves[1].position = 0;
    await page.evaluate(({ value, session, rows, version }) => new Promise<void>((resolve, reject) => {
      const open = indexedDB.open("cuber_vision.practice", version);
      open.onupgradeneeded = () => {
        const db = open.result;
        db.createObjectStore("workspace").add({ revision: 1, value }, "active");
        db.createObjectStore("sessions", { keyPath: "id" }).add(session);
        const store = db.createObjectStore("solves", { keyPath: "id" });
        for (const row of rows) store.add(row);
      };
      open.onerror = () => reject(open.error);
      open.onsuccess = () => { open.result.close(); resolve(); };
    }), { value, session: header(session), rows: session.solves, version: scenario === "newer" ? 3 : 1 });
    await load(page);
    if (scenario === "upgrade") {
      await saved(page);
      await expect(page.getByText("2 solves", { exact: true })).toBeVisible();
      await openSettings(page);
      expect(parseBackup(await download(page, "JSON"))).toEqual(fixture(2));
    } else await expect(page.locator("small").filter({ hasText: "Temporary session" })).toBeVisible();
    const version = await page.evaluate(async () => (await indexedDB.databases()).find(db => db.name === "cuber_vision.practice")?.version);
    expect(version).toBe(scenario === "newer" ? 3 : scenario === "duplicate position" ? 1 : 2);
  });
}

test("loading and quota failure during replacement preserve previous history", async ({ page }) => {
  await page.addInitScript(() => {
    const original = IDBFactory.prototype.open;
    IDBFactory.prototype.open = function(...args) {
      const request = original.apply(this, args);
      request.addEventListener("success", event => {
        event.stopImmediatePropagation();
        setTimeout(() => request.onsuccess?.call(request, event), 1200);
      }, { once: true });
      return request;
    };
  });
  await page.goto("/");
  await expect(page.getByRole("status").filter({ hasText: "Loading practice" })).toBeVisible();
  await expect(page.getByText("0 solves", { exact: true })).toHaveCount(0);
  await shot(page, "loading");
  await saved(page);
  await expect(button(page, "Copy")).toBeEnabled();
  await openSettings(page);
  await page.evaluate(() => {
    const add = IDBObjectStore.prototype.add;
    IDBObjectStore.prototype.add = function(...args) {
      if (this.name === "solves") throw new DOMException("Quota", "QuotaExceededError");
      return add.apply(this, args);
    };
  });
  await upload(page, backupJson(fixture(5)));
  await button(page, "Replace all practice data").click();
  await expect(data(page)).toContainText("Restore failed");
  await page.reload();
  await saved(page);
  await expect(page.getByText("0 solves", { exact: true })).toBeVisible();
});

for (const size of [100, 1000, 10000]) {
  test("practice performance · " + size, async ({ page }) => {
    await load(page);
    await saved(page);
    await openSettings(page);
    await upload(page, backupJson(fixture(size)));
    await expect(button(page, "Replace all practice data")).toBeEnabled();
    const importMs = await page.evaluate(() => new Promise<number>(resolve => {
      const target = Array.from(document.querySelectorAll("button")).find(el => el.textContent === "Replace all practice data")!;
      const observer = new MutationObserver(() => {
        if (document.body.textContent?.includes("Backup restored in this browser.")) {
          observer.disconnect();
          resolve(performance.now() - start);
        }
      });
      observer.observe(document.body, { subtree: true, childList: true, characterData: true });
      const start = performance.now();
      target.click();
    }));
    await page.addInitScript(size => {
      const open = IDBFactory.prototype.open;
      IDBFactory.prototype.open = function(...args) {
        const start = performance.now();
        const observer = new MutationObserver(() => {
          if (document.body.textContent?.includes(size + " solves")) {
            observer.disconnect();
            Reflect.set(window, "restoreMs", performance.now() - start);
          }
        });
        observer.observe(document.body, { subtree: true, childList: true, characterData: true });
        return open.apply(this, args);
      };
    }, size);
    await page.reload();
    await expect(page.getByText(size + " solves", { exact: true })).toBeVisible();
    const restoreMs = await page.evaluate(() => Reflect.get(window, "restoreMs"));
    expect(restoreMs).toBeGreaterThan(0);
    await page.getByText("History & averages").click();
    await page.getByText(new RegExp("^#" + size + " ·")).click();
    const edit = await page.evaluate(() => new Promise<{ elapsed: number; writes: number }>(resolve => {
      const put = IDBObjectStore.prototype.put;
      let writes = 0;
      IDBObjectStore.prototype.put = function(...args) {
        if (this.name === "solves") {
          writes++;
          this.transaction.addEventListener("complete", () => {
            IDBObjectStore.prototype.put = put;
            resolve({ elapsed: performance.now() - start, writes });
          }, { once: true });
        }
        return put.apply(this, args);
      };
      const target = Array.from(document.querySelectorAll("button")).find(el => el.textContent === "DNF" && el.checkVisibility())!;
      const start = performance.now();
      target.click();
    }));
    expect(edit.writes).toBe(1);
    console.log({ size, importMs, restoreMs, editMs: edit.elapsed });
  });
}

test("a delayed commit preserves immutable completion and ordered edits without duplicates", async () => {
  const changes: Change[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  const practice = createPractice(async () => "L B", {
    async open() { return fixture(0); },
    async history() { return []; },
    async commit(change) { changes.push(change); await gate; },
    async replace() { throw Error(); },
    close() {},
  });
  await Promise.all([practice.prepare(), practice.prepare()]);
  const timer = { ...initialTimer("keyboard"), phase: "stopped" as const,
    start: { evidence: 100, confirmed: 100 }, stop: { evidence: 1100, confirmed: 1100 } };
  expect(practice.begin()).toBe(true);
  const id = practice.attemptId()!;
  practice.finish(timer, 15000);
  practice.finish(timer, 15000);
  practice.penalize(id, "none");
  await Promise.resolve();
  expect(practice.begin()).toBe(true);
  practice.finish(timer, 17000, true);
  expect(practice.snapshot().storage).toBe("saving");
  expect(changes).toHaveLength(1);
  release();
  await expect.poll(() => practice.snapshot().storage).toBe("local");
  expect(changes).toHaveLength(3);
  expect(changes[0].insert).toMatchObject({ id, rawMs: 1000, penalty: "+2", scramble: "F D" });
  expect(changes[1].edit).toMatchObject({ id, rawMs: 1000, penalty: "none" });
  expect(changes[2].insert).toMatchObject({ rawMs: null, penalty: "DNF", inspectionMs: 17000 });
  const library = await practice.library();
  expect(parseBackup(backupJson(library))).toEqual(library);
});

test("a backup must leave safe positions for subsequent solves", () => {
  const library = fixture(1);
  library.sessions[0].solves[0].position = Number.MAX_SAFE_INTEGER;
  expect(() => parseBackup(backupJson(library))).toThrow();
});

test("lazy history reads reject mixing sessions from different tab revisions", async ({ page, context }) => {
  await load(page);
  await saved(page);
  await openSettings(page);
  const library = fixture(1);
  const second = structuredClone(library.sessions[0]);
  second.id = "second";
  second.name = "Second";
  Object.assign(second.solves[0], { id: "second-result", sessionId: second.id });
  library.sessions.push(second);
  await upload(page, backupJson(library));
  await button(page, "Replace all practice data").click();
  await saved(page);
  const other = await context.newPage();
  await load(other);
  await saved(other);
  second.solves[0].rawMs = 9000;
  await upload(page, backupJson(library));
  await button(page, "Replace all practice data").click();
  await expect(data(page)).toContainText("Backup restored");
  await saved(page);
  await other.getByLabel("Practice session", { exact: true }).selectOption("second");
  await expect(other.locator("small").filter({ hasText: "Export this tab" })).toBeVisible();
  await expect(other.getByLabel("Practice session", { exact: true })).toHaveValue("practice");
});

test("export restores into an independent browser profile with the same history and statistics", async ({ page, browser }) => {
  await load(page);
  await saved(page);
  await openSettings(page);
  const source = fixture(12);
  source.sessions[0].solves[6].penalty = "DNF";
  await upload(page, backupJson(source));
  await button(page, "Replace all practice data").click();
  await expect(data(page)).toContainText("Backup restored");
  const raw = await download(page, "JSON");
  const fresh = await browser.newPage({ baseURL: new URL(page.url()).origin });
  try {
    await load(fresh);
    await saved(fresh);
    await expect(fresh.getByText("0 solves", { exact: true })).toBeVisible();
    await openSettings(fresh);
    await upload(fresh, raw);
    await button(fresh, "Replace all practice data").click();
    await expect(data(fresh)).toContainText("Backup restored");
    await fresh.reload();
    await saved(fresh);
    await expect(fresh.getByText("12 solves", { exact: true })).toBeVisible();
    await fresh.getByText("History & averages").click();
    await expect(fresh.getByText(/12 attempts · 11 valid · 1 DNF/)).toBeVisible();
    await openSettings(fresh);
    expect(parseBackup(await download(fresh, "JSON"))).toEqual(source);
  } finally { await fresh.close(); }
});
