import { expect, test, type Page } from "@playwright/test";
import { syntheticCamera } from "./support/synthetic-camera";
import { calibrationObservation, contactProfile } from "./support/calibration-observations";

async function tracking(page: Page, reach = 0.1) {
  const hands = calibrationObservation(1, 100).hands;
  await page.route("**/vision/hand-tracking.worker.js", (route) => route.fulfill({ contentType: "text/javascript", body: `
    let movementStart;
    self.onmessage = ({data}) => {
      if (data.type === "initialize") self.postMessage({type:"ready"});
      if (data.type === "frame") {
        data.bitmap.close();
        const hands = ${JSON.stringify(hands)};
        if (data.releaseFrame) movementStart ??= data.timestampMs;
        const shift = data.releaseFrame ? Math.min(${reach}, (data.timestampMs - movementStart) * 0.00025) : 0;
        for (const hand of hands) for (const point of hand.landmarks) point.y -= shift;
        self.postMessage({type:"result",id:data.id,inferenceDurationMs:4,result:{landmarks:hands.map(h=>h.landmarks),worldLandmarks:[],handedness:[],handednesses:[]}});
      }
    };` }));
  await page.addInitScript(() => {
    const original = window.Worker;
    Object.assign(window, { releaseFrames: 0, workerCount: 0 });
    window.Worker = class extends original {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        (window as unknown as { workerCount: number }).workerCount++;
        const send = this.postMessage.bind(this);
        this.postMessage = (message: { type?: string; releaseFrame?: number }, options?: Transferable[] | StructuredSerializeOptions) => {
          const state = window as unknown as { releaseFrames: number };
          if (message.type === "frame" && state.releaseFrames) message.releaseFrame = state.releaseFrames++;
          send(message, Array.isArray(options) ? options : options?.transfer ?? []);
        };
      }
    };
  });
}
async function setup(page: Page, dimensions: { width?: number; height?: number } = {}) {
  await syntheticCamera(page, dimensions);
  await tracking(page);
  await page.goto("/");
  await page.getByLabel("Detection mode").selectOption("precision");
  await page.getByRole("button", { name: "Enable camera" }).click();
  await page.getByRole("button", { name: "Enable tracking" }).click();
  await expect(page.getByRole("status", { name: "Tracking status" })).toHaveText("Hand tracking active.");
  await page.getByRole("button", { name: /^(Calibrate sensors|Recalibrate)$/ }).click();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
}

test("sensor editor supports numeric and pointer edits, mirror mapping and locked presentation", async ({ page }) => {
  await setup(page);
  await page.getByText("Numeric sensor editing", { exact: true }).click();
  const horizontal = page.getByRole("spinbutton", { name: "left sensor horizontal percent" });
  await horizontal.fill("10");
  await expect(horizontal).toHaveValue("10");
  await horizontal.fill("90");
  await expect(horizontal).toHaveValue("10");
  await expect(page.getByRole("status", { name: "Calibration status" })).toContainText("Keep sensors inside");
  const move = page.getByRole("button", { name: "Move left sensor by dragging; numeric controls below" });
  await move.scrollIntoViewIfNeeded();
  const box = await move.boundingBox();
  await page.mouse.move(box!.x + box!.width * 0.15, box!.y + box!.height / 2);
  await page.mouse.down(); await page.mouse.move(box!.x + box!.width * 0.15 + 10, box!.y + box!.height / 2); await page.mouse.up();
  expect(Number(await horizontal.inputValue())).toBeGreaterThan(10);
  await page.getByRole("button", { name: "Reset sensor regions" }).click();
  await page.getByText("Camera & tracking controls", { exact: true }).click();
  await page.getByRole("checkbox", { name: "Mirror preview" }).check();
  await page.getByText("Camera & tracking controls", { exact: true }).click();
  await move.scrollIntoViewIfNeeded();
  const mirrored = await move.boundingBox();
  await page.mouse.move(mirrored!.x + mirrored!.width * 0.15, mirrored!.y + mirrored!.height / 2);
  await page.mouse.down(); await page.mouse.move(mirrored!.x + mirrored!.width * 0.15 - 10, mirrored!.y + mirrored!.height / 2); await page.mouse.up();
  expect(Number(await horizontal.inputValue())).toBeGreaterThan(8);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(move).toHaveCount(0);
  await expect(page.getByText(/^Left sensor/)).toBeVisible();
  await page.getByRole("button", { name: "Cancel calibration" }).click();
  await expect(page.getByText(/^Left sensor/)).toHaveCount(0);
});

