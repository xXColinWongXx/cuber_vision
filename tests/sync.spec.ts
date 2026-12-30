import { test, expect, type Page } from "@playwright/test";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { randomBytes, randomUUID } from "node:crypto";
import { createAccounts, handleAccount } from "../src/lib/auth/service";
import { handleSync } from "../src/lib/sync/service";
import { header } from "../src/features/solves/repository";
import { backupJson } from "../src/features/solves/backup";
import type { Operation } from "../src/features/solves/protocol";
import { fixture } from "./support/history";
import { openSettings } from "./support/settings";

async function setup(origin: string) {
  const client = new PGlite();
  const db = drizzle(client);
  await migrate(db, { migrationsFolder: "./drizzle" });
  const service = { db, ...createAccounts({ database: "", secret: randomBytes(32).toString("hex"), origin, google: undefined }, db) };
  async function account() {
    const credentials = { email: randomUUID() + "@example.org", password: randomBytes(16).toString("hex") };
    const headers = { origin, "content-type": "application/json", cookie: "" };
    const auth = (path: string, body?: object) => handleAccount(new Request(origin + "/api/auth/" + path, {
      method: body ? "POST" : "GET", headers, body: body && JSON.stringify(body),
    }), service);
    await auth("sign-up/email", { ...credentials, name: "Tester" });
    headers.cookie = (await auth("sign-in/email", credentials)).headers.getSetCookie()[0].split(";")[0];
    const identity = await (await auth("get-session")).json();
    const owner = identity.user.id;
    const post = (body: string, from = origin) => handleSync(new Request(origin + "/api/practice", {
      method: "POST", headers: { ...headers, origin: from }, body,
    }), service);
    const send = (operations: Operation[], cursor = 0) => post(JSON.stringify({ owner, cursor, operations }));
    return { send, post, identity, owner };
  }
  return { client, account };
}

test("verified owners, bounded batches, duplicate receipts, conflicts, tombstones and exact undo", async () => {
  const { client, account } = await setup("https://practice.example");
  try {
    const a = await account(), b = await account();
    const group = fixture(2).sessions[0], solve = group.solves[0];
    const create: Operation = { kind: "session", token: randomUUID(), base: null, data: header(group) };
    const add: Operation = { kind: "solve", token: randomUUID(), base: null, data: solve };
    expect((await a.post("{}")).status).toBe(400);
    expect((await a.post("{}", "https://elsewhere.example")).status).toBe(403);
    expect((await a.post(" ".repeat(1048577))).status).toBe(400);
    expect((await a.send([{ ...add, data: { ...solve, rawMs: -1 } }])).status).toBe(400);
    expect((await a.send(Array.from({ length: 201 }, () => ({ ...add, token: randomUUID() })))).status).toBe(400);
    for (let i = 0; i < 2; i++) expect((await a.send([create, add])).status).toBe(200);
    expect((await b.post(JSON.stringify({ owner: a.owner, cursor: 0, operations: [] }))).status).toBe(403);
    expect((await b.send([add])).status).toBe(409);
    expect(await (await b.send([])).json()).toMatchObject({ sessions: [], solves: [] });
    const initial = await (await a.send([])).json();
    expect(initial.solves).toHaveLength(1);
    expect(initial.cursor).toBe(2);
    const rename: Operation = { kind: "rename", token: randomUUID(), base: create.token, data: { ...header(group), name: "First" } };
    const renamed = await (await a.send([rename])).json();
    expect(renamed.acknowledged).toEqual([rename.token]);
    const later = { ...rename, token: randomUUID(), data: { ...rename.data, name: "Stale" } };
    expect((await (await a.send([later])).json()).conflict).toBe(true);
    expect((await (await a.send([])).json()).sessions[0].data.name).toBe("First");
    const edit: Operation = { kind: "edit", base: add.token, token: randomUUID(), data: { ...solve, penalty: "DNF" } };
    const stale = { ...edit, token: randomUUID(), data: { ...solve, penalty: "none" as const } };
    const results = await Promise.all([a.send([edit]), a.send([stale])]);
    expect((await Promise.all(results.map(r => r.json()))).filter(r => r.conflict)).toHaveLength(1);
    const incremental = await (await a.send([], initial.cursor)).json();
    expect(incremental.solves[0].data.rawMs).toBe(solve.rawMs);
    const remove: Operation = { kind: "remove", base: add.token, token: randomUUID(), data: { id: solve.id } };
    await a.send([remove, { ...stale, token: randomUUID() }]);
    expect((await (await a.send([])).json()).solves[0].deleted).toBe(true);
    const undo: Operation = { ...remove, kind: "restore", base: remove.token, token: randomUUID() };
    await a.send([undo]);
    await a.send([remove]);
    expect((await (await a.send([])).json()).solves[0].deleted).toBe(false);
    const drop: Operation = { ...remove, kind: "drop", token: randomUUID(), data: { id: group.id } };
    expect((await (await a.send([drop])).json()).conflict).toBe(true);
    await a.send([{ ...remove, token: randomUUID() }]);
    await a.send([{ ...drop, token: randomUUID() }]);
    expect((await (await a.send([])).json()).sessions[0].deleted).toBe(true);
    await a.send([{ ...add, token: randomUUID(), data: group.solves[1] }]);
    expect((await (await a.send([])).json()).sessions[0].deleted).toBe(false);
    await client.exec("DELETE FROM auth_session");
    expect((await a.send([])).status).toBe(401);
  } finally { await client.close(); }
});

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
async function upload(page: Page, count: number) {
  await page.getByLabel("Practice backup").setInputFiles({ name: "practice.json", mimeType: "application/json",
    buffer: Buffer.from(backupJson(fixture(count))) });
}

