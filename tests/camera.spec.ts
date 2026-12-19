import { openSettings } from "./support/settings";
import { expect, test, type Page } from "@playwright/test";

import { syntheticCamera, type CameraTestWindow } from "./support/synthetic-camera";

const mockState = (page: Page) => page.evaluate(() => {
  const { calls, stops } = (window as unknown as CameraTestWindow).cameraTest;
  return { calls, stops };
});

test("explicit activation renders synthetic video and actual negotiated settings, then cleans up", async ({ page }) => {
  const external: string[] = [];
  page.on("request", (request) => { if (new URL(request.url()).origin !== "http://127.0.0.1:3100") external.push(request.url()); });
  await syntheticCamera(page);
  await page.goto("/");
  await openSettings(page);
  expect((await mockState(page)).calls).toEqual([]);
  const viewport = page.locator("video").locator("..");
  await page.getByRole("button", { name: "Enable camera" }).click();
  await expect(page.locator("video")).toBeVisible();
  await expect(page.getByText("Negotiated: 640 × 480 · 15 fps")).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Camera device" })).toHaveValue("camera-a");
  expect((await mockState(page)).calls[0].audio).toBe(false);
  const activeBounds = await viewport.boundingBox();
  await page.getByRole("button", { name: "Turn camera off" }).click();
  await expect(page.locator("video")).toHaveJSProperty("srcObject", null);
  expect(await viewport.boundingBox()).toEqual(activeBounds);
  expect((await mockState(page)).stops).toBe(1);
  expect(external).toEqual([]);
});

for (const [error, message] of [
  ["NotAllowedError", "Camera access denied"],
  ["NotFoundError", "No matching camera found"],
  ["NotReadableError", "Camera could not start"],
]) {
  test(`${error} is recoverable through explicit retry`, async ({ page }) => {
    await syntheticCamera(page, { error });
    await page.goto("/");
    await page.getByRole("button", { name: "Set up camera timing" }).click();
    await expect(page.getByRole("status", { name: "Camera status" })).toContainText(message);
    expect((await mockState(page)).calls).toHaveLength(1);
    await page.getByRole("button", { name: "Retry camera" }).click();
    await expect(page.locator("video")).toBeVisible();
    await page.getByRole("button", { name: "Turn camera off" }).click();
  });
}

test("cancel abandons a permission request and stops the late stream", async ({ page }) => {
  await syntheticCamera(page, { delayed: true });
  await page.goto("/");
  await page.getByRole("button", { name: "Set up camera timing" }).click();
  await expect(page.getByRole("status", { name: "Camera status" })).toContainText("Requesting camera access");
  await page.getByRole("button", { name: "Cancel request" }).click();
  await page.evaluate(() => (window as unknown as CameraTestWindow).cameraTest.resolve(0));
  await expect.poll(async () => (await mockState(page)).stops).toBe(1);
  await expect(page.getByRole("button", { name: "Set up camera timing" })).toBeVisible();
  await expect(page.locator("video")).toHaveJSProperty("srcObject", null);
});

test("switches devices and handles track termination", async ({ page }) => {
  await syntheticCamera(page);
  await page.goto("/");
  await openSettings(page);
  await page.getByRole("button", { name: "Enable camera" }).click();
  await expect(page.locator("video")).toBeVisible();
  await page.getByRole("combobox", { name: "Camera device" }).selectOption("camera-b");
  await expect(page.locator("video")).toBeVisible();
  const state = await mockState(page);
  expect(state.stops).toBe(1);
  expect(state.calls[1].video).toMatchObject({ deviceId: { exact: "camera-b" } });
  await page.evaluate(() => (window as unknown as CameraTestWindow).cameraTest.end());
  await expect(page.getByRole("status", { name: "Camera status" })).toContainText("Camera disconnected");
  await expect(page.locator("video")).toHaveJSProperty("srcObject", null);
  expect((await mockState(page)).stops).toBe(2);
});