test("guided references save only summaries, restore across reload, survive mirror and flag camera replacement", async ({ page }) => {
  test.setTimeout(60_000);
  await page.addInitScript(profile => {
    if (!localStorage.getItem("cuber_vision.calibration.v1")) localStorage.setItem("cuber_vision.calibration.v1", JSON.stringify(profile));
  }, contactProfile());
  await setup(page);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByLabel("Capture duration").selectOption("1500");
  await page.getByLabel("Preparation delay").selectOption("3000");
  for (const stage of ["rest", "hover", "release"]) {
    await expect(page.getByText("Both hands are within separate sensor regions.", { exact: true })).toBeVisible();
    await page.getByRole("button", { name: "Capture reference", exact: true }).click();
    if (stage === "release") {
      await expect(page.getByRole("status", { name: "Camera capture prompt" })).toContainText("MOVE NOW", { timeout: 10000 });
      await page.evaluate(() => { (window as unknown as { releaseFrames: number }).releaseFrames = 1; });
    }
    await expect(page.getByRole("status", { name: "Calibration status" })).toContainText("Reference captured", { timeout: 10_000 });
    await page.getByRole("button", { name: "Continue", exact: true }).click();
  }
  await expect(page.getByRole("heading", { name: "Review calibration" })).toBeVisible();
  await page.getByRole("button", { name: "Save calibration", exact: true }).click();
  await expect(page.getByText("Calibration saved on this device.", { exact: true })).toBeVisible();
  await expect(page.locator('[data-sensor="left"]')).toHaveAttribute("data-state", "unknown");
  await expect(page.getByText(/Left sensor unavailable.*overlap/)).toBeVisible();
  const raw = await page.evaluate(() => localStorage.getItem("cuber_vision.calibration.v1"));
  expect(raw).not.toBeNull();
  expect(raw!.length).toBeLessThan(20_000);
  expect(raw).not.toContain("landmarks");
  expect(raw).not.toContain("anchors");
  await page.reload();
  await expect(page.getByText("Saved calibration available on this device.", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Enable camera" }).click();
  await page.getByRole("checkbox", { name: "Mirror preview" }).check();
  await page.getByRole("checkbox", { name: "Flip vertically" }).check();
  await expect(page.getByText(/Camera configuration differs/)).toHaveCount(0);
  await page.getByRole("combobox", { name: "Camera device" }).selectOption("camera-b");
  await expect(page.getByText(/Camera configuration differs/)).toBeVisible();
  await page.getByRole("button", { name: "Delete saved calibration" }).click();
  expect(await page.evaluate(() => localStorage.getItem("cuber_vision.calibration.v1"))).toBeNull();
});

test("tracking stop cancels capture and allows calibration recovery", async ({ page }) => {
  await setup(page);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByRole("button", { name: "Capture reference", exact: true }).click();
  await page.getByText("Camera & tracking controls", { exact: true }).click();
  await page.getByRole("button", { name: "Stop tracking" }).click();
  await expect(page.getByRole("status", { name: "Calibration status" })).toContainText("Tracking stopped");
  await expect(page.getByRole("button", { name: "Capture reference", exact: true })).toBeEnabled();
  expect(await page.evaluate(() => localStorage.getItem("cuber_vision.calibration.v1"))).toBeNull();
});

test("malformed storage is recoverable and region editor reflows on narrow screens", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("cuber_vision.calibration.v1", '{"version":999}'));
  await page.setViewportSize({ width: 390, height: 844 });
  await setup(page);
  await expect(page.getByText(/Saved calibration is invalid or unsupported/)).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  const overlay = page.getByLabel("Virtual sensor regions");
  const video = await page.locator("video").boundingBox(), bounds = await overlay.boundingBox();
  expect(bounds!.width).toBeCloseTo(video!.width, 0);
  expect(bounds!.height).toBeCloseTo(video!.height, 0);
});

