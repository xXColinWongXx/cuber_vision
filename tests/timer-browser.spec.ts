import { openSettings } from "./support/settings";
import { expect, test } from "@playwright/test";

test("space controls two solves without media access, repeats or double completion", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Keyboard timing" }).click();
  const status = page.getByRole("status", { name: "Timer status" });
  await expect(status).toContainText("Hold Space to prime.");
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
  await openSettings(page);
  await page.getByRole("button", { name: "Keyboard timing" }).click();
  const status = page.getByRole("status", { name: "Timer status" });
  await expect(status).toContainText("Hold Space to prime.");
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
  await expect(status).toContainText("Hold Space to prime.");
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
  await openSettings(page);
  await page.getByText(/Priming duration ·/).click();
  const camera = page.getByLabel("Camera priming duration");
  const keyboard = page.getByLabel("Keyboard priming duration");
  await expect(camera).toHaveValue("1000");
  await expect(keyboard).toHaveValue("750");
  await camera.selectOption("2000");
  await keyboard.selectOption("3000");
  await page.reload();
  await openSettings(page);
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
  await openSettings(page);
  await page.getByText(/Priming duration · 1000/).click();
  const keyboard = page.getByLabel("Keyboard priming duration");
  await expect(keyboard).toHaveValue("500");
  await keyboard.selectOption("750");
  await expect(keyboard).toHaveValue("750");
  await page.getByRole("separator", { name: "Timer and camera split" }).press("End");
  await expect(page.getByRole("separator", { name: "Timer and camera split" })).toHaveAttribute("aria-valuenow", "48");
});

for (const inspection of [false, true]) test("keyboard guide and two complete attempts with inspection " + inspection, async ({ page }) => {
  await page.goto("/");
  const status = page.getByLabel("Timer status");
  const keyboard = page.getByRole("button", { name: "Keyboard timing" });
  await keyboard.click();
  if (inspection) await page.getByLabel("Inspection", { exact: true }).selectOption("manual");
  await page.getByText("How to use").click();
  const guide = page.getByRole("dialog", { name: "How to use" });
  await expect(guide).toContainText("release Space to start");
  await expect(guide).toContainText("Press Space to stop");
  if (inspection) await expect(guide).toContainText("Tap and release Space to inspect");
  else await expect(guide).not.toContainText("inspect");
  await page.getByRole("button", { name: "Got it" }).click();
  await keyboard.click();
  for (const count of [1, 2]) {
    await expect(page.locator("[data-scramble]")).toHaveText(/^[URFDLB][2']? /);
    if (inspection) {
      await page.keyboard.press("Space");
      await expect(status).toContainText("Inspection · idle");
      await page.keyboard.press("Space");
      await expect(status).toContainText("Inspection · idle");
    }
    await page.keyboard.down("Space");
    await expect(status).toContainText(inspection ? "Inspection · armed" : "armed");
    await page.keyboard.up("Space");
    await expect(status).toContainText("running");
    await page.keyboard.press("Space");
    await expect(status).toContainText("Solve completed");
    await expect(page.getByText(count === 1 ? "1 solve" : "2 solves", { exact: true })).toBeVisible();
  }
});

test("keyboard timing waits for notation and ignores Space in Settings", async ({ page }) => {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route("**/scramble.worker.js", async route => {
    await pending;
    await route.fulfill({ contentType: "text/javascript", body: 'onmessage = () => postMessage("R U")' });
  });
  await page.goto("/");
  await page.getByRole("button", { name: "Keyboard timing" }).click();
  const status = page.getByLabel("Timer status");
  await expect(status).toContainText("Preparing next scramble");
  await page.keyboard.down("Space");
  release();
  await expect(page.locator("[data-scramble]")).toHaveText("R U");
  await page.keyboard.up("Space");
  await expect(status).toContainText("Hold Space to prime.");
  await openSettings(page);
  await expect(page.getByRole("region", { name: "Settings", exact: true })).toBeFocused();
  await page.keyboard.down("Space");
  await expect(status).toContainText("idle");
  await page.keyboard.up("Space");
  await expect(page.getByText("0 solves", { exact: true })).toBeVisible();
});

test("hidden rendering gap preserves elapsed time, completion and the next solve", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Keyboard timing" }).click();
  const status = page.getByLabel("Timer status");
  await expect(status).toContainText("Hold Space to prime.");
  await page.keyboard.down("Space");
  await expect(status).toContainText("armed");
  await page.keyboard.up("Space");
  await expect(status).toContainText("running");
  const elapsed = await page.evaluate(() => {
    const clock = document.querySelector('[role="timer"]')!;
    const before = Number(clock.textContent);
    Object.defineProperty(document, "hidden", { configurable: true, value: true });
    Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new PageTransitionEvent("pagehide", { persisted: true }));
    const now = performance.now.bind(performance);
    performance.now = () => now() + 6250;
    const suspended = Number(clock.textContent);
    Reflect.deleteProperty(document, "hidden");
    Reflect.deleteProperty(document, "visibilityState");
    document.dispatchEvent(new Event("visibilitychange"));
    window.dispatchEvent(new PageTransitionEvent("pageshow", { persisted: true }));
    const returned = Number(clock.textContent);
    const event = new KeyboardEvent("keydown", { code: "Space", bubbles: true, cancelable: true });
    Object.defineProperty(event, "timeStamp", { value: performance.now() });
    window.dispatchEvent(event);
    return { before, suspended, returned, consumed: event.defaultPrevented };
  });
  expect(elapsed.suspended).toBe(elapsed.before);
  expect(elapsed.returned - elapsed.before).toBeGreaterThanOrEqual(6.24);
  expect(elapsed.consumed).toBe(true);
  await expect(status).toContainText("Solve completed");
  const completed = await page.getByRole("timer").innerText();
  expect(Number(completed)).toBeCloseTo(elapsed.returned, 1);
  await page.evaluate(() => {
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("focus"));
  });
  await expect(page.getByRole("timer")).toHaveText(completed);
  await expect(page.getByText("1 solve", { exact: true })).toBeVisible();
  await page.reload();
  await expect(page.getByText("Latest · " + completed + " · keyboard")).toBeVisible();
  await expect(page.getByText("1 solve", { exact: true })).toBeVisible();
  await page.keyboard.down("Space");
  await expect(status).toContainText("priming");
  await page.keyboard.up("Space");
});