test("two devices recover offline solves, lost replies, guest consent, edits and undo", async ({ page, browser, baseURL }) => {
  test.setTimeout(90000);
  const { client, account } = await setup(baseURL!);
  const other = await browser.newPage();
  try {
    const user = await account();
    let signed = false, fail = false, lost = false;
    const tokens: string[] = [];
    for (const device of [page, other]) {
      await device.context().route("**/api/auth/get-session", route => route.fulfill({ json: signed ? user.identity : { configured: true, user: null } }));
      await device.context().route("**/api/practice", async route => {
        if (fail) return route.abort();
        const body = route.request().postData()!;
        const result = await user.post(body);
        const first = JSON.parse(body).operations[0];
        if (first) tokens.push(first.token);
        if (lost && first) { lost = false; fail = true; return route.abort(); }
        await route.fulfill({ status: result.status, json: await result.json() });
      });
    }
    await page.goto("/");
    await openSettings(page);
    await upload(page, 2);
    await button(page, "Replace all practice data").click();
    await expect(page.getByText("Backup restored in this browser.")).toBeVisible();
    signed = true;
    await page.reload();
    await expect(button(page, "Account settings")).toBeEnabled();
    await openSettings(page);
    await button(page, "Preview guest history").click();
    await expect(page.getByText(/Copy 1 session and 2 solves/)).toBeVisible();
    await button(page, "Cancel import").click();
    expect((await (await user.send([])).json()).solves).toHaveLength(0);
    await button(page, "Preview guest history").click();
    lost = true;
    await button(page, "Copy into account").click();
    await expect.poll(() => fail).toBe(true);
    await page.reload();
    await expect(button(page, "Account settings")).toBeEnabled();
    fail = false;
    await page.evaluate(() => window.dispatchEvent(new Event("online")));
    await expect.poll(() => tokens.length).toBeGreaterThan(1);
    expect(tokens[0]).toBe(tokens[1]);
    await other.goto("/");
    await expect(other.getByText("2 solves", { exact: true })).toBeVisible();
    await button(other, "Keyboard timing").click();
    fail = true;
    await other.keyboard.down("Space");
    await expect(other.getByLabel("Timer status")).toContainText("armed");
    await other.keyboard.up("Space");
    await expect(other.getByLabel("Timer status")).toContainText("running");
    await other.evaluate(() => window.dispatchEvent(new Event("focus")));
    await other.waitForTimeout(500);
    await other.keyboard.press("Space");
    await expect(other.getByText("3 solves", { exact: true })).toBeVisible();
    await other.reload();
    await expect(other.getByText("3 solves", { exact: true })).toBeVisible();
    fail = false;
    const wake = (p: Page) => p.evaluate(() => window.dispatchEvent(new Event("online")));
    await wake(other);
    await expect.poll(async () => (await (await user.send([])).json()).solves.length).toBe(3);
    await wake(page);
    await expect(page.getByText("3 solves", { exact: true })).toBeVisible();
    await other.getByText("History & averages").click();
    await other.getByText(/^#3 ·/).click();
    await button(other, "DNF").click();
    await expect.poll(async () => (await (await user.send([])).json()).solves.at(-1).data.penalty).toBe("DNF");
    await wake(page);
    await expect(page.getByText(/^Latest ·/)).toContainText("DNF");
    await button(other, "Delete solve").click();
    await expect.poll(async () => (await (await user.send([])).json()).solves.at(-1).deleted).toBe(true);
    await wake(page);
    await expect(page.getByText("2 solves", { exact: true })).toBeVisible();
    await button(other, "Undo deletion").click();
    await expect.poll(async () => (await (await user.send([])).json()).solves.at(-1).deleted).toBe(false);
    const tab = await page.context().newPage();
    await tab.goto("/");
    await expect(tab.getByText("3 solves", { exact: true })).toBeVisible();
    await tab.close();
  } finally { await other.close(); await client.close(); }
});

test("bounded account imports, incremental requests and restoration at scale", async ({ page, baseURL }) => {
  test.setTimeout(180000);
  const { client, account } = await setup(baseURL!);
  try {
    for (const count of [100, 1000, 10000]) {
      const user = await account();
      let bytes = 0, requests = 0, complete = 0, largest = 0;
      await page.route("**/api/auth/get-session", route => route.fulfill({ json: user.identity }));
      await page.route("**/api/practice", async route => {
        const raw = route.request().postData()!;
        const batch = JSON.parse(raw);
        const response = await user.post(raw);
        const body = await response.text();
        const result = JSON.parse(body);
        if (batch.operations.length || result.cursor) {
          bytes += Buffer.byteLength(raw) + Buffer.byteLength(body);
          requests++;
          largest = Math.max(largest, batch.operations.length, result.solves?.length ?? 0);
          if (response.ok && !result.more) complete = result.cursor;
        }
        await route.fulfill({ status: response.status, body, contentType: "application/json" });
      });
      await page.goto("/");
      await expect(button(page, "Account settings")).toBeEnabled();
      await openSettings(page);
      await upload(page, count);
      const copy = button(page, "Copy into account");
      await expect(copy).toBeEnabled();
      const start = performance.now();
      await copy.click();
      await expect(page.getByText("Import complete. Existing records kept.")).toBeVisible({ timeout: 30000 });
      const local = performance.now() - start;
      await expect.poll(() => complete, { timeout: 90000, intervals: [30] }).toBe(count + 1);
      await expect(page.getByText(count + " solves", { exact: true })).toBeVisible({ timeout: 10000 });
      const initial = { count, localMs: Math.round(local), syncMs: Math.round(performance.now() - start), requests, bytes };
      expect(largest).toBeLessThanOrEqual(200);
      await button(page, "Settings").click();
      await page.getByText("History & averages").click();
      await page.getByText(new RegExp("^#" + count + " ·")).click();
      requests = bytes = 0;
      const edit = performance.now();
      await button(page, "DNF").click();
      await expect(page.getByText(/^Latest ·/)).toContainText("DNF");
      const visible = performance.now() - edit;
      await expect.poll(() => complete, { timeout: 10000, intervals: [30] }).toBe(count + 2);
      expect(requests).toBeLessThanOrEqual(3);
      console.log("History", { ...initial, editVisibleMs: Math.round(visible), incrementalMs: Math.round(performance.now() - edit), requestsIncremental: requests, bytesIncremental: bytes });
      await page.unrouteAll({ behavior: "wait" });
    }
  } finally { await client.close(); }
});

test("offline accounts resume only their own outbox and simultaneous tabs preserve both sessions", async ({ page, baseURL }) => {
  test.setTimeout(60000);
  const { client, account } = await setup(baseURL!);
  try {
    const a = await account(), b = await account();
    let current = a, offline = false;
    const context = page.context();
    await context.route("**/api/auth/get-session", route => offline ? route.abort() : route.fulfill({ json: current.identity }));
    await context.route("**/api/practice", async route => {
      if (offline) return route.abort();
      const result = await current.post(route.request().postData()!);
      await route.fulfill({ status: result.status, json: await result.json() });
    });
    const create = async (device: Page, name: string) => {
      await button(device, "Manage").click();
      await device.getByLabel("Session name").fill(name);
      await button(device, "Create session").click();
      await expect(device.getByLabel("Practice session").locator("option:checked")).toContainText(name);
      await expect(device.locator("small").filter({ hasText: "Saved in this browser" })).toBeVisible();
    };
    await page.goto("/");
    await expect(button(page, "Account settings")).toBeEnabled();
    offline = true;
    await context.setOffline(true);
    await create(page, "Offline A");
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await button(page, "Account settings").click();
    await expect(page.getByRole("dialog")).toContainText("Offline");
    await page.keyboard.press("Escape");
    current = b;
    offline = false;
    await context.setOffline(false);
    await expect(page.getByLabel("Practice session")).not.toContainText("Offline A");
    await create(page, "Private B");
    const names = async (user: typeof a) => (await (await user.send([])).json()).sessions.map((s: { data: { name: string } }) => s.data.name).sort();
    await expect.poll(() => names(b)).toEqual(["Private B"]);
    expect(await names(a)).toEqual([]);
    current = a;
    await page.reload();
    await expect.poll(() => names(a)).toEqual(["Offline A"]);
    const tab = await context.newPage();
    await tab.goto("/");
    await expect(tab.getByLabel("Practice session")).toContainText("Offline A");
    await Promise.all([create(page, "First tab"), create(tab, "Second tab")]);
    await expect.poll(() => names(a)).toEqual(["First tab", "Offline A", "Second tab"]);
    await expect(tab.getByLabel("Practice session")).toContainText("First tab");
    await expect(page.getByLabel("Practice session")).toContainText("Second tab");
    await tab.close();
    await openSettings(page);
    const backup = JSON.stringify({ owner: b.owner, practice: JSON.parse(backupJson(fixture(2))) });
    await page.getByLabel("Practice backup").setInputFiles({ name: "other.json", mimeType: "application/json", buffer: Buffer.from(backup) });
    await expect(page.getByText("This backup belongs to another account.")).toBeVisible();
    await expect(button(page, "Copy into account")).toHaveCount(0);
  } finally { await client.close(); }
});
