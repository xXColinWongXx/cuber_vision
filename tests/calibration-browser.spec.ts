import { openSettings } from "./support/settings";
import { expect, test, type Page } from "@playwright/test";
import { syntheticCamera } from "./support/synthetic-camera";
import { calibrationObservation, contactProfile, flatReference } from "./support/calibration-observations";

async function tracking(page: Page, reach = 0.1, immediate = false, delay = 0) {
  const hands = calibrationObservation(1, 100).hands;
  await page.route("**/vision/hand-tracking.worker.js", (route) => route.fulfill({ contentType: "text/javascript", body: `
    let movementStart;
    self.onmessage = ({data}) => {
      if (data.type === "initialize") setTimeout(() => self.postMessage({type:"ready"}), ${delay});
      if (data.type === "frame") {
        data.bitmap.close();
        const hands = ${JSON.stringify(hands)};
        if (data.releaseFrame) movementStart ??= data.timestampMs;
        const shift = data.pose === "hover" ? 0.06 : data.releaseFrame ? ${immediate} ? ${reach} : Math.min(${reach}, (data.timestampMs - movementStart) * 0.00025) : 0;
        for (const hand of hands) for (const point of hand.landmarks) point.y -= shift;
        if (data.pose === "hidden") hands.length = 0;
        if (data.pose === "same") hands[1].landmarks = hands[0].landmarks;
        if (data.pose === "palms-up") {
          for (const hand of hands) {
            for (const point of hand.worldLandmarks) point.x *= -1;
            for (const point of hand.landmarks) point.x = 2 * hand.landmarks[0].x - point.x;
          }
        }
        if (data.pose === "tilt") {
          for (const point of hands[1].worldLandmarks) [point.y, point.z] = [-point.z, point.y];
        }
        self.postMessage({type:"result",id:data.id,inferenceDurationMs:4,result:{landmarks:hands.map(h=>h.landmarks),worldLandmarks:hands.map(h=>h.worldLandmarks),handedness:hands.map(h=>h.handedness),handednesses:[]}});
      }
    };` }));
  await page.addInitScript(() => {
    const original = window.Worker;
    Object.assign(window, { releaseFrames: 0, workerCount: 0 });
    window.Worker = class extends original {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        if (!String(url).includes("hand-tracking.worker.js")) return;
        (window as unknown as { workerCount: number }).workerCount++;
        const send = this.postMessage.bind(this);
        this.postMessage = (message: { type?: string; releaseFrame?: number; pose?: string }, options?: Transferable[] | StructuredSerializeOptions) => {
          const state = window as unknown as { releaseFrames: number };
          if (message.type === "frame") message.pose = Reflect.get(window, "pose");
          if (message.type === "frame" && state.releaseFrames) message.releaseFrame = state.releaseFrames++;
          send(message, Array.isArray(options) ? options : options?.transfer ?? []);
        };
      }
    };
  });
}
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

async function verify(page: Page, hide = false) {
  await button(page, "Capture flat hands").click();
  await button(page, "Test timing").click();
  const prompt = page.getByLabel("Setup prompt");
  await expect(prompt).toContainText("Lift either hand", { timeout: 7000 });
  await page.evaluate(() => Reflect.set(window, "releaseFrames", 1));
  await expect(prompt).toContainText("Return both hands flat");
  await page.evaluate(() => Reflect.set(window, "releaseFrames", 0));
  await expect(prompt).toContainText("Timing test passed");
  if (hide) await page.evaluate(() => Reflect.set(window, "pose", "hidden"));
  await button(page, "Save and begin solving").click();
}

async function configure(page: Page, hide = false) {
  if (!await button(page, "Exit setup").isVisible()) await button(page, "Set up camera timing").click();
  await button(page, "Position sensors").click();
  await button(page, "Continue").click();
  await verify(page, hide);
}

async function setup(page: Page, dimensions: { width?: number; height?: number } = {}, existing = false) {
  await syntheticCamera(page, dimensions);
  await tracking(page);
  await page.goto("/");
  await openSettings(page);
  await page.getByLabel("Detection mode").selectOption("precision");
  await page.getByRole("button", { name: "Enable camera" }).click();
  await expect(page.getByText("Tracking on", { exact: true })).toBeVisible();
  await expect(page.getByRole("status", { name: "Tracking status" })).toHaveText("Hand tracking active.");
  await button(page, "Set up camera timing").click();
  if (existing) {
    await expect(button(page, "Capture flat hands")).toBeVisible();
    await button(page, "Back").click();
  }
  await button(page, "Position sensors").click();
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
  await page.getByRole("button", { name: "Exit setup" }).click();
  await expect(page.getByText(/^Left sensor/)).toHaveCount(0);
});

test("overlapping Precision references preserve prior summaries across reload, reflection and replacement", async ({ page }) => {
  test.setTimeout(60_000);
  await page.addInitScript(profile => {
    if (!localStorage.getItem("cuber_vision.calibration.v1")) localStorage.setItem("cuber_vision.calibration.v1", JSON.stringify(profile));
  }, contactProfile());
  await setup(page, {}, true);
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
  await expect(button(page, "Continue to flat hands")).toBeDisabled();
  await expect(page.getByText(/Left sensor unavailable.*overlap/)).toBeVisible();
  await button(page, "Exit setup").click();
  await page.evaluate(() => Reflect.set(window, "releaseFrames", 0));
  await expect(page.locator('[data-sensor="left"]')).toHaveAttribute("data-state", "contact");
  const raw = await page.evaluate(() => localStorage.getItem("cuber_vision.calibration.v1"));
  expect(JSON.parse(raw!)).toEqual(contactProfile());
  expect(raw!.length).toBeLessThan(20_000);
  expect(raw).not.toContain("landmarks");
  expect(raw).not.toContain("anchors");
  await page.reload();
  await openSettings(page);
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
  await page.getByRole("button", { name: "Exit setup" }).click();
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
  await page.getByRole("button", { name: "Exit setup", exact: true }).click();
  await expect(button(page, "Set up camera timing")).toBeVisible();
});