test("disarming on blur ignores stale releases and auto-repeat, including inspection", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Keyboard timing" }).click();
  const status = page.getByLabel("Timer status");
  await expect(status).toContainText("Hold Space to prime.");
  await page.getByLabel("Inspection", { exact: true }).selectOption("manual");
  await page.keyboard.press("Space");
  await expect(status).toContainText("Inspection · idle");
  await page.keyboard.down("Space");
  await expect(status).toContainText("Inspection · armed");
  await page.evaluate(() => {
    window.dispatchEvent(new Event("blur"));
    window.dispatchEvent(new Event("focus"));
  });
  await page.keyboard.down("Space");
  await page.keyboard.up("Space");
  await expect(status).toContainText("Inspection · idle");
  expect(Number(await page.getByRole("timer").innerText())).toBeLessThan(14.6);
  await page.keyboard.down("Space");
  await expect(status).toContainText("Inspection · armed");
  await page.keyboard.up("Space");
  await expect(status).toContainText("running");
  await page.keyboard.press("Space");
  await expect(page.getByText("1 solve", { exact: true })).toBeVisible();
});

test("keyboard shortcuts respect editors, open dialogs and modified Space", async ({ page }) => {
  await page.goto("/");
  await page.getByRole("button", { name: "Keyboard timing" }).click();
  await expect(page.getByLabel("Timer status")).toContainText("Hold Space to prime.");
  const prevented = await page.evaluate(() => {
    const space = (element: Element, options: KeyboardEventInit = {}) => {
      const event = new KeyboardEvent("keydown", { code: "Space", bubbles: true, cancelable: true, ...options });
      element.dispatchEvent(event);
      return event.defaultPrevented;
    };
    const results = ["input", "textarea", "button", "div"].map(tag => {
      const field = document.createElement(tag);
      if (tag === "div") field.contentEditable = "true";
      document.body.append(field);
      field.focus();
      const consumed = space(field);
      field.remove();
      return consumed;
    });
    return [...results, space(document.body, { shiftKey: true }), space(document.body, { repeat: true })];
  });
  expect(prevented).not.toContain(true);
  await page.getByText("How to use").click();
  await page.evaluate(() => document.body.dispatchEvent(new KeyboardEvent("keydown", { code: "Space", bubbles: true })));
  await expect(page.getByLabel("Timer status")).toContainText("idle");
});
