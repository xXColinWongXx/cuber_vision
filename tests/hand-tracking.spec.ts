import { openSettings } from "./support/settings";
import { readFile, writeFile } from "node:fs/promises";
import { measurements } from "../src/features/vision/benchmark";
import { parseTrial } from "../src/features/vision/trial";
import { expect, test, type Page } from "@playwright/test";
import { syntheticCamera } from "./support/synthetic-camera";

async function mockWorker(page: Page, options: { failFirst?: boolean; delay?: number } = {}) {
  let attempts = 0;
  await page.route("**/vision/hand-tracking.worker.js", async (route) => {
    const fail = options.failFirst && attempts++ === 0;
    await route.fulfill({ contentType: "text/javascript", body: `
      self.onmessage = ({data}) => {
        if (data.type === "initialize") setTimeout(() => self.postMessage(${fail ? '{type:"error",message:"Model load failed. Retry tracking."}' : '{type:"ready"}'}), ${options.delay ?? 0});
        if (data.type === "frame") {
          data.bitmap.close();
          const count = data.loseHands ? 0 : 2;
          const landmarks = Array.from({length:count}, (_, hand) => Array.from({length:21}, (_, i) => ({x:0.2+hand*0.5+(i%4)*0.025,y:0.2+Math.floor(i/4)*0.08,z:0,visibility:0})));
          self.postMessage({type:"result",id:data.id,inferenceDurationMs:4,result:{landmarks,worldLandmarks:[],handedness:[],handednesses:[]}});
        }
      };` });
  });
  await page.addInitScript(() => {
    const original = window.Worker;
    const counters = { created: 0, terminated: 0, frames: 0 };
    Object.assign(window, { workerCounters: counters });
    window.Worker = class extends original {
      tracking = false;
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        if (!String(url).includes("hand-tracking.worker.js")) return;
        this.tracking = true;
        counters.created++;
        const send = this.postMessage.bind(this);
        this.postMessage = (message: unknown, transfer?: Transferable[] | StructuredSerializeOptions) => {
          if ((message as { type?: string }).type === "frame") {
            counters.frames++;
            Object.assign(message as object, { loseHands: Reflect.get(window, "loseHands") });
          }
          send(message, Array.isArray(transfer) ? transfer : transfer?.transfer ?? []);
        };
      }
      terminate() { if (this.tracking) counters.terminated++; super.terminate(); }
    };
  });
}

const counters = (page: Page) => page.evaluate(() => (window as unknown as { workerCounters: { created: number; terminated: number; frames: number } }).workerCounters);
const ink = (page: Page) => page.locator("canvas").evaluate((canvas: HTMLCanvasElement) => canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data.some((value, i) => i % 4 === 3 && value > 0));
async function activate(page: Page) {
  await page.goto("/");
  await openSettings(page);
  await page.getByRole("button", { name: "Enable camera" }).click();
}

test("independent controls render two synthetic hands, hide overlay without stopping inference, and clear on stop", async ({ page }) => {
  await syntheticCamera(page);
  await mockWorker(page);
  await activate(page);
  await expect(page.getByRole("status", { name: "Tracking status" })).toHaveText("Hand tracking active.");
  await expect.poll(() => ink(page)).toBe(true);
  await page.getByText("Tracking diagnostics", { exact: true }).click();
  await expect(page.locator("dl div").filter({ has: page.getByText("Detected hands", { exact: true }) }).locator("dd")).toHaveText("2");
  const before = (await counters(page)).frames;
  await page.getByRole("checkbox", { name: "Show landmarks" }).uncheck();
  await expect.poll(() => ink(page)).toBe(false);
  await expect.poll(async () => (await counters(page)).frames).toBeGreaterThan(before);
  expect((await counters(page)).created).toBe(1);
  await page.getByRole("checkbox", { name: "Show landmarks" }).check();
  await expect.poll(() => ink(page)).toBe(true);
  await page.getByRole("button", { name: "Stop tracking" }).click();
  await expect.poll(() => ink(page)).toBe(false);
  expect((await counters(page)).terminated).toBe(1);
  await expect(page.getByRole("button", { name: "Turn camera off" })).toBeVisible();
});

