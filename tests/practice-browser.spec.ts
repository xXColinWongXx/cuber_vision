import { test, expect } from "@playwright/test";
import { events } from "../src/features/solves/practice";

test("local browser generation and 2D diagrams for each event", async ({ page }) => {
  test.setTimeout(90000);
  await page.addInitScript(() => {
    const attach = Element.prototype.attachShadow;
    Element.prototype.attachShadow = function(options) {
      return attach.call(this, { ...options, mode: "open" });
    };
  });
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.goto("/");
  const puzzle = page.getByLabel("Puzzle", { exact: true });
  const diagram = page.getByRole("button", { name: "Diagram", exact: true });
  for (const id of ["333", ...Object.keys(events).filter(id => id !== "333")]) {
    await test.step(id, async () => {
      await puzzle.selectOption(id);
      await expect(diagram).toBeEnabled({ timeout: 25000 });
      await expect(page.locator("[data-scramble]")).toHaveText(/\S/);
      await diagram.click();
      await expect(page.locator("twisty-player svg").first()).toBeVisible();
      await page.getByRole("button", { name: "Hide diagram" }).click();
    });
  }
  expect(errors).toEqual([]);
});

test("retry, copy, inspect, solve, edit, undo and restore saved sessions", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"]);
  let fail = true;
  await page.route("**/scramble.worker.js", route => {
    const body = fail ? "onmessage = () => postMessage(null)" : 'let n = 0; onmessage = () => postMessage(++n === 1 ? "R U" : "F D")';
    fail = false;
    return route.fulfill({ contentType: "text/javascript", body });
  });
  await page.goto("/");
  const click = (name: string) => page.getByRole("button", { name, exact: true }).click();
  await click("Retry scramble");
  await click("Copy");
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe("R U");
  await click("Keyboard timing");
  await page.getByLabel("Inspection", { exact: true }).selectOption("manual");
  await click("Start inspection");
  await expect(page.getByLabel("Puzzle", { exact: true })).toBeDisabled();
  await click("Cancel inspection");
  await page.keyboard.press("Space");
  await expect(page.getByText("Cancel inspection")).toBeVisible();
  await page.keyboard.down("Space");
  await expect(page.getByLabel("Timer status")).toContainText("armed");
  await page.keyboard.up("Space");
  await expect(page.getByText("New scramble")).toBeDisabled();
  await page.keyboard.press("Space");
  await expect(page.locator("[data-scramble]")).toHaveText("F D");
  await page.getByText("History & averages").click();
  await page.getByText(/^#1 ·/).click();
  await expect(page.getByText("R U", { exact: true })).toBeVisible();
  await click("+2");
  await expect(page.getByText(/^Latest ·/)).toContainText("(+2)");
  await click("DNF");
  await expect(page.getByText(/^Latest ·/)).toContainText("DNF");
  await click("No penalty");
  await click("Delete solve");
  await click("Undo deletion");
  await click("Manage");
  await page.getByLabel("Session name").fill("Practice B");
  await click("Create session");
  await expect(page.getByText("0 solves", { exact: true })).toBeVisible();
  await click("Manage");
  page.once("dialog", dialog => dialog.accept());
  await click("Delete session");
  await expect(page.getByText("1 solve", { exact: true })).toBeVisible();
  await expect(page.locator("small").filter({ hasText: "Saved in this browser" })).toBeVisible();
  await page.reload();
  await expect(page.getByText("1 solve", { exact: true })).toBeVisible();
  await expect(page.getByLabel("Inspection", { exact: true })).toHaveValue("manual");
  await expect(page.getByRole("button", { name: "Keyboard timing" })).toHaveAttribute("aria-pressed", "true");
});

test("loaded guest practice continues offline through repeated solves", async ({ page, context }) => {
  await page.goto("/");
  const copy = page.getByRole("button", { name: "Copy", exact: true });
  await expect(copy).toBeEnabled();
  await page.getByRole("button", { name: "Keyboard timing" }).click();
  const status = page.getByLabel("Timer status");
  await expect(status).toContainText("Hold Space");
  await context.setOffline(true);
  for (const i of [1, 2, 3]) {
    await page.keyboard.down("Space");
    await expect(status).toContainText("armed");
    await page.keyboard.up("Space");
    await expect(status).toContainText("running");
    await page.keyboard.press("Space");
    await expect(page.getByText(i === 1 ? "1 solve" : i + " solves", { exact: true })).toBeVisible();
    await expect(copy).toBeEnabled();
  }
  await expect(page.locator("small").filter({ hasText: "Saved in this browser" })).toBeVisible();
  await context.setOffline(false);
  await page.reload();
  await expect(page.getByText("3 solves", { exact: true })).toBeVisible();
});
