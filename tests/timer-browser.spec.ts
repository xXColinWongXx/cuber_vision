import { expect, test } from "@playwright/test";

test("space controls two solves without media access, repeats or double completion", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Keyboard timing" }).click();
  const status = page.getByRole("status", { name: "Timer status" });
  await page.keyboard.press("Space");
  await expect(status).toContainText("idle");
  for (const count of [1, 2]) {
    await page.keyboard.down("Space");
    await expect(status).toContainText("priming");
    await page.keyboard.down("Space");
    await expect(status).toContainText("armed");
    await page.keyboard.up("Space");
    await expect(status).toContainText("running");
    await expect(page.getByRole("button", { name: "Camera timing" })).toBeDisabled();
    await expect(page.getByRole("timer")).not.toHaveText("0.00");
    await page.keyboard.down("Space");
    await page.keyboard.down("Space");
    await page.keyboard.up("Space");
    await expect(status).toContainText("stopped");
    const frozen = await page.getByRole("timer").innerText();
    await expect(page.getByText("Latest · " + frozen + " · keyboard")).toBeVisible();
    await expect(page.getByText(count === 1 ? "1 solve" : "2 solves", { exact: true })).toBeVisible();
  }
  await expect(page.getByRole("button", { name: "Enable camera" })).toBeVisible();
});

test("controls keep Space, lost focus and cancellation cannot save a result", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Keyboard timing" }).click();
  const status = page.getByRole("status", { name: "Timer status" });
  await page.getByLabel("Detection mode").focus();
  await page.keyboard.down("Space");
  await expect(status).toContainText("idle");
  await page.keyboard.up("Space");
  await page.keyboard.press("Escape");
  await page.getByRole("main").focus();
  await page.keyboard.down("Space");
  await expect(status).toContainText("priming");
  await page.evaluate(() => window.dispatchEvent(new Event("blur")));
  await page.keyboard.up("Space");
  await expect(status).toContainText("interrupted");
  await page.getByText("Reset timer").click();
  await page.keyboard.down("Space");
  await expect(status).toContainText("armed");
  await page.keyboard.up("Space");
  await page.getByText("Cancel solve").click();
  await expect(status).toContainText("idle");
  await expect(page.getByRole("timer")).toHaveText("0.00");
  await expect(page.getByText("0 solves")).toBeVisible();
});

test("independent durations persist and reset, invalid values fall back", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => localStorage.setItem("cuber_vision.timer.holds", '{"camera":-1,"keyboard":750}'));
  await page.reload();
  await page.getByText(/Priming duration ·/).click();
  const camera = page.getByLabel("Camera priming duration");
  const keyboard = page.getByLabel("Keyboard priming duration");
  await expect(camera).toHaveValue("1000");
  await expect(keyboard).toHaveValue("750");
  await camera.selectOption("2000");
  await keyboard.selectOption("3000");
  await page.reload();
  await page.getByText(/Priming duration · 2000/).click();
  await expect(keyboard).toHaveValue("3000");
  await page.getByText("Reset durations").click();
  await expect(camera).toHaveValue("1000");
  await expect(keyboard).toHaveValue("500");
});

test("keyboard split persists, resets and disappears on mobile", async ({ page }) => {
  await page.goto("/");
  const divider = page.getByRole("separator", { name: "Timer and camera split" });
  await divider.focus();
  await divider.press("Shift+ArrowRight");
  await expect(divider).toHaveAttribute("aria-valuenow", "35");
  await page.reload();
  await expect(divider).toHaveAttribute("aria-valuenow", "35");
  await divider.press("Enter");
  await expect(divider).toHaveAttribute("aria-valuenow", "30");
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(divider).toBeHidden();
});

test("storage denial leaves configurable session defaults usable", async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, "localStorage", { get() { throw new Error("Unavailable"); } }));
  await page.goto("/");
  await page.getByText(/Priming duration · 1000/).click();
  const keyboard = page.getByLabel("Keyboard priming duration");
  await expect(keyboard).toHaveValue("500");
  await keyboard.selectOption("750");
  await expect(keyboard).toHaveValue("750");
  await page.getByRole("separator", { name: "Timer and camera split" }).press("End");
  await expect(page.getByRole("separator", { name: "Timer and camera split" })).toHaveAttribute("aria-valuenow", "48");
});