test("model loading failure retries and stopping pending initialization prevents restart", async ({ page }) => {
  await syntheticCamera(page);
  await mockWorker(page, { failFirst: true, delay: 300 });
  await activate(page);
  await expect(page.getByRole("status", { name: "Tracking status" })).toContainText("Model load failed");
  await page.getByRole("button", { name: "Retry tracking" }).click();
  await expect(page.getByRole("status", { name: "Tracking status" })).toContainText("Loading");
  await page.getByRole("button", { name: "Stop tracking" }).click();
  await expect(page.getByRole("status", { name: "Tracking status" })).toHaveText("Hand tracking is off.");
  expect((await counters(page)).terminated).toBe(2);
  await page.getByRole("button", { name: "Enable tracking" }).click();
  await expect(page.getByRole("status", { name: "Tracking status" })).toHaveText("Hand tracking active.");
});

test("zero-hand inference clears previously drawn hands", async ({ page }) => {
  await syntheticCamera(page);
  await mockWorker(page);
  await activate(page);
  await expect.poll(() => ink(page)).toBe(true);
  await page.evaluate(() => Reflect.set(window, "loseHands", true));
  await expect.poll(() => ink(page)).toBe(false);
  await expect(page.getByRole("button", { name: "Stop tracking" })).toBeVisible();
});