test("touch sensor resizing and page hiding preserve privacy and cancel calibration", async ({ page }) => {
  await setup(page);
  const handle = page.getByRole("button", { name: "Resize left sensor by dragging; numeric controls below" });
  await handle.scrollIntoViewIfNeeded();
  const bounds = await handle.boundingBox();
  const x = bounds!.x + bounds!.width / 2, y = bounds!.y + bounds!.height / 2;
  const client = await page.context().newCDPSession(page);
  await client.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x, y }] });
  await client.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [{ x: x + 10, y }] });
  await client.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  await page.getByText("Numeric sensor editing", { exact: true }).click();
  expect(Number(await page.getByRole("spinbutton", { name: "left sensor width percent" }).inputValue())).toBeGreaterThan(32);
  await client.detach();
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByRole("button", { name: "Capture reference", exact: true }).click();
  await page.evaluate(() => { Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" }); document.dispatchEvent(new Event("visibilitychange")); });
  await expect(page.getByRole("button", { name: "Enable camera" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Calibrate sensors" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Save calibration", exact: true })).toHaveCount(0);
});

for (const [width, height] of [[1280, 720], [1440, 900], [1920, 1080], [390, 844]]) test(`camera-first calibration layout at ${width}x${height}`, async ({ page }) => {
  await page.setViewportSize({ width, height });
  await setup(page, { width: 1280, height: 720 });
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.getByRole("region", { name: "Timer", exact: true })).toBeHidden();
  await expect(page.getByRole("region", { name: "Session statistics", exact: true })).toBeHidden();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  if (width > 960) {
    await expect(page.getByRole("button", { name: "Capture reference", exact: true })).toBeInViewport({ ratio: 1 });
    const video = await page.locator("video").boundingBox();
    expect(video!.y + video!.height).toBeLessThanOrEqual(height);
    expect(video!.width).toBeGreaterThan(width * 0.65);
    expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThanOrEqual(height);
  }
  await page.screenshot({ path: `.local/validation/calibration-revision/${width}x${height}.png`, fullPage: true });
});

test("all orientation combinations persist, align sensor editing and preserve camera/model through expanded mode", async ({ page }) => {
  await page.addInitScript(() => { if (!localStorage.getItem("orientation-test")) { localStorage.setItem("cuber_vision.camera.mirrored", "true"); localStorage.setItem("orientation-test", "true"); } });
  await setup(page);
  const streamId = await page.locator("video").evaluate((video: HTMLVideoElement) => (video.srcObject as MediaStream).id);
  await page.getByText("Camera & tracking controls", { exact: true }).click();
  await expect(page.getByRole("checkbox", { name: "Mirror preview" })).toBeChecked();
  await page.getByText("Camera & tracking controls", { exact: true }).click();
  await page.getByText("Numeric sensor editing", { exact: true }).click();
  for (const horizontal of [false, true]) for (const vertical of [false, true]) {
    await page.getByText("Camera & tracking controls", { exact: true }).click();
    await page.getByRole("checkbox", { name: "Mirror preview" }).setChecked(horizontal);
    await page.getByRole("checkbox", { name: "Flip vertically" }).setChecked(vertical);
    await page.getByText("Camera & tracking controls", { exact: true }).click();
    await expect.poll(() => page.locator("canvas").evaluate((canvas: HTMLCanvasElement, orientation) => {
      const x = Math.round((orientation.horizontal ? 0.76 : 0.24) * canvas.width);
      const y = Math.round((orientation.vertical ? 0.2 : 0.8) * canvas.height);
      return canvas.getContext("2d")!.getImageData(x, y, 1, 1).data[3];
    }, { horizontal, vertical })).toBeGreaterThan(0);
    await page.getByRole("button", { name: "Reset sensor regions" }).click();
    const region = page.locator('[data-sensor="left"]'), video = await page.locator("video").boundingBox(), bounds = await region.boundingBox();
    expect((bounds!.x - video!.x) / video!.width).toBeCloseTo(horizontal ? 0.6 : 0.08, 2);
    expect((bounds!.y - video!.y) / video!.height).toBeCloseTo(vertical ? 0.1 : 0.55, 2);
    const handle = page.getByRole("button", { name: "Resize left sensor by dragging; numeric controls below" });
    const box = await handle.boundingBox();
    await page.mouse.move(box!.x + 20, box!.y + 20); await page.mouse.down(); await page.mouse.move(box!.x + 30, box!.y + 30); await page.mouse.up();
    expect(Number(await page.getByRole("spinbutton", { name: "left sensor width percent" }).inputValue())).toBeGreaterThan(32);
    expect(Number(await page.getByRole("spinbutton", { name: "left sensor height percent" }).inputValue())).toBeGreaterThan(35);
  }
  await page.getByRole("button", { name: "Expand camera", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Camera workspace" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Exit expanded view" })).toBeInViewport();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.getByRole("button", { name: "Cancel calibration" }).click();
  await expect(page.getByRole("region", { name: "Timer", exact: true })).toBeVisible();
  expect(await page.locator("video").evaluate((video: HTMLVideoElement) => (video.srcObject as MediaStream).id)).toBe(streamId);
  expect(await page.evaluate(() => (window as unknown as { workerCount: number }).workerCount)).toBe(1);
  await page.reload();
  await expect(page.getByRole("checkbox", { name: "Mirror preview" })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "Flip vertically" })).toBeChecked();
});