test("page hiding stops capture and does not automatically restart", async ({ page }) => {
  await syntheticCamera(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Set up camera timing" }).click();
  await expect(page.locator("video")).toBeVisible();
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(page.locator("video")).toHaveJSProperty("srcObject", null);
  expect((await mockState(page)).stops).toBe(1);
  await page.evaluate(() => {
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await expect(page.getByRole("button", { name: "Set up camera timing" })).toBeVisible();
  expect((await mockState(page)).calls).toHaveLength(1);
});

test("playback errors release the stream and offer retry", async ({ page }) => {
  await syntheticCamera(page, { playbackError: true });
  await page.goto("/");
  await page.getByRole("button", { name: "Set up camera timing" }).click();
  await expect(page.getByRole("status", { name: "Camera status" })).toContainText("Camera preview could not play");
  await expect(page.getByRole("button", { name: "Retry camera" })).toBeVisible();
  expect((await mockState(page)).stops).toBe(1);
});

test("playback-time fallback renders preview on a narrow viewport", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  await syntheticCamera(page, { fallback: true });
  await page.goto("/");
  await openSettings(page);
  await page.getByRole("button", { name: "Enable camera" }).click();
  await expect(page.locator("video")).toBeVisible();
  await expect(page.getByRole("combobox", { name: "Camera device" })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  await page.getByRole("button", { name: "Turn camera off" }).click();
});


test("mirror preference persists without restarting capture", async ({ page }) => {
  await syntheticCamera(page);
  await page.goto("/");
  const mirror = page.getByRole("checkbox", { name: "Mirror preview" });
  await expect(mirror).not.toBeChecked();
  await page.getByRole("button", { name: "Set up camera timing" }).click();
  await expect(page.locator("video")).toBeVisible();
  await mirror.check();
  await expect(page.locator("video")).toHaveCSS("transform", "matrix(-1, 0, 0, 1, 0, 0)");
  expect((await mockState(page)).calls).toHaveLength(1);
  expect((await mockState(page)).stops).toBe(0);
  await page.getByRole("button", { name: "Turn camera off" }).click();
  await expect(mirror).toBeChecked();
  await page.getByRole("button", { name: "Set up camera timing" }).click();
  await expect(page.locator("video")).toBeVisible();
  await expect(mirror).toBeChecked();
  await page.reload();
  await expect(mirror).toBeChecked();
  expect((await mockState(page)).calls).toHaveLength(0);
  await mirror.uncheck();
  await page.reload();
  await expect(mirror).not.toBeChecked();
});

test("mirror remains usable when browser storage is restricted", async ({ page }) => {
  await page.addInitScript(() => {
    Object.defineProperty(window, "localStorage", { get: () => { throw new DOMException("Restricted", "SecurityError"); } });
  });
  await syntheticCamera(page);
  await page.goto("/");
  const mirror = page.getByRole("checkbox", { name: "Mirror preview" });
  await expect(mirror).not.toBeChecked();
  await mirror.check();
  await expect(mirror).toBeChecked();
  await page.getByRole("button", { name: "Set up camera timing" }).click();
  await expect(page.locator("video")).toBeVisible();
  await expect(page.locator("video")).toHaveCSS("transform", "matrix(-1, 0, 0, 1, 0, 0)");
  await page.getByRole("button", { name: "Turn camera off" }).click();
});

for (const [width, height] of [[1280, 720], [640, 480], [480, 640]]) {
  test(`preview preserves the full ${width} by ${height} source frame`, async ({ page }) => {
    await syntheticCamera(page, { width, height, reportedWidth: 1280, reportedHeight: 720 });
    await page.goto("/");
    await page.getByRole("button", { name: "Set up camera timing" }).click();
    const video = page.locator("video");
    await expect(video).toBeVisible();
    await expect.poll(async () => {
      const box = await video.boundingBox();
      return box ? box.width / box.height : 0;
    }).toBeCloseTo(width / height, 2);
    await expect(video).toHaveCSS("object-fit", "contain");
    await page.getByRole("button", { name: "Turn camera off" }).click();
  });
}

test("requesting more resolution is opt-in and negotiated values remain independent", async ({ page }) => {
  await syntheticCamera(page);
  await page.goto("/");
  await openSettings(page);
  await page.getByLabel("Camera request").selectOption("1080p · 30 fps");
  expect((await mockState(page)).calls).toHaveLength(0);
  await page.getByRole("button", { name: "Enable camera" }).click();
  await expect(page.getByText("Negotiated: 640 × 480 · 15 fps")).toBeVisible();
  expect((await mockState(page)).calls).toEqual([{ audio: false, video: {
    width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 },
  } }]);
});
