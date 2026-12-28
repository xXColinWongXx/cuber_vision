import { test, expect, type Page } from "@playwright/test";
import { syntheticCamera } from "./support/synthetic-camera";
import { randomBytes } from "node:crypto";

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const saved = (page: Page) => expect(page.locator("small").filter({ hasText: "Saved in this browser" })).toBeVisible();
const shot = (page: Page, state: string) => page.screenshot({ path: ".local/validation/accounts/" + state + ".png" });
const password = randomBytes(16).toString("hex");

async function nameSession(page: Page, name: string) {
  await button(page, "Manage").click();
  await page.getByLabel("Session name").fill(name);
  await button(page, "Rename").click();
  await saved(page);
}

test("unconfigured accounts leave guest solving and calibration available", async ({ page }) => {
  await page.goto("/");
  await saved(page);
  await button(page, "Account").click();
  await expect(page.getByRole("dialog")).toContainText("Accounts aren’t configured");
  await expect(button(page, "Continue with Google")).toHaveCount(0);
  await shot(page, "guest");
  await page.keyboard.press("Escape");
  await expect(button(page, "Account")).toBeFocused();
  await expect(button(page, "Set up camera timing")).toBeEnabled();
  await button(page, "Keyboard timing").click();
  await expect(page.getByLabel("Timer status")).toContainText("Hold Space");
});

test("account views, switching, tab refresh and expiry isolate practice without restarting media", async ({ page, context }) => {
  let owner = "", name = "Ada Solver", fail = false;
  let resolve!: () => void;
  const wait = new Promise<void>(done => { resolve = done; });
  await context.route("**/api/auth/**", async route => {
    const path = new URL(route.request().url()).pathname.slice("/api/auth/".length);
    if (path === "get-session") {
      await wait;
      if (fail) return route.fulfill({ status: 503, json: {} });
      return route.fulfill({ json: { configured: true, google: false, user: owner ? { id: owner, name,
        email: owner + "@example.org", password: true, expiresAt: new Date(Date.now() + 3600000).toISOString() } : null } });
    }
    const body = route.request().postDataJSON();
    if (path === "sign-in/email") {
      if (body.password !== password) return route.fulfill({ status: 401, json: {} });
      owner = body.email.split("@")[0];
    }
    if (path === "sign-out" || path === "delete-user") owner = "";
    if (path === "update-user") name = body.name;
    return route.fulfill({ json: { success: true } });
  });
  await syntheticCamera(page);
  await page.goto("/");
  const click = (text: string) => button(page, text).click();
  await click("Account");
  await expect(page.getByRole("dialog")).toContainText("Checking account");
  await shot(page, "checking");
  resolve();
  await expect(button(page, "Sign in")).toBeVisible();
  await click("Continue as guest");
  await saved(page);
  await nameSession(page, "Guest practice");
  await click("Keyboard timing");
  await click("Enable camera");
  await expect(page.locator("video")).toBeVisible();
  const stream = () => page.locator("video").evaluate(el => ((el as HTMLVideoElement).srcObject as MediaStream).id);
  const firstStream = await stream();
  await click("Account");
  await click("Create account");
  await page.getByLabel("Display name").fill(name);
  await page.getByLabel("Email", { exact: true }).fill("ada@example.org");
  await page.getByLabel("Password", { exact: true }).fill("short");
  await click("Show password");
  await expect(page.locator("#newPassword")).toHaveAttribute("type", "text");
  await click("Create account");
  await expect(page.locator("#newPassword")).toBeFocused();
  await page.locator("#newPassword").fill(password);
  await click("Hide password");
  await shot(page, "register");
  await click("Create account");
  await expect(page.getByRole("dialog")).toContainText("original password");
  const login = async (id: string, key: string) => {
    await page.getByLabel("Email", { exact: true }).fill(id + "@example.org");
    await page.getByLabel("Password", { exact: true }).fill(key);
    await page.getByLabel("Password", { exact: true }).press("Enter");
  };
  await login("ada", "incorrect");
  await expect(page.getByRole("dialog").getByRole("alert")).toContainText("Check your email");
  await shot(page, "error");
  await login("ada", password);
  await expect(button(page, "Account settings")).toBeVisible();
  await saved(page);
  expect(await stream()).toBe(firstStream);
  const selected = page.getByLabel("Practice session").locator("option:checked");
  await expect(selected).not.toContainText("Guest practice");
  await nameSession(page, "Private A");
  await click("Account settings");
  await shot(page, "settings");
  await page.getByLabel("Display name").fill("Ada Updated");
  await click("Save name");
  await expect(page.getByRole("dialog")).toContainText("Name saved");
  await click("Change password");
  await shot(page, "password");
  await page.getByLabel("Current password", { exact: true }).fill(password);
  await page.getByLabel("New password", { exact: true }).fill(password + "2");
  await click("Change password");
  await expect(page.getByRole("dialog")).toContainText("Password changed");
  await click("Sign out");
  await expect(selected).toContainText("Guest practice");
  await page.setViewportSize({ width: 390, height: 844 });
  await click("Account");
  await shot(page, "mobile-login");
  await login("bea", password);
  await expect(selected).not.toContainText("Private A");
  await saved(page);
  await nameSession(page, "Private B");
  await page.reload();
  await expect(selected).toContainText("Private B");
  await click("Account settings");
  await shot(page, "mobile-settings");
  await click("Delete account");
  await expect(page.getByRole("dialog")).toContainText("Local solves stay");
  await shot(page, "delete");
  await page.keyboard.press("Escape");
  await click("Keyboard timing");
  await expect(page.getByLabel("Timer status")).toContainText("Hold Space");
  await page.keyboard.down("Space");
  await expect(page.getByLabel("Timer status")).toContainText("armed");
  await page.keyboard.up("Space");
  await expect(button(page, "Account settings")).toBeDisabled();
  const other = await context.newPage();
  await other.goto("/");
  await expect(other.getByLabel("Practice session").locator("option:checked")).toContainText("Private B");
  await button(other, "Account settings").click();
  await button(other, "Sign out").click();
  await expect(button(page, "Account")).toBeDisabled();
  await expect(page.getByLabel("Timer status")).toContainText("running");
  await page.keyboard.press("Space");
  await expect(selected).toContainText("Guest practice");
  await expect(page.getByText("0 solves", { exact: true })).toBeVisible();
  await click("Account");
  await login("bea", password);
  await expect(page.getByText("1 solve", { exact: true })).toBeVisible();
  owner = "";
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(selected).toContainText("Guest practice");
  await click("Account");
  await login("ada", password);
  await expect(selected).toContainText("Private A");
  fail = true;
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(selected).toContainText("Guest practice");
  await click("Account");
  await expect(page.getByRole("dialog")).toContainText("temporarily unavailable");
});

