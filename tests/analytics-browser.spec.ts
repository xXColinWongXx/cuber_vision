import { syntheticCamera, type CameraTestWindow } from "./support/synthetic-camera";
import { expect, test, type Page } from "@playwright/test";
import { randomUUID } from "node:crypto";
import { backupJson } from "../src/features/solves/backup";
import { header, type Library } from "../src/features/solves/repository";
import { fixture } from "./support/history";
import { openSettings } from "./support/settings";
import { setup } from "./support/accounts";

const button = (p: Page, name: string) => p.getByRole("button", { name, exact: true });
const link = (p: Page, name: string) => p.getByRole("link", { name, exact: true });
const metric = (p: Page, name: string) => p.locator("dt").filter({ hasText: new RegExp("^" + name + "$") }).first().locator("..").locator("dd");

function history(count: number) {
  const data = fixture(count);
  const session = data.sessions[0];
  session.name = "Evening practice";
  session.solves.forEach((s,i) => {
    s.completedAt = new Date(Date.UTC(2026, 1, 1 + Math.floor(i / 12), 12, i % 12)).toISOString();
    s.method = i % 3 ? "camera" : "keyboard";
    s.rawMs = Math.round(19500 - 3200 * i / count + 1500 * Math.sin(i / 9) + 1850 * Math.sin(i * 41.3));
    s.penalty = i % 47 === 2 ? "DNF" : i % 13 ? "none" : "+2";
  });
  return data;
}

async function restore(page: Page, data: Library) {
  await page.goto("/");
  await openSettings(page);
  await page.getByLabel("Practice backup").setInputFiles({ name: "practice.json", mimeType: "application/json", buffer: Buffer.from(backupJson(data)) });
  await button(page, "Replace all practice data").click({timeout: 30000});
  await expect(page.getByText("Backup restored in this browser.")).toBeVisible({timeout: 30000});
  await button(page,"Close settings").click();
}