test("live sensor states follow source regions through flips and resizing without restarting inference", async ({ page }) => {
  await syntheticCamera(page);
  await tracking(page);
  await page.addInitScript(profile => localStorage.setItem("cuber_vision.calibration.v1", JSON.stringify(profile)), contactProfile());
  await page.goto("/");
  await openSettings(page);
  await page.getByLabel("Detection mode").selectOption("precision");
  await page.getByRole("button", { name: "Enable camera" }).click();
  await expect(page.getByText("Tracking on", { exact: true })).toBeVisible();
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
  await openSettings(page);
  const mode = page.getByLabel("Detection mode");
  await expect(mode).toHaveValue("standard");
  await page.getByRole("button", { name: "Enable camera" }).click();
  await expect(page.getByText("Tracking on", { exact: true })).toBeVisible();
  const status = page.getByRole("status", { name: "Sensor test" });
  await expect(status).toHaveText("Both sensors active");
  await page.getByLabel("Sensitivity").selectOption("deliberate");
  await page.getByText("Virtual sensor diagnostics").click();
  await expect(page.getByText(/Mode · standard deliberate/)).toBeVisible();
  await expect(page.getByText(/0\.25 palms · baseline 0\./)).toHaveCount(2);
  await page.evaluate(() => { Reflect.set(window, "releaseFrames", 1); });
  await expect(page.getByText(/left released · Moved away/).first()).toBeVisible();
  await page.evaluate(() => Reflect.set(window, "releaseFrames", 0));
  await button(page, "Set up camera timing").click();
  await button(page, "Position sensors").click();
  await page.getByText("Numeric sensor editing", { exact: true }).click();
  await page.getByLabel("left sensor horizontal percent").fill("10");
  await button(page, "Continue").click();
  await verify(page, true);
  expect(await page.evaluate(() => localStorage.getItem("cuber_vision.calibration.v1"))).toBeNull();
  await mode.selectOption("precision");
  await expect(page.getByText("No saved calibration.")).toBeVisible();
  await mode.selectOption("standard");
  await page.evaluate(() => { Reflect.set(window, "pose", ""); Reflect.set(window, "releaseFrames", 1); });
  await page.getByText("Virtual sensor diagnostics").click();
  await expect(page.getByText(/Insufficient palm area/).first()).toBeVisible();
  await page.evaluate(() => { Reflect.set(window, "releaseFrames", 0); });
  await expect(status).toHaveText("Both sensors active");
  expect(await page.evaluate(() => Reflect.get(window, "workerCount"))).toBe(1);
  await page.reload();
  await openSettings(page);
  await page.evaluate(() => Reflect.set(window, "pose", "hidden"));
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
  await openSettings(page);
  await page.getByRole("button", { name: "Enable camera" }).click();
  await expect(page.getByText("Tracking on", { exact: true })).toBeVisible();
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

test("camera starts on a real detector release sequence and stops once on fresh return", async ({ page }) => {
  await syntheticCamera(page);
  await tracking(page, 0.15, true);
  await page.goto("/");
  await openSettings(page);
  await page.getByRole("button", { name: "Enable camera" }).click();
  await expect(page.getByText("Tracking on", { exact: true })).toBeVisible();
  await configure(page);
  const status = page.getByRole("status", { name: "Timer status" });
  await expect(status).toContainText("armed");
  await page.evaluate(() => Reflect.set(window, "releaseFrames", 1));
  await expect(status).toContainText("running");
  await expect(page.locator('[data-sensor="left"]')).toHaveAttribute("data-state", "released");
  await page.evaluate(() => Reflect.set(window, "releaseFrames", 0));
  await expect(status).toContainText("stopped");
  await expect(page.getByText("1 solve", { exact: true })).toBeVisible();
  await expect(page.locator('[data-sensor="left"]')).toHaveAttribute("data-state", "active");
  await page.evaluate(() => Reflect.set(window, "releaseFrames", 1));
  await expect(page.locator('[data-sensor="left"]')).toHaveAttribute("data-state", "released");
  await page.evaluate(() => Reflect.set(window, "releaseFrames", 0));
  await expect(status).toContainText("armed");
  await page.evaluate(() => Reflect.set(window, "releaseFrames", 1));
  await expect(status).toContainText("running");
  await page.getByRole("button", { name: "Stop tracking" }).click();
  await expect(status).toContainText("interrupted");
  await expect(page.getByText("1 solve", { exact: true })).toBeVisible();
});

for (const change of ["detector", "visibility", "camera"]) test("running solve is interrupted on " + change + " change", async ({ page }) => {
  await syntheticCamera(page);
  await tracking(page, 0.15);
  await page.goto("/");
  await openSettings(page);
  await page.getByRole("button", { name: "Enable camera" }).click();
  await expect(page.getByText("Tracking on", { exact: true })).toBeVisible();
  await configure(page);
  const status = page.getByRole("status", { name: "Timer status" });
  await expect(status).toContainText("armed");
  await page.evaluate(() => Reflect.set(window, "releaseFrames", 1));
  await expect(status).toContainText("running");
  page.once("dialog", dialog => dialog.accept());
  if (change === "detector") await page.getByLabel("Detection mode").selectOption("precision");
  if (change === "camera") await page.getByLabel("Camera device").selectOption("camera-b");
  if (change === "visibility") await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(status).toContainText("interrupted");
  await expect(page.getByText("0 solves")).toBeVisible();
  await page.getByText("Reset timer").click();
  await expect(status).toContainText("idle");
});

test("live split preserves inference, overlay mapping and camera priming", async ({ page }) => {
  await syntheticCamera(page, { width: 1280, height: 720 });
  await tracking(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Set up camera timing" }).click();
  await expect(page.getByText("Tracking on", { exact: true })).toBeVisible();
  await configure(page);
  const status = page.getByRole("status", { name: "Timer status" });
  await expect(status).toContainText("priming");
  await expect.poll(() => page.getByRole("progressbar", { name: "Priming progress" }).evaluate(el => (el as HTMLProgressElement).value)).toBeGreaterThan(0);
  await expect(status).toContainText("armed");
  const divider = page.getByRole("separator", { name: "Timer and camera split" });
  const bounds = (await divider.boundingBox())!;
  await page.mouse.move(bounds.x + 10, bounds.y + 40);
  await page.mouse.down();
  await page.mouse.move(bounds.x + 130, bounds.y + 40, { steps: 6 });
  await page.mouse.up();
  expect(Number(await divider.getAttribute("aria-valuenow"))).toBeGreaterThan(35);
  await expect(status).toContainText("armed");
  await divider.dblclick();
  for (const [width, height] of [[1280, 720], [1440, 900], [1920, 1080], [390, 844]]) {
    await page.setViewportSize({ width, height });
    const video = (await page.locator("video").boundingBox())!;
    const region = (await page.locator('[data-sensor="left"]').boundingBox())!;
    expect(video.width / video.height).toBeCloseTo(16 / 9, 2);
    expect(Math.abs(region.x - video.x - video.width * 0.08)).toBeLessThan(2);
    expect(Math.abs(region.y - video.y - video.height * 0.55)).toBeLessThan(2);
    await expect.poll(() => page.locator("canvas").evaluate(c => Math.abs((c as HTMLCanvasElement).width - c.getBoundingClientRect().width * devicePixelRatio))).toBeLessThanOrEqual(1);
    await page.screenshot({ path: `.local/validation/timer-workspace/${width}.png`, fullPage: true });
    if (width > 768) expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThanOrEqual(height);
  }
  expect(await page.evaluate(() => Reflect.get(window, "workerCount"))).toBe(1);
  expect(await page.evaluate(() => Reflect.get(window, "cameraTest").calls.length)).toBe(1);
});

test("changing camera duration while priming restarts only the hold", async ({ page }) => {
  await syntheticCamera(page);
  await tracking(page);
  await page.goto("/");
  await openSettings(page);
  await page.getByText(/Priming duration ·/).click();
  const duration = page.getByLabel("Camera priming duration");
  await duration.selectOption("3000");
  await page.getByRole("button", { name: "Enable camera" }).click();
  await expect(page.getByText("Tracking on", { exact: true })).toBeVisible();
  await configure(page);
  const progress = page.getByRole("progressbar", { name: "Priming progress" });
  const value = () => progress.evaluate(el => (el as HTMLProgressElement).value);
  await expect.poll(value).toBeGreaterThan(0.2);
  await duration.selectOption("1500");
  await expect.poll(value, { timeout: 1000, intervals: [16, 32, 64] }).toBeLessThan(0.2);
  await expect(page.getByRole("status", { name: "Timer status" })).toContainText("armed");
  await expect(duration).toBeDisabled();
  await page.evaluate(() => Reflect.set(window, "releaseFrames", 1));
  await expect(page.getByRole("status", { name: "Timer status" })).toContainText("running");
  await expect(duration).toBeDisabled();
  expect(await page.evaluate(() => Reflect.get(window, "workerCount"))).toBe(1);
  expect(await page.evaluate(() => Reflect.get(window, "cameraTest").calls.length)).toBe(1);
});

test("small in-region movement drives timing independently of placement settings", async ({ page }) => {
  await syntheticCamera(page);
  await tracking(page, 0.012, true);
  await page.goto("/");
  await openSettings(page);
  const settings = page.getByText("Timing sensitivity", { exact: true });
  await settings.click();
  const movement = page.getByLabel("Start movement");
  const area = page.getByLabel("Stop palm area");
  await movement.selectOption("0.08");
  await area.selectOption("0.95");
  await page.reload();
  await openSettings(page);
  await settings.click();
  await expect(movement).toHaveValue("0.08");
  await expect(area).toHaveValue("0.95");
  await page.getByText("Reset timing sensitivity").click();
  await expect(movement).toHaveValue("0.11");
  await expect(area).toHaveValue("0.9");
  await page.getByRole("button", { name: "Enable camera" }).click();
  await expect(page.getByText("Tracking on", { exact: true })).toBeVisible();
  await configure(page);
  const status = page.getByRole("status", { name: "Timer status" });
  await expect(status).toContainText("armed");
  await expect(movement).toBeDisabled();
  await page.evaluate(() => Reflect.set(window, "releaseFrames", 1));
  await expect(status).toContainText("running");
  await expect.poll(() => page.evaluate(() => Reflect.get(window, "releaseFrames"))).toBeGreaterThan(6);
  await expect(status).toContainText("running");
  await expect(area).toBeDisabled();
  await page.evaluate(() => Reflect.set(window, "releaseFrames", 0));
  await expect(status).toContainText("stopped");
  await page.getByText("Timer diagnostics", { exact: true }).click();
  await expect(page.getByText(/Arrival candidate \d/)).toBeVisible();
  await area.selectOption("0.93");
  expect(await page.evaluate(() => Reflect.get(window, "workerCount"))).toBe(1);
});

test("flat reference survives reload and preview reflections, but camera replacement requires recapture", async ({ page }) => {
  await syntheticCamera(page);
  await tracking(page);
  const status = page.getByRole("status", { name: "Timer status" });
  const enable = async () => {
    await page.getByRole("button", { name: "Set up camera timing" }).click();
    await expect(page.getByText("Tracking on", { exact: true })).toBeVisible();
  };
  await page.goto("/");
  await enable();
  await expect(button(page, "Position sensors")).toBeVisible();
  await configure(page);
  await expect(status).toContainText("armed");
  for (const label of ["Mirror preview", "Flip vertically"]) {
    await page.getByLabel(label).click();
    await expect(status).toContainText("armed");
  }
  await page.reload();
  await openSettings(page);
  await enable();
  await expect(status).toContainText("armed");
  page.once("dialog", dialog => dialog.accept());
  await page.getByLabel("Camera device").selectOption("camera-b");
  await expect(status).toContainText("interrupted");
  await page.getByText("Reset timer").click();
  await page.getByRole("button", { name: "Enable tracking" }).click();
  await expect(page.getByText("Camera changed. Check framing, sensors and flat hands again.")).toBeVisible();
  await expect(status).toContainText("idle");
});

test("synthetic diagnostic run reports measured timing without automatically labeling hardware", async ({ page }) => {
  await syntheticCamera(page);
  await tracking(page, 0.15, true);
  await page.goto("/");
  await openSettings(page);
  await page.getByRole("button", { name: "Enable camera" }).click();
  await expect(page.getByText("Tracking on", { exact: true })).toBeVisible();
  await configure(page, true);
  await expect(page.getByText("Reconfigure camera", { exact: true })).toBeVisible();
  await page.getByText("Record or replay a trial").click();
  await page.getByLabel("Trial label").selectOption("normal solve");
  await page.getByText("Start trial", { exact: true }).click();
  await expect(page.getByText(/Recording · local/)).toBeVisible();
  await page.evaluate(() => Reflect.set(window, "pose", ""));
  const status = page.getByRole("status", { name: "Timer status" });
  await expect(status).toContainText("armed");
  await page.evaluate(() => Reflect.set(window, "releaseFrames", 1));
  await expect(status).toContainText("running");
  await page.evaluate(() => Reflect.set(window, "releaseFrames", 0));
  await expect(status).toContainText("stopped");
  await page.getByText("Stop trial", { exact: true }).click();
  await page.getByText("Recorded performance and timeline").click();
  await expect(page.getByText(/Recorded · .*armed.*running.*stopped/)).toBeVisible();
  await expect(page.getByText(/FPS negotiated .*15\.0/)).toBeVisible();
  await page.getByText("Replay with current settings").click();
  await expect(page.getByText(/Timer replay · .*stopped/)).toBeVisible();
  await expect(page.getByText("0 solves", { exact: true })).toBeVisible();
  await page.getByText("Hardware benchmark · 0 labeled trials").click();
  await page.getByText("Clear benchmark and trial").click();
  await expect(page.getByText("Start trial", { exact: true })).toBeVisible();
});

test("hands-free inspection requires a fresh placement and puzzle changes preserve tracking", async ({ page }) => {
  await syntheticCamera(page);
  await tracking(page, 0.15, true);
  await page.goto("/");
  await openSettings(page);
  await page.getByLabel("Inspection", { exact: true }).selectOption("hands-free");
  await page.getByRole("button", { name: "Enable camera" }).click();
  await expect(page.getByText("Tracking on", { exact: true })).toBeVisible();
  const stream = () => page.locator("video").evaluate((video: HTMLVideoElement) => (video.srcObject as MediaStream).id);
  const before = await stream();
  await page.getByLabel("Puzzle", { exact: true }).selectOption("222");
  await page.getByRole("button", { name: "New scramble" }).click();
  await configure(page);
  const status = page.getByLabel("Timer status");
  await expect(status).toContainText("armed");
  const lift = (value: number) => page.evaluate(n => Reflect.set(window, "releaseFrames", n), value);
  await lift(1);
  await expect(status).toContainText("Inspection · idle");
  await expect(page.locator('[data-sensor="left"]')).toHaveAttribute("data-state", "released");
  await lift(0);
  await expect(status).toContainText("Inspection · armed");
  await lift(1);
  await expect(status).toContainText("running");
  await lift(0);
  await expect(status).toContainText("stopped");
  await expect(page.getByText("1 solve", { exact: true })).toBeVisible();
  expect(await stream()).toBe(before);
  expect(await page.evaluate(() => Reflect.get(window, "workerCount"))).toBe(1);
});

for (const inspection of [false, true]) test("two camera attempts with inspection " + inspection, async ({ page }) => {
  await syntheticCamera(page);
  await tracking(page, 0.15, true);
  await page.route("**/scramble.worker.js", route => route.fulfill({ contentType: "text/javascript",
    body: 'let n = 0; onmessage = () => postMessage(["R U", "F D", "L B", "D U"][n++])' }));
  await page.goto("/");
  await openSettings(page);
  const status = page.getByLabel("Timer status");
  const clock = page.getByRole("timer");
  const progress = page.getByRole("progressbar", { name: "Priming progress" });
  const pose = (value: string) => page.evaluate(p => Reflect.set(window, "pose", p), value);
  const lift = (value: number) => page.evaluate(n => Reflect.set(window, "releaseFrames", n), value);
  await page.getByRole("button", { name: "Keyboard timing" }).click();
  if (inspection) await page.getByLabel("Inspection", { exact: true }).selectOption("manual");
  await page.getByRole("button", { name: "Enable camera" }).click();
  await expect(page.getByText("Tracking on", { exact: true })).toBeVisible();
  await configure(page);
  await expect(page.getByText("Reconfigure camera", { exact: true })).toBeVisible();
  await expect(page.getByText("Both sensors active", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Camera timing" }).click();
  await expect(page.getByLabel("Inspection", { exact: true })).toHaveValue(inspection ? "hands-free" : "off");
  await expect(status).toContainText("priming");
  await pose("tilt");
  await expect(page.getByText("Right hand", { exact: true }).locator("..")).toContainText("Flatten palm");
  await expect(status).toContainText("idle");
  await page.getByText("How to use", { exact: true }).click();
  const guide = page.getByRole("dialog", { name: "How to use" });
  await expect(guide).toContainText("one open palm down inside each sensor");
  await expect(guide).toContainText(inspection ? "lift either hand to inspect" : "lift either hand to start");
  if (!inspection) await expect(guide).not.toContainText("inspection");
  await page.getByRole("button", { name: "Got it" }).click();
  await pose("");
  for (const [index, scramble] of ["R U", "F D"].entries()) {
    await expect(page.locator("[data-scramble]")).toHaveText(scramble);
    await expect(status).toContainText("priming");
    await page.getByText("History & averages").click();
    await expect(status).toContainText(inspection ? "Inspection ready" : "armed");
    await expect(page.getByLabel("Puzzle", { exact: true })).toBeDisabled();
    if (inspection) {
      await lift(1);
      await expect(status).toContainText("Inspection · idle");
      await expect(page.locator('[data-sensor="left"]')).toHaveAttribute("data-state", "released");
      await lift(0);
      await expect(status).toContainText("Inspection · priming");
      await expect(progress).toBeVisible();
      const remaining = Number(await clock.innerText());
      await expect(status).toContainText("Inspection · armed");
      expect(Number(await clock.innerText())).toBeLessThan(remaining);
      expect(Number(await clock.innerText())).toBeGreaterThan(0);
    }
    await page.getByText("Timer diagnostics", { exact: true }).click();
    await expect(page.getByText(/Attempt · [^ ]+ · Priming elapsed/)).toBeVisible();
    await expect(page.getByText("Armed baseline · available")).toBeVisible();
    await page.getByText("Timer diagnostics", { exact: true }).click();
    await lift(1);
    await expect(status).toContainText("running");
    await pose("hidden");
    await lift(0);
    await expect(page.locator('[data-sensor="left"]')).toHaveAttribute("data-state", "unknown");
    await pose("same");
    await page.getByText("Timer diagnostics", { exact: true }).click();
    await expect(page.getByText(/Left · Ambiguous assignment/)).toBeVisible();
    await expect(status).toContainText("running");
    await pose("tilt");
    await expect(page.getByText(/Right · palm tilted or inverted/)).toBeVisible();
    await expect(status).toContainText("running");
    await page.getByText("Timer diagnostics", { exact: true }).click();
    await pose("");
    await expect(status).toContainText("Solve completed");
    await expect(page.getByText(index ? "2 solves" : "1 solve", { exact: true })).toBeVisible();
    await expect(page.locator("[data-scramble]")).toHaveText(index ? "L B" : "F D");
    await expect(page.getByText("Both sensors active", { exact: true })).toBeVisible();
    await expect(status).toContainText("stopped");
    if (!index) {
      await lift(1);
      await expect(page.locator('[data-sensor="left"]')).toHaveAttribute("data-state", "released");
      await lift(0);
    }
  }
  expect(await page.evaluate(() => Reflect.get(window, "workerCount"))).toBe(1);
  await page.getByText("History & averages").click();
  for (const [index, text] of ["R U", "F D"].entries()) {
    await page.getByText(new RegExp("^#" + (index + 1) + " ·")).click();
    await expect(page.getByText(text, { exact: true })).toBeVisible();
  }
  await expect(page.locator("small").filter({ hasText: "Saved in this browser" })).toBeVisible();
  await page.reload();
  await expect(page.getByText("2 solves", { exact: true })).toBeVisible();
  await expect(page.locator("[data-scramble]")).toHaveText("L B");
  expect(await page.evaluate(() => Reflect.get(window, "cameraTest").calls)).toHaveLength(0);
});

test.describe("guided camera workspace", () => {
  test.use({ deviceScaleFactor: 0.5 });
  test("explicit activation, isolated rehearsal, settings continuity and a hands-free solve", async ({ page }) => {
    await page.setViewportSize({ width: 1440, height: 900 });
    await syntheticCamera(page, { delayed: true, width: 1280, height: 720 });
    await tracking(page, 0.15, true, 1000);
    await page.goto("/");
    const shot = (name: string) => page.screenshot({ path: `.local/validation/workspace/${name}.png`, fullPage: true });
    const click = (name: string) => page.getByRole("button", { name, exact: true }).click();
    const status = page.getByLabel("Timer status");
    const prompt = (text: string) => expect(status).toContainText(text);
    const pose = (value: string) => page.evaluate(p => Reflect.set(window, "pose", p), value);
    const lift = (value: number) => page.evaluate(n => Reflect.set(window, "releaseFrames", n), value);
    await prompt("Set up your camera.");
    await shot("first");
    await page.getByLabel("Inspection", { exact: true }).selectOption("hands-free");
    await click("Set up camera timing");
    await prompt("Allow camera access.");
    await shot("permission");
    await page.evaluate(() => Reflect.get(window, "cameraTest").resolve(0));
    await prompt("Starting hand tracking");
    await shot("loading");
    await expect(button(page, "Position sensors")).toBeEnabled();
    await shot("setup");
    await click("Position sensors");
    await expect(button(page, "Continue")).toBeEnabled();
    await shot("editor");
    await click("Continue");
    await expect(button(page, "Capture flat hands")).toBeVisible();
    await shot("prepare");
    await click("Capture flat hands");
    const overlay = page.getByLabel("Setup prompt");
    await expect(overlay).toContainText("Get ready");
    await shot("countdown");
    await expect(overlay).toContainText("Capturing");
    await shot("sampling");
    await expect(button(page, "Test timing")).toBeVisible();
    await shot("captured");
    await click("Test timing");
    await expect(overlay).toContainText("Lift either hand");
    await shot("test-lift");
    await lift(1);
    await expect(overlay).toContainText("Return both hands flat");
    await shot("test-return");
    await lift(0);
    await expect(overlay).toContainText("Timing test passed");
    await shot("rehearsal");
    await expect(page.getByText("0 solves", { exact: true })).toBeAttached();
    await pose("hidden");
    await click("Save and begin solving");
    await expect(page.getByText("0 solves", { exact: true })).toBeVisible();
    await expect(page.getByText("Hand not visible")).toHaveCount(2);
    await shot("waiting");
    await click("Expand camera");
    await expect(page.getByRole("dialog", { name: "Camera workspace" })).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await pose("tilt");
    await expect(page.getByText("Right hand", { exact: true }).locator("..")).toContainText("Flatten palm");
    await expect(page.getByText("Left hand", { exact: true }).locator("..")).toContainText("Ready");
    await expect(page.locator('[data-sensor="right"]')).toHaveAttribute("data-ready", "false");
    await expect(page.locator('[data-sensor="left"]')).toHaveAttribute("data-ready", "true");
    await shot("invalid");
    await click("How to use");
    await shot("help");
    await page.keyboard.press("Escape");
    await openSettings(page);
    const panel = page.getByRole("region", { name: "Settings", exact: true });
    await expect(panel).toBeFocused();
    await shot("settings");
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    await expect(page.getByRole("button", { name: "Settings", exact: true })).toBeFocused();
    await pose("");
    await prompt("Hold to prepare inspection.");
    await shot("priming");
    await prompt("Lift either hand to begin inspection.");
    await shot("ready");
    await openSettings(page);
    await page.getByText("Record or replay a trial").click();
    await expect(page.getByRole("button", { name: "Start trial" })).toBeDisabled();
    await click("Close settings");
    await prompt("Lift either hand to begin inspection.");
    await lift(1);
    await prompt("Inspect the cube.");
    await shot("inspection");
    await lift(0);
    await prompt("Hold your hands still.");
    await shot("second-hold");
    await prompt("Lift either hand to start.");
    await shot("armed");
    await lift(1);
    await prompt("Return both hands flat to stop.");
    await shot("running");
    await lift(0);
    await prompt("Solve completed");
    await shot("finished");
    await page.getByText("History & averages").click();
    await expect(page.getByText("1 solve", { exact: true })).toBeVisible();
    await shot("history");
    expect(await page.evaluate(() => Reflect.get(window, "workerCount"))).toBe(1);
    expect(await page.evaluate(() => Reflect.get(window, "cameraTest").calls.length)).toBe(1);
    await click("Turn camera off");
    await shot("disabled");
  });
});

test.describe("setup recovery", () => {
  test.use({ deviceScaleFactor: 0.5 });

  test("geometry, back navigation, failed capture, rejected lift and rejected return preserve the last verified setup", async ({ page }) => {
    test.setTimeout(75000);
    await syntheticCamera(page, { width: 1280, height: 720 });
    await tracking(page, 0.15, true);
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto("/");
    const shot = (name: string) => page.screenshot({ path: `.local/validation/workspace/${name}.png`, fullPage: true });
    const click = (name: string) => button(page, name).click();
    const pose = (value: string) => page.evaluate(p => Reflect.set(window, "pose", p), value);
    const lift = (value: number) => page.evaluate(n => Reflect.set(window, "releaseFrames", n), value);
    const stored = () => page.evaluate(() => [localStorage.getItem("cuber_vision.flat.v1"), localStorage.getItem("cuber_vision.sensors.v1")]);
    await click("Set up camera timing");
    await configure(page, true);
    const original = await stored();
    expect(JSON.parse(original[0]!)).toMatchObject({ verified: true });
    await click("Reconfigure camera");
    await pose("");
    await click("Position sensors");
    await page.getByText("Numeric sensor editing").click();
    const width = page.getByLabel("left sensor width percent");
    await width.fill("65");
    await expect(width).toHaveValue("32");
    await expect(button(page, "Continue")).toBeDisabled();
    await width.fill("12");
    await expect(page.locator("#camera-panel").getByText("Move inside sensor").first()).toBeVisible();
    await expect(button(page, "Continue")).toBeDisabled();
    await width.fill("30");
    await click("Continue");
    await click("Back");
    await expect(button(page, "Continue")).toBeEnabled();
    await click("Continue");
    await pose("hidden");
    await click("Capture flat hands");
    const overlay = page.getByLabel("Setup prompt");
    await expect(overlay).toContainText("Waiting for both palms");
    await shot("missing");
    await expect(button(page, "Retry capture")).toBeVisible({ timeout: 18000 });
    await expect(page.locator("#camera-panel").getByRole("alert")).toContainText("visible");
    await shot("failed-capture");
    expect(await stored()).toEqual(original);
    await click("Retry capture");
    await expect(overlay).toContainText("Get ready");
    await shot("retry");
    await pose("");
    await click("Test timing");
    await expect(overlay).toContainText("Lift either hand");
    await pose("hidden");
    await expect(button(page, "Retry test")).toBeVisible();
    await shot("failed-start");
    await pose("");
    await click("Retry test");
    await expect(overlay).toContainText("Lift either hand");
    await lift(1);
    await expect(overlay).toContainText("Return both hands");
    await pose("tilt");
    await lift(0);
    await expect(page.locator("#camera-panel").getByText("Flatten palm", { exact: true }).first()).toBeVisible();
    await expect(button(page, "Retry test")).toBeVisible({ timeout: 18000 });
    await expect(page.locator("#camera-panel").getByRole("alert")).toContainText("Flatten");
    await shot("failed-stop");
    expect(await stored()).toEqual(original);
    await click("Exit setup");
    await expect(page.getByText("Timing verified")).toBeVisible();
    await expect(page.getByText("0 solves", { exact: true })).toBeVisible();
    expect(await page.evaluate(() => Reflect.get(window, "workerCount"))).toBe(1);
  });

  test("an older compatible reference requires just a timing test and geometry changes invalidate it", async ({ page }) => {
    await syntheticCamera(page);
    await tracking(page, 0.15, true);
    await page.goto("/");
    await page.evaluate(({ camera, reference }) => localStorage.setItem("cuber_vision.flat.v1", JSON.stringify({ camera, reference })),
      { camera: contactProfile().camera, reference: flatReference });
    await button(page, "Set up camera timing").click();
    await expect(button(page, "Test timing")).toBeVisible();
    await expect(button(page, "Save and begin solving")).toHaveCount(0);
    await button(page, "Test timing").click();
    await expect(page.getByLabel("Setup prompt")).toContainText("Lift either hand");
    await page.evaluate(() => Reflect.set(window, "releaseFrames", 1));
    await expect(page.getByLabel("Setup prompt")).toContainText("Return both hands");
    await page.evaluate(() => Reflect.set(window, "releaseFrames", 0));
    await button(page, "Save and begin solving").click();
    await expect(page.getByText("Timing verified")).toBeVisible();
    await page.evaluate(() => {
      const settings = JSON.parse(localStorage.getItem("cuber_vision.sensors.v1")!);
      settings.setup.regions.left.x = 0.1;
      localStorage.setItem("cuber_vision.sensors.v1", JSON.stringify(settings));
    });
    await page.reload();
    await button(page, "Set up camera timing").click();
    await expect(page.getByText(/Sensor placement or calibration changed/).last()).toBeVisible();
    await expect(button(page, "Position sensors")).toBeEnabled();
    await expect(button(page, "Test timing")).toHaveCount(0);
  });

  for (const [width, height] of [[1280, 720], [1440, 900], [1920, 1080], [390, 844], [320, 800]]) {
    test(`guided stages fit at ${width}x${height}`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await syntheticCamera(page, { width: 1280, height: 720 });
      await tracking(page, 0.15, true);
      await page.goto("/");
      await button(page, "Set up camera timing").click();
      for (const name of ["Position sensors", "Continue", "Capture flat hands", "Test timing", "Save and begin solving"]) {
        if (name === "Save and begin solving") {
          await expect(page.getByLabel("Setup prompt")).toContainText("Lift either hand");
          await page.evaluate(() => Reflect.set(window, "releaseFrames", 1));
          await expect(page.getByLabel("Setup prompt")).toContainText("Return both hands");
          await page.evaluate(() => Reflect.set(window, "releaseFrames", 0));
        }
        const action = button(page, name);
        await expect(action).toBeEnabled({ timeout: name === "Test timing" ? 10000 : 5000 });
        await expect(page.getByLabel("Setup progress")).toBeVisible();
        expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
        if (width > 960) {
          await expect(action).toBeInViewport({ ratio: 1 });
          await expect(page.locator("video")).toBeInViewport({ ratio: 1 });
          expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeLessThanOrEqual(height);
        }
        await page.screenshot({ path: `.local/validation/workspace/${width}-${name}.png`, fullPage: true });
        await action.click();
      }
      await expect(page.getByLabel("Timer status")).toContainText("armed");
      await expect(page.getByText("0 solves", { exact: true })).toBeVisible();
      if (width === 1280) {
        await expect(page.locator("small").filter({ hasText: "Saved in this browser" })).toBeVisible();
        await page.reload();
        await expect(page.getByText("0 solves", { exact: true })).toBeVisible();
        await expect(page.getByLabel("Timer status")).toContainText("idle");
      }
    });
  }
});

test("Precision validates rest, hover and release before saving a verified setup", async ({ page }) => {
  test.setTimeout(60000);
  await setup(page);
  await button(page, "Continue").click();
  await page.getByLabel("Capture duration").selectOption("1500");
  await page.getByLabel("Preparation delay").selectOption("3000");
  for (const kind of ["rest", "hover", "release"]) {
    await page.evaluate(k => Reflect.set(window, "pose", k), kind);
    await button(page, "Capture reference").click();
    const overlay = page.getByLabel("Camera capture prompt");
    if (kind === "release") {
      await expect(overlay).toContainText("MOVE NOW", { timeout: 8000 });
      await page.screenshot({ path: ".local/validation/workspace/move.png" });
      await page.evaluate(() => Reflect.set(window, "releaseFrames", 1));
    }
    await expect(overlay).toContainText("Reference captured", { timeout: 10000 });
    await button(page, "Continue").click();
  }
  await page.evaluate(() => Reflect.set(window, "releaseFrames", 0));
  await button(page, "Continue to flat hands").click();
  await expect(page.evaluate(() => localStorage.getItem("cuber_vision.calibration.v1"))).resolves.toBeNull();
  await verify(page);
  await expect(page.getByLabel("Timer status")).toContainText("armed");
  const raw = await page.evaluate(() => localStorage.getItem("cuber_vision.calibration.v1"));
  expect(raw).toBeTruthy();
  expect(raw).not.toContain("landmarks");
  expect(raw).not.toContain("anchors");
  await page.reload();
  await button(page, "Set up camera timing").click();
  await expect(page.getByLabel("Timer status")).toContainText("armed");
  await expect(page.getByText("0 solves", { exact: true })).toBeVisible();
});

test("guided diagnostics copy derived measurements without camera or account data", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  await syntheticCamera(page);
  await tracking(page);
  await page.goto("/");
  await button(page, "Set up camera timing").click();
  await button(page, "Position sensors").click();
  await button(page, "Continue").click();
  await page.getByText("Virtual sensor diagnostics").click();
  await expect(page.getByText(/Index · pass/).first()).toBeVisible();
  await page.screenshot({ path: ".local/validation/workspace/sensor-diagnostics.png", fullPage: true });
  await button(page, "Freeze in 3 seconds").click();
  await expect(button(page, "Resume live readings")).toBeVisible();
  await page.evaluate(() => Reflect.set(window, "pose", "hidden"));
  await button(page, "Capture flat hands").click();
  await expect(page.getByLabel("Setup prompt")).toContainText("Get ready");
  await button(page, "Copy diagnostic snapshot").click();
  await expect(page.getByText("Snapshot copied")).toBeVisible();
  const data = await page.evaluate(() => navigator.clipboard.readText());
  expect(data).not.toMatch(/landmark|deviceId|password|email|account|video|polygon|token/i);
  const snapshot = JSON.parse(data);
  expect(snapshot.diagnosis.stage).toBe("capture");
  expect(snapshot.diagnosis.left.fingers).toHaveLength(4);
  expect(snapshot.diagnosis.left).toMatchObject({ space: "world", label: "Right", facing: 1, normal: [0, 0, -1] });
  expect(snapshot.diagnosis.right).toMatchObject({ space: "world", label: "Left", facing: 1, normal: [0, 0, 1] });
  expect(snapshot.diagnosis.convention).toContain("Left +Z or Right -Z");
  expect(snapshot.diagnosis.right.minimumPercent).toBe(90);
  expect(snapshot.thresholds.anatomy.fingers).toBe(3);
  expect(snapshot.transition.phase).toBe("idle");
});

test("an inverted saved reference requires recapture and upside-down hands get specific guidance", async ({ page }) => {
  await syntheticCamera(page);
  await tracking(page, 0.15, true);
  await page.goto("/");
  await page.evaluate(({ camera, reference }) => {
    for (const hand of [reference.left, reference.right]) hand.normal[2] *= -1;
    localStorage.setItem("cuber_vision.flat.v1", JSON.stringify({ camera, reference, verified: true, profile: "standard" }));
    Reflect.set(window, "pose", "palms-up");
  }, { camera: contactProfile().camera, reference: flatReference });
  await button(page, "Set up camera timing").click();
  await expect(page.getByText(/Recapture with palms down/).last()).toBeVisible();
  await button(page, "Position sensors").click();
  await button(page, "Continue").click();
  await button(page, "Capture flat hands").click();
  await expect(page.locator("#camera-panel").getByText("Turn palm down", { exact: true }).first()).toBeVisible();
  await expect(page.getByText("Left sensor · Turn palm down.", { exact: true })).toBeVisible();
  await expect(button(page, "Test timing")).toHaveCount(0);
  await page.evaluate(() => Reflect.set(window, "pose", ""));
  await button(page, "Test timing").click();
  await expect(page.getByLabel("Setup prompt")).toContainText("Lift either hand");
  await page.evaluate(() => Reflect.set(window, "releaseFrames", 1));
  await expect(page.getByLabel("Setup prompt")).toContainText("Return both hands");
  await page.evaluate(() => Reflect.set(window, "releaseFrames", 0));
  await button(page, "Save and begin solving").click();
  await expect(page.getByText("0 solves", { exact: true })).toBeVisible();
});