test("guest and two owners keep solves through identity changes and dispose old scramble workers", async ({ page }) => {
  let owner = "";
  await page.route("**/api/auth/get-session", route => route.fulfill({ json: {
    configured: true, user: owner ? { id: owner, name: owner, email: owner + "@example.org", password: true,
      expiresAt: new Date(Date.now() + 3600000).toISOString() } : null,
  } }));
  await page.addInitScript(() => {
    const workers = new Set<Worker>();
    Object.assign(window, { activeScramblers: () => workers.size });
    window.Worker = class extends Worker {
      constructor(url: string | URL, options?: WorkerOptions) {
        super(url, options);
        if (String(url).includes("scramble.worker.js")) workers.add(this);
      }
      terminate() { workers.delete(this); super.terminate(); }
    };
  });
  await page.goto("/");
  const status = page.getByLabel("Timer status");
  const change = async (id: string) => {
    owner = id;
    const checked = page.waitForResponse("**/api/auth/get-session");
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await checked;
  };
  async function start() {
    await button(page, "Keyboard timing").click();
    await expect(status).toContainText("Hold Space to prime");
    await page.keyboard.down("Space");
    await expect(status).toContainText("armed");
    await page.keyboard.up("Space");
    await expect(status).toContainText("running");
  }
  const count = (n: number) => expect(page.getByText(n + (n === 1 ? " solve" : " solves"), { exact: true })).toBeVisible();
  await start();
  await page.keyboard.press("Space");
  await count(1);
  await saved(page);
  await change("alpha");
  await count(0);
  await start();
  await change("beta");
  await expect(page.getByLabel("Practice session", { exact: true })).toHaveCount(0);
  await expect(status).toContainText("running");
  await page.keyboard.press("Space");
  await count(0);
  await saved(page);
  await change("alpha");
  await count(1);
  await saved(page);
  await change("");
  await expect(button(page, "Account")).toBeVisible();
  await count(1);
  await saved(page);
  await expect.poll(() => page.evaluate(() => Reflect.get(window, "activeScramblers")())).toBe(1);
});
