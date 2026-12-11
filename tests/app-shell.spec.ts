import { expect, test } from "@playwright/test";

test("loads an honest inactive workspace without camera access or external requests", async ({ page }) => {
  const externalRequests: string[] = [];
  const pageErrors: string[] = [];
  let cameraRequests = 0;

  page.on("request", (request) => {
    if (new URL(request.url()).origin !== "http://127.0.0.1:3100") {
      externalRequests.push(request.url());
    }
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));
  await page.exposeFunction("reportCameraRequest", () => {
    cameraRequests += 1;
  });
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      await (window as unknown as { reportCameraRequest: () => Promise<void> }).reportCameraRequest();
      throw new Error("Camera access is outside the application shell");
    };
  });

  await page.goto("/");
  await expect(page).toHaveTitle("cuber_vision | Solving workspace");
  await expect(page.getByRole("heading", { name: "Solving workspace", exact: true })).toBeVisible();
  await expect(page.getByText("Timing is not available yet.", { exact: true })).toBeVisible();
  await expect(page.getByText("Camera integration is not available yet.", { exact: true })).toBeVisible();
  await expect(page.getByText("Session history and statistics are not available yet.", { exact: true })).toBeVisible();
  await expect(page.getByRole("button")).toHaveCount(0);
  await expect(page.locator("video, canvas")).toHaveCount(0);
  await page.keyboard.press("Space");
  await expect(page.getByText("No recorded time", { exact: true })).toBeAttached();
  expect(cameraRequests).toBe(0);
  expect(externalRequests).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test("supports keyboard navigation to the main workspace", async ({ page }) => {
  await page.goto("/");
  await page.keyboard.press("Tab");
  const skipLink = page.getByRole("link", { name: "Skip to workspace" });
  await expect(skipLink).toBeFocused();
  await expect(skipLink).toBeInViewport();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("main")).toBeFocused();
  await expect(page).toHaveURL(/#workspace$/);
  const workspaceLink = page.getByRole("navigation").getByRole("link", { name: "Workspace" });
  await expect(workspaceLink).toHaveAttribute("href", "/");
  await expect(workspaceLink).toHaveAttribute("aria-current", "page");
});

for (const width of [320, 768, 1440]) {
  test(`keeps workspace regions readable at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    await page.goto("/");
    const timer = page.getByRole("region", { name: "Timer", exact: true });
    const camera = page.getByRole("region", { name: "Camera workspace", exact: true });
    const statistics = page.getByRole("region", { name: "Session statistics", exact: true });
    await expect(timer).toBeVisible();
    await expect(camera).toBeVisible();
    await expect(statistics).toBeVisible();
    const timerBox = await timer.boundingBox();
    const cameraBox = await camera.boundingBox();
    const statisticsBox = await statistics.boundingBox();
    expect(timerBox).not.toBeNull();
    expect(cameraBox).not.toBeNull();
    expect(statisticsBox).not.toBeNull();
    if (!timerBox || !cameraBox || !statisticsBox) {
      throw new Error("Workspace regions must have measurable bounds");
    }
    if (width <= 768) {
      expect(timerBox.y + timerBox.height).toBeLessThanOrEqual(cameraBox.y);
    } else {
      expect(timerBox.x + timerBox.width).toBeLessThanOrEqual(cameraBox.x);
    }
    expect(cameraBox.y + cameraBox.height).toBeLessThanOrEqual(statisticsBox.y);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
}