test("guest analytics, keyboard solve, active navigation guard, penalty and undo", async ({page}) => {
  await page.goto("/");
  await link(page,"Analytics").click();
  await expect(page.getByText("No solves recorded yet")).toBeVisible();
  await link(page,"Timer").click();
  await button(page,"Keyboard timing").click();
  await expect(page.getByLabel("Timer status")).toContainText("Hold Space");
  await page.keyboard.down("Space");
  await expect(page.getByLabel("Timer status")).toContainText("armed");
  await page.keyboard.up("Space");
  await expect(page.getByLabel("Timer status")).toContainText("running");
  await expect(link(page,"Analytics")).toHaveCount(0);
  await page.keyboard.press("Space");
  await link(page,"Analytics").click();
  await expect(metric(page,"Attempts")).toHaveText("1");
  await expect(metric(page,"Current Ao5")).toHaveText("—");
  await page.reload();
  await expect(metric(page,"Attempts")).toHaveText("1");
  await link(page,"Timer").click();
  await page.getByText("History & averages").click();
  await page.getByText(/^#1 ·/).click();
  await button(page,"DNF").click();
  await button(page,"Delete solve").click();
  await button(page,"Undo deletion").click();
  await link(page,"Analytics").click();
  await expect(metric(page,"Valid solves")).toHaveText("0");
  await expect(metric(page,"Best single")).toHaveText("DNF");
  await expect(page.getByText(/A valid solve is needed/)).toBeVisible();
});

test("imported data, filter scope, record windows, offline target, keyboard chart and comparisons", async ({page,context}) => {
  const data = history(120);
  for (const id of ["warmup","other"]) {
    const puzzle = id === "warmup" ? "333" : "222";
    const s = fixture(6).sessions[0];
    data.sessions.push({ ...s, id, puzzle, name: id, solves: s.solves.map(r => ({...r, id: id+r.id, sessionId:id, puzzle})) });
  }
  await restore(page,data);
  await link(page,"Analytics").click();
  await expect(metric(page,"Attempts")).toHaveText("126");
  await page.getByRole("combobox",{name:"Session",exact:true}).selectOption("practice");
  await expect(metric(page,"Attempts")).toHaveText("120");
  await page.getByRole("combobox",{name:"Timing method",exact:true}).selectOption("keyboard");
  await expect(metric(page,"Attempts")).toHaveText("40");
  await page.getByRole("combobox",{name:"Timing method",exact:true}).selectOption("");
  await page.getByRole("combobox",{name:"Penalty",exact:true}).selectOption("DNF");
  await expect(metric(page,"Attempts")).toHaveText("3");
  await page.getByRole("combobox",{name:"Penalty",exact:true}).selectOption("");
  await page.getByLabel("Date range").selectOption("custom");
  await page.getByLabel("From",{exact:true}).fill("2026-02-01");
  await page.getByLabel("Through").fill("2026-02-02");
  await expect(metric(page,"Attempts")).toHaveText("24");
  await page.getByLabel("Through").fill("2026-01-01");
  await expect(page.getByRole("alert").filter({hasText:"Choose a start date"})).toBeVisible();
  await page.getByLabel("Date range").selectOption("all");
  await page.getByRole("combobox",{name:"Puzzle",exact:true}).selectOption("222");
  await expect(metric(page,"Attempts")).toHaveText("6");
  await page.getByRole("combobox",{name:"Puzzle",exact:true}).selectOption("333");
  await page.getByLabel("Comparison").selectOption("session");
  await expect(page.getByText("Evening practice",{exact:true}).filter({visible:true}).first()).toBeVisible();
  await page.getByRole("row").filter({hasText:"Ao5"}).first().getByRole("button").first().click();
  await expect(page.getByRole("dialog").locator("details")).toHaveCount(5);
  await page.keyboard.press("Escape");
  const slider = page.getByLabel("Inspect attempt");
  await slider.focus();
  await slider.press("Home");
  await expect(page.locator("#point")).toContainText("#1 ·");
  await context.setOffline(true);
  await page.getByLabel("Target in seconds").fill("16.3");
  await button(page,"Set target").click();
  await expect(page.getByRole("heading",{name:/Sub-16.3/})).toBeVisible();
  await page.getByRole("combobox",{name:"Puzzle",exact:true}).selectOption("222");
  await page.getByRole("combobox",{name:"Puzzle",exact:true}).selectOption("333");
  await expect(page.getByLabel("Target in seconds")).toHaveValue("16.3");
  const exported = page.waitForEvent("download");
  await button(page,"Export filtered CSV").click();
  expect((await exported).suggestedFilename()).toBe("filtered-solves.csv");
});

test("account recovery, remote edits, deletions and account isolation preserve filter scope", async ({page,baseURL}) => {
  const {client,account} = await setup(baseURL!);
  try {
    const a = await account(), b = await account();
    let current = a;
    const session = history(1).sessions[0];
    const token = randomUUID();
    await a.send([{kind:"session",token:randomUUID(),base:null,data:header(session)},
      {kind:"solve",token,base:null,data:session.solves[0]}]);
    await page.route("**/api/auth/get-session",route => route.fulfill({json:current.identity}));
    await page.route("**/api/practice",async route => {
      const response = await current.post(route.request().postData()!);
      await route.fulfill({status:response.status,json:await response.json()});
    });
    await page.goto("/analytics");
    await expect(metric(page,"Attempts")).toHaveText("1");
    await page.getByRole("combobox",{name:"Session",exact:true}).selectOption(session.id);
    const edited = randomUUID();
    await a.send([{kind:"edit",token:edited,base:token,data:{...session.solves[0],penalty:"DNF"}}]);
    const wake = () => page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await wake();
    await expect(metric(page,"Best single")).toHaveText("DNF");
    await expect(page.getByRole("combobox",{name:"Session",exact:true})).toHaveValue(session.id);
    current = b;
    await wake();
    await expect(page.getByText("No solves recorded yet")).toBeVisible();
    await expect(page.getByRole("combobox",{name:"Session",exact:true})).not.toContainText(session.name);
    current = a;
    await wake();
    await expect(metric(page,"Attempts")).toHaveText("1");
    await a.send([{kind:"remove",base:edited,token:randomUUID(),data:{id:session.solves[0].id}}]);
    await wake();
    await expect(page.getByText("No solves recorded yet")).toBeVisible();
  } finally { await client.close(); }
});

test("analytics layout and chart labels at desktop and mobile widths", async ({page}) => {
  await restore(page,history(480));
  await link(page,"Analytics").click();
  await expect(metric(page,"Attempts")).toHaveText("480");
  for (const [width,height] of [[1280,720],[1440,900],[1920,1080],[390,844],[320,800]]) {
    await page.setViewportSize({width,height});
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
    await page.screenshot({path:".local/validation/analytics/" + width + ".png",fullPage:true});
  }
});

for (const count of [100,1000,10000,50000]) test("analytics rendering with " + count + " attempts", async ({page,context}) => {
  test.setTimeout(90000);
  await restore(page,history(count));
  const cdp = await context.newCDPSession(page);
  await cdp.send("HeapProfiler.collectGarbage");
  const before = (await cdp.send("Runtime.getHeapUsage")).usedSize;
  const start = performance.now();
  await link(page,"Analytics").click();
  await expect(metric(page,"Attempts")).toHaveText(count.toLocaleString("en-US"),{timeout:30000});
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  const elapsed = performance.now() - start;
  await cdp.send("HeapProfiler.collectGarbage");
  const heap = (await cdp.send("Runtime.getHeapUsage")).usedSize;
  const nodes = await page.locator("*").count();
  expect(nodes).toBeLessThan(1500);
  console.log("Analytics render", count, Math.round(elapsed), nodes, "heap MB", [before,heap].map(v => +(v/1e6).toFixed(2)));
});

test("navigating to analytics releases camera tracks without restarting them", async ({page}) => {
  await syntheticCamera(page);
  await page.goto("/");
  await button(page,"Keyboard timing").click();
  await button(page,"Enable camera").click();
  await expect(page.locator("video")).toBeVisible();
  await link(page,"Analytics").click();
  await expect(page.getByRole("heading",{ name:"Solve analytics" })).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as unknown as CameraTestWindow).cameraTest.stops)).toBe(1);
  await link(page,"Timer").click();
  await expect(button(page,"Enable camera")).toBeVisible();
  expect(await page.evaluate(() => (window as unknown as CameraTestWindow).cameraTest.calls.length)).toBe(1);
});