test("camera replacement and document hiding terminate workers without automatic tracking restart", async ({ page }) => {
  await syntheticCamera(page);
  await mockWorker(page);
  await activate(page);
  await expect.poll(() => ink(page)).toBe(true);
  await page.getByRole("combobox", { name: "Camera device" }).selectOption("camera-b");
  await expect(page.getByRole("button", { name: "Enable tracking" })).toBeEnabled();
  expect((await counters(page)).terminated).toBe(1);
  await expect.poll(() => ink(page)).toBe(false);
  await page.getByRole("button", { name: "Enable tracking" }).click();
  await expect.poll(() => ink(page)).toBe(true);
  await page.evaluate(() => { Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" }); document.dispatchEvent(new Event("visibilitychange")); });
  await expect(page.getByRole("button", { name: "Enable camera" })).toBeVisible();
  expect((await counters(page)).terminated).toBe(2);
  await expect.poll(() => ink(page)).toBe(false);
});

test("missing worker capability reports unavailable while camera remains usable", async ({ page }) => {
  await syntheticCamera(page);
  await page.addInitScript(() => { Object.defineProperty(window, "OffscreenCanvas", { value: undefined }); });
  await activate(page);
  await expect(page.getByRole("status", { name: "Tracking status" })).toContainText("does not support");
  await expect(page.getByRole("button", { name: "Turn camera off" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Retry tracking" })).toBeEnabled();
});

for (const deviceScaleFactor of [1, 2]) {
  test(`overlay aligns across mirroring and portrait resizing at DPR ${deviceScaleFactor}`, async ({ browser }) => {
    const context = await browser.newContext({ baseURL: "http://127.0.0.1:3100", viewport: { width: 1280, height: 900 }, deviceScaleFactor });
    const page = await context.newPage();
    await syntheticCamera(page, { width: 480, height: 640 });
    await mockWorker(page);
    await activate(page);
    await expect.poll(() => ink(page)).toBe(true);
    const centroid = () => page.locator("canvas").evaluate((canvas: HTMLCanvasElement) => {
      const pixels = canvas.getContext("2d")!.getImageData(0, 0, canvas.width, canvas.height).data;
      let total = 0, count = 0;
      for (let i = 3; i < pixels.length; i += 4) if (pixels[i]) { total += ((i - 3) / 4) % canvas.width; count++; }
      return total / count / canvas.width;
    });
    await page.getByRole("checkbox", { name: "Mirror preview" }).uncheck();
    const normal = await centroid();
    await page.getByRole("checkbox", { name: "Mirror preview" }).check();
    await expect.poll(async () => Math.abs((await centroid()) + normal - 1)).toBeLessThan(0.01);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect.poll(() => page.locator("canvas").evaluate((canvas: HTMLCanvasElement) => Math.abs(canvas.width - canvas.getBoundingClientRect().width * devicePixelRatio))).toBeLessThanOrEqual(1);
    const bounds = await page.locator("canvas").boundingBox();
    expect(bounds!.width / bounds!.height).toBeCloseTo(480 / 640, 2);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    expect((await counters(page)).created).toBe(1);
    await context.close();
  });
}

test("actual locally served model initializes and processes synthetic blank video in a worker", async ({ page }) => {
  test.setTimeout(60_000);
  const external: string[] = [];
  page.on("request", (request) => { if (new URL(request.url()).origin !== "http://127.0.0.1:3100") external.push(request.url()); });
  await syntheticCamera(page);
  await activate(page);
  await expect(page.getByRole("status", { name: "Tracking status" })).toHaveText("Hand tracking active.", { timeout: 30_000 });
  await page.getByText("Tracking diagnostics", { exact: true }).click();
  const metric = (label: string) => page.locator("dl div").filter({ has: page.getByText(label, { exact: true }) }).locator("dd");
  await expect(metric("Detected hands")).toHaveText("0", { timeout: 15_000 });
  await expect(metric("Processed tracking FPS")).not.toHaveText("Unavailable");
  expect(await ink(page)).toBe(false);
  expect(external).toEqual([]);
  await page.getByRole("button", { name: "Stop tracking" }).click();
  await expect(page.getByRole("button", { name: "Turn camera off" })).toBeVisible();
});

test("blank synthetic video exports real worker timestamps and bounded measurement summaries", async ({ page }, info) => {
  test.setTimeout(60000);
  await syntheticCamera(page);
  await activate(page);
  await expect(page.getByRole("status", { name: "Tracking status" })).toHaveText("Hand tracking active.", { timeout: 30000 });
  await page.getByText("Record or replay a trial").click();
  await page.getByText("Start trial", { exact: true }).click();
  await expect(page.getByText(/Recording · local/)).toBeVisible();
  await page.waitForTimeout(4000);
  await page.getByText("Stop trial", { exact: true }).click();
  const download = page.waitForEvent("download");
  await page.getByText("Export JSON").click();
  const json = await readFile(await (await download).path(), "utf8");
  expect(json).not.toMatch(/landmarks|deviceId|bitmap|polygon|audio/i);
  const trial = parseTrial(json);
  expect(trial.verified).toBeFalsy();
  const observations = trial.rows.flatMap(r => r.pipeline ? [r.pipeline] : []);
  expect(observations.length).toBeGreaterThan(1);
  expect(observations.some(p => p.started != null && p.finished != null && p.started <= p.finished && p.finished <= p.result)).toBe(true);
  const metrics = measurements(trial);
  expect(metrics.processed).toBeGreaterThan(0);
  expect(metrics.distributions["Start evidence to paint callback"]).toBeNull();
  await writeFile(info.outputPath("synthetic-metrics.json"), JSON.stringify({
    browser: page.context().browser()?.version(), samples: observations.length, deliveries: trial.deliveries?.length, metrics,
  }, null, 2));
});

test("guided setup recovers a failed model without reopening the camera", async ({ page }) => {
  await syntheticCamera(page);
  await mockWorker(page, { failFirst: true });
  await page.goto("/");
  await page.getByRole("button", { name: "Set up camera timing" }).click();
  await expect(page.getByText("Model load failed. Retry tracking.", { exact: true }).last()).toBeVisible();
  await page.getByRole("button", { name: "Try tracking again" }).click();
  await expect(page.getByRole("button", { name: "Position sensors" })).toBeEnabled();
});