test("blocked audio leaves visual preparation usable and cancellation clears pending capture", async ({ page }) => {
  await page.addInitScript(() => { Object.defineProperty(window, "AudioContext", { value: undefined }); });
  await setup(page);
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await page.getByRole("checkbox", { name: "Audible cues" }).click();
  await expect(page.getByText("Audio unavailable. Follow the on-screen prompts.")).toBeVisible();
  await page.getByRole("button", { name: "Capture reference", exact: true }).click();
  await expect(page.getByRole("status", { name: "Camera capture prompt" })).toContainText("Get ready");
  await page.getByRole("button", { name: "Cancel capture", exact: true }).click();
  await expect(page.getByRole("status", { name: "Camera capture prompt" })).toHaveCount(0);
  await page.getByRole("button", { name: "Cancel calibration", exact: true }).click();
  await expect(page.getByRole("button", { name: "Calibrate sensors" })).toBeVisible();
});

test("live sensor states follow source regions through flips and resizing without restarting inference", async ({ page }) => {
  await syntheticCamera(page);
  await tracking(page);
  await page.addInitScript(profile => localStorage.setItem("cuber_vision.calibration.v1", JSON.stringify(profile)), contactProfile());
  await page.goto("/");
  await page.getByLabel("Detection mode").selectOption("precision");
  await page.getByRole("button", { name: "Enable camera" }).click();
  await page.getByRole("button", { name: "Enable tracking" }).click();
  const left = page.locator('[data-sensor="left"]');
  await expect(left).toHaveAttribute("data-state", "contact");
  await page.getByText("Estimated contact diagnostics").click();
  await expect(page.getByText(/raw contact/).first()).toBeVisible();
  await page.getByLabel("Show landmarks").uncheck();
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    for (const mirror of [false, true]) for (const flip of [false, true]) {
      await page.getByLabel("Mirror preview").setChecked(mirror);
      await page.getByLabel("Flip vertically").setChecked(flip);
      const video = (await page.locator("video").boundingBox())!;
      const region = (await left.boundingBox())!;
      expect(Math.abs(region.x - video.x - video.width * (mirror ? 0.6 : 0.08))).toBeLessThan(2);
      expect(Math.abs(region.y - video.y - video.height * (flip ? 0.1 : 0.55))).toBeLessThan(2);
      await expect(left).toHaveAttribute("data-state", "contact");
    }
  }
  expect(await page.evaluate(() => Reflect.get(window, "workerCount"))).toBe(1);
  await page.getByRole("button", { name: "Stop tracking" }).click();
  await expect(left).toHaveAttribute("data-state", "unknown");
  await page.getByRole("button", { name: "Enable tracking" }).click();
  await expect(left).toHaveAttribute("data-state", "contact");
  await page.getByLabel("Camera device").selectOption("camera-b");
  await expect(page.getByText(/Camera configuration differs/)).toBeVisible();
  await expect(left).toHaveAttribute("data-state", "unknown");
});

