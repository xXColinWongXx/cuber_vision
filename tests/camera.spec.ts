import { expect, test, type Page } from "@playwright/test";

type CameraTestState = {
  calls: MediaStreamConstraints[];
  stops: number;
  resolve: (index: number) => void;
  end: () => void;
};
type CameraTestWindow = Window & { cameraTest: CameraTestState };

async function syntheticCamera(page: Page, options: { error?: string; delayed?: boolean; fallback?: boolean; playbackError?: boolean; width?: number; height?: number; reportedWidth?: number; reportedHeight?: number } = {}) {
  await page.addInitScript((options) => {
    const calls: MediaStreamConstraints[] = [];
    const pending: (() => void)[] = [];
    let current: MediaStreamTrack | null = null;
    const state: CameraTestState = {
      calls, stops: 0,
      resolve: (index) => pending[index](),
      end: () => current?.dispatchEvent(new Event("ended")),
    };
    (window as unknown as CameraTestWindow).cameraTest = state;
    if (options.fallback) {
      Object.defineProperty(HTMLVideoElement.prototype, "requestVideoFrameCallback", { value: undefined, configurable: true });
    }
    if (options.playbackError) {
      HTMLMediaElement.prototype.play = async () => { throw new DOMException("Playback failed", "NotSupportedError"); };
    }
    navigator.mediaDevices.enumerateDevices = async () => [
      { kind: "videoinput", deviceId: "camera-a", label: "Desk camera", groupId: "a", toJSON: () => ({}) },
      { kind: "videoinput", deviceId: "camera-b", label: "Side camera", groupId: "b", toJSON: () => ({}) },
    ];
    navigator.mediaDevices.getUserMedia = async (constraints) => {
      calls.push(constraints ?? {});
      if (options.error && calls.length === 1) throw new DOMException("Synthetic camera error", options.error);
      return new Promise<MediaStream>((resolve) => {
        const grant = () => {
          const canvas = document.createElement("canvas");
          canvas.width = options.width ?? 640;
          canvas.height = options.height ?? 480;
          const context = canvas.getContext("2d")!;
          let frame = 0;
          const paint = () => {
            context.fillStyle = frame++ % 2 ? "#216354" : "#596760";
            context.fillRect(0, 0, canvas.width, canvas.height);
          };
          paint();
          const stream = canvas.captureStream(15);
          const track = stream.getVideoTracks()[0];
          current = track;
          const interval = setInterval(paint, 66);
          const originalStop = track.stop.bind(track);
          track.stop = () => { clearInterval(interval); state.stops += 1; originalStop(); };
          const videoConstraints = constraints?.video;
          const selection = typeof videoConstraints === "object" ? videoConstraints.deviceId : undefined;
          const deviceId = typeof selection === "object" && "exact" in selection ? String(selection.exact) : "camera-a";
          track.getSettings = () => ({ width: options.reportedWidth ?? canvas.width, height: options.reportedHeight ?? canvas.height, frameRate: 15, deviceId });
          resolve(stream);
        };
        if (options.delayed) pending.push(grant);
        else grant();
      });
    };
  }, options);
}

const mockState = (page: Page) => page.evaluate(() => {
  const { calls, stops } = (window as unknown as CameraTestWindow).cameraTest;
  return { calls, stops };
});

test("explicit activation renders synthetic video and actual negotiated settings, then cleans up", async ({ page }) => {
  const external: string[] = [];
  page.on("request", (request) => { if (new URL(request.url()).origin !== "http://127.0.0.1:3100") external.push(request.url()); });
  await syntheticCamera(page);
  await page.goto("/");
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
    await page.getByRole("button", { name: "Enable camera" }).click();
    await expect(page.getByRole("status")).toContainText(message);
    expect((await mockState(page)).calls).toHaveLength(1);
    await page.getByRole("button", { name: "Retry camera" }).click();
    await expect(page.locator("video")).toBeVisible();
    await page.getByRole("button", { name: "Turn camera off" }).click();
  });
}

test("cancel abandons a permission request and stops the late stream", async ({ page }) => {
  await syntheticCamera(page, { delayed: true });
  await page.goto("/");
  await page.getByRole("button", { name: "Enable camera" }).click();
  await expect(page.getByRole("status")).toContainText("Requesting camera access");
  await page.getByRole("button", { name: "Cancel request" }).click();
  await page.evaluate(() => (window as unknown as CameraTestWindow).cameraTest.resolve(0));
  await expect.poll(async () => (await mockState(page)).stops).toBe(1);
  await expect(page.getByRole("button", { name: "Enable camera" })).toBeVisible();
  await expect(page.locator("video")).toHaveJSProperty("srcObject", null);
});

test("switches devices and handles track termination", async ({ page }) => {
  await syntheticCamera(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Enable camera" }).click();
  await expect(page.locator("video")).toBeVisible();
  await page.getByRole("combobox", { name: "Camera device" }).selectOption("camera-b");
  await expect(page.locator("video")).toBeVisible();
  const state = await mockState(page);
  expect(state.stops).toBe(1);
  expect(state.calls[1].video).toMatchObject({ deviceId: { exact: "camera-b" } });
  await page.evaluate(() => (window as unknown as CameraTestWindow).cameraTest.end());
  await expect(page.getByRole("status")).toContainText("Camera disconnected");
  await expect(page.locator("video")).toHaveJSProperty("srcObject", null);
  expect((await mockState(page)).stops).toBe(2);
});

test("page hiding stops capture and does not automatically restart", async ({ page }) => {
  await syntheticCamera(page);
  await page.goto("/");
  await page.getByRole("button", { name: "Enable camera" }).click();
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
  await expect(page.getByRole("button", { name: "Enable camera" })).toBeVisible();
  expect((await mockState(page)).calls).toHaveLength(1);
});

test("playback errors release the stream and offer retry", async ({ page }) => {
  await syntheticCamera(page, { playbackError: true });
  await page.goto("/");
  await page.getByRole("button", { name: "Enable camera" }).click();
  await expect(page.getByRole("status")).toContainText("Camera preview could not play");
  await expect(page.getByRole("button", { name: "Retry camera" })).toBeVisible();
  expect((await mockState(page)).stops).toBe(1);
});

test("playback-time fallback renders preview on a narrow viewport", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 900 });
  await syntheticCamera(page, { fallback: true });
  await page.goto("/");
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
  await page.getByRole("button", { name: "Enable camera" }).click();
  await expect(page.locator("video")).toBeVisible();
  await mirror.check();
  await expect(page.locator("video")).toHaveCSS("transform", "matrix(-1, 0, 0, 1, 0, 0)");
  expect((await mockState(page)).calls).toHaveLength(1);
  expect((await mockState(page)).stops).toBe(0);
  await page.getByRole("button", { name: "Turn camera off" }).click();
  await expect(mirror).toBeChecked();
  await page.getByRole("button", { name: "Enable camera" }).click();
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
  await page.getByRole("button", { name: "Enable camera" }).click();
  await expect(page.locator("video")).toBeVisible();
  await expect(page.locator("video")).toHaveCSS("transform", "matrix(-1, 0, 0, 1, 0, 0)");
  await page.getByRole("button", { name: "Turn camera off" }).click();
});

for (const [width, height] of [[1280, 720], [640, 480], [480, 640]]) {
  test(`preview preserves the full ${width} by ${height} source frame`, async ({ page }) => {
    await syntheticCamera(page, { width, height, reportedWidth: 1280, reportedHeight: 720 });
    await page.goto("/");
    await page.getByRole("button", { name: "Enable camera" }).click();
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