test("standard live setup, presets and precision switching preserve the worker and separate storage", async ({ page }) => {
  await syntheticCamera(page);
  await tracking(page, 0.15);
  await page.goto("/");
  const mode = page.getByLabel("Detection mode");
  await expect(mode).toHaveValue("standard");
  await page.getByRole("button", { name: "Enable camera" }).click();
  await page.getByRole("button", { name: "Enable tracking" }).click();
  const status = page.getByRole("status", { name: "Sensor test" });
  await expect(status).toHaveText("Both sensors active");
  await page.getByText("Set up sensors", { exact: true }).click();
  await page.getByText("Numeric sensor editing", { exact: true }).click();
  await page.getByLabel("left sensor horizontal percent").fill("10");
  await page.getByLabel("Sensitivity").selectOption("deliberate");
  await expect(status).toHaveText("Both sensors active");
  await page.getByText("Virtual sensor diagnostics").click();
  await expect(page.getByText(/Mode · standard deliberate/)).toBeVisible();
  await page.evaluate(() => { Reflect.set(window, "releaseFrames", 1); });
  await expect(page.getByText(/left released · Moved away/).first()).toBeVisible();
  await page.getByText("Save sensors", { exact: true }).click();
  expect(await page.evaluate(() => localStorage.getItem("cuber_vision.calibration.v1"))).toBeNull();
  await mode.selectOption("precision");
  await expect(page.getByText("No saved calibration.")).toBeVisible();
  await mode.selectOption("standard");
  await page.getByText("Virtual sensor diagnostics").click();
  await expect(page.getByText(/Insufficient palm area/).first()).toBeVisible();
  await page.evaluate(() => { Reflect.set(window, "releaseFrames", 0); });
  await expect(status).toHaveText("Both sensors active");
  expect(await page.evaluate(() => Reflect.get(window, "workerCount"))).toBe(1);
  await page.reload();
  await page.getByRole("button", { name: "Enable camera" }).click();
  await expect(page.getByLabel("Sensitivity")).toHaveValue("deliberate");
  await expect(page.locator('[data-sensor="left"]')).toHaveAttribute("style", /left: 10%/);
  await page.getByText("Reset sensitivity", { exact: true }).click();
  await expect(page.getByLabel("Sensitivity")).toHaveValue("balanced");
});

test("local trials, area overlay and independent tuning use the same worker", async ({ page }) => {
  await syntheticCamera(page);
  await tracking(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Enable camera" }).click();
  await page.getByRole("button", { name: "Enable tracking" }).click();
  await page.getByText("Placement and motion", { exact: true }).click();
  await page.getByLabel("Minimum palm area").selectOption("0.95");
  await page.getByLabel("Settling tolerance").selectOption("0.12");
  await page.getByLabel("Show palm polygons").check();
  await expect(page.locator("polygon[points]").first()).toBeVisible();
  await page.getByText("Record or replay a trial").click();
  await page.getByText("Start trial", { exact: true }).click();
  await expect(page.getByText(/Starting in/)).toBeVisible();
  await expect(page.getByText(/Recording · local/)).toBeVisible();
  await expect(page.getByText("Both sensors active", { exact: true })).toBeVisible();
  await page.getByText("Stop trial", { exact: true }).click();
  const download = page.waitForEvent("download");
  await page.getByText("Export JSON").click();
  const file = await download;
  await page.getByLabel("Replay local JSON").setInputFiles(await file.path());
  await expect(page.getByText(/resting · left · 0 changed samples/)).toBeVisible();
  expect(await page.evaluate(() => Reflect.get(window, "workerCount"))).toBe(1);
});
