import { test, expect } from "@playwright/test";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { createServer, get } from "node:http";
import { once } from "node:events";
import { randomBytes } from "node:crypto";
import { configuration } from "../src/lib/auth/config";
import { createAccounts, handleAccount } from "../src/lib/auth/service";

const origin = "https://practice.example";
const secret = randomBytes(32).toString("base64");
const database = "postgresql://test:placeholder@fixture.neon.tech/auth";
const credentials = { email: "tester@example.org", password: randomBytes(18).toString("hex") };
const registration = { ...credentials, name: "Test Solver" };

test("missing, weak and unsafe configuration stays guest-only", async () => {
  const env = { DATABASE_URL: database, BETTER_AUTH_URL: origin, BETTER_AUTH_SECRET: secret };
  const pooled = database.replace("fixture.", "fixture-pooler.");
  expect(configuration({ ...env, DATABASE_URL_POOLED: pooled })?.database).toBe(pooled);
  expect(configuration({ ...env, DATABASE_URL_POOLED: "" })?.database).toBe(database);
  expect(configuration({ ...env, DATABASE_URL_POOLED: "invalid" })).toBeNull();
  expect(configuration(env)?.google).toBeUndefined();
  expect(configuration({ ...env, GOOGLE_CLIENT_ID: "incomplete" })?.google).toBeUndefined();
  for (const patch of [{ DATABASE_URL: "" }, { BETTER_AUTH_SECRET: "short" }, { BETTER_AUTH_URL: origin + "/path" },
    { BETTER_AUTH_URL: "http://localhost:3101", NODE_ENV: "production" }, { DATABASE_URL: "invalid" }])
    expect(configuration({ ...env, ...patch })).toBeNull();
  expect(await (await handleAccount(new Request(origin + "/api/auth/get-session"), null)).json()).toEqual({ configured: false, user: null });
});

test("isolated PostgreSQL handles account lifecycle, authorization, expiry and throttling", async () => {
  test.setTimeout(60000);
  const db = new PGlite();
  try {
    for (let i = 0; i < 2; i++) await migrate(drizzle(db), { migrationsFolder: "./drizzle" });
    const service = createAccounts({ database, secret, origin, google: undefined }, drizzle(db));
    let cookie = "";
    const send = (path: string, body?: object, from = origin) => handleAccount(new Request(origin + "/api/auth/" + path, {
      method: body ? "POST" : "GET", headers: { origin: from, "content-type": "application/json", cookie },
      body: body ? JSON.stringify(body) : undefined,
    }), service);
    const login = async (password = credentials.password) => {
      const result = await send("sign-in/email", { ...credentials, password });
      expect(result.status).toBe(200);
      const session = result.headers.getSetCookie().find(c => c.includes("session_token="))!;
      expect(session).toMatch(/HttpOnly/i);
      expect(session).toMatch(/; Secure/i);
      expect(session).toMatch(/SameSite=Lax/i);
      cookie = session.split(";")[0];
      expect(await result.json()).toEqual({ success: true });
    };
    expect((await send("update-user", { name: "Change" })).status).toBe(401);
    expect((await send("sign-in/email", credentials, "https://elsewhere.example")).status).toBe(403);
    expect((await send("sign-in/email", { ...credentials, callbackURL: "//elsewhere.example" })).status).toBe(400);
    expect((await send("sign-in/social", {})).status).toBe(404);
    const google = createAccounts({ database, origin, secret, google: { clientId: "test-only", clientSecret: secret } }, drizzle(db));
    const social = await handleAccount(new Request(origin + "/api/auth/sign-in/social", {
      method: "POST", headers: { origin, "content-type": "application/json" }, body: "{}",
    }), google);
    expect(social.status).toBe(200);
    const oauth = new URL((await social.json()).url);
    expect(oauth.origin).toBe("https://accounts.google.com");
    expect(oauth.searchParams.get("redirect_uri")).toBe(origin + "/api/auth/callback/google");
    expect(oauth.searchParams.get("state")).toBeTruthy();
    expect(oauth.searchParams.get("code_challenge")).toBeTruthy();
    const rejected = await handleAccount(new Request(origin + "/api/auth/callback/google?state=invalid&code=invalid"), google);
    expect(rejected.headers.get("location")).toBe(origin + "/?account=error");
    expect((await send("sign-up/email", { ...registration, password: "weak" })).ok).toBe(false);
    for (let i = 0; i < 2; i++) {
      const result = await send("sign-up/email", registration);
      expect(result.status).toBe(200);
      expect(await result.json()).toEqual({ success: true });
    }
    expect((await db.query("SELECT id FROM auth_user")).rows).toHaveLength(1);
    expect((await send("sign-in/email", { ...credentials, password: "incorrect" })).status).toBe(401);
    await login();
    expect(await (await send("get-session")).json()).toMatchObject({ user: { email: credentials.email, password: true } });
    expect((await send("update-user", { name: "Updated" })).ok).toBe(true);
    expect((await (await send("get-session")).json()).user.name).toBe("Updated");
    const newPassword = randomBytes(18).toString("hex");
    expect((await send("change-password", { currentPassword: "wrong", newPassword })).ok).toBe(false);
    expect((await send("change-password", { currentPassword: credentials.password, newPassword })).ok).toBe(true);
    await login(newPassword);
    expect((await send("sign-out", {})).ok).toBe(true);
    expect((await (await send("get-session")).json()).user).toBeNull();
    cookie = "";
    await login(newPassword);
    await db.exec("UPDATE auth_session SET expires_at = now() - interval '1 day'");
    expect((await (await send("get-session")).json()).user).toBeNull();
    expect((await send("update-user", { name: "Unauthorized" })).status).toBe(401);
    cookie = "";
    await login(newPassword);
    expect((await send("delete-user", {})).ok).toBe(false);
    expect((await send("delete-user", { password: "wrong" })).ok).toBe(false);
    expect((await send("delete-user", { password: newPassword })).ok).toBe(true);
    expect((await db.query("SELECT id FROM auth_user")).rows).toHaveLength(0);
    expect((await db.query("SELECT id FROM auth_account")).rows).toHaveLength(0);
    expect((await db.query("SELECT id FROM auth_session")).rows).toHaveLength(0);
    for (let i = 0; i < 6; i++) await send("sign-in/email", credentials);
    expect((await send("sign-in/email", credentials)).status).toBe(429);
  } finally { await db.close(); }
});

test("browser restores a real Better Auth cookie through the isolated PostgreSQL handler", async ({ page, baseURL }) => {
  const client = new PGlite();
  const server = createServer();
  try {
    await migrate(drizzle(client), { migrationsFolder: "./drizzle" });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const address = server.address();
    if (!address || typeof address === "string") throw Error("Missing test server address");
    const origin = "http://127.0.0.1:" + address.port;
    const service = createAccounts({ database, secret, origin, google: undefined }, drizzle(client));
    server.on("request", async (request, response) => {
      const path = request.url ?? "/";
      if (!path.startsWith("/api/auth/")) {
        get(baseURL!, { path }, asset => {
          response.writeHead(asset.statusCode ?? 502, asset.headers);
          asset.pipe(response);
        }).on("error", () => response.destroy());
        return;
      }
      let body = "";
      request.setEncoding("utf8");
      for await (const chunk of request) body += chunk;
      const result = await handleAccount(new Request(origin + path, {
        method: request.method, headers: request.headers as HeadersInit, body: body || undefined,
      }), service);
      response.writeHead(result.status, { ...Object.fromEntries(result.headers), "set-cookie": result.headers.getSetCookie() });
      response.end(await result.text());
    });
    await page.goto(origin);
    await expect(page.locator("small").filter({ hasText: "Saved in this browser" })).toBeVisible();
    const click = (name: string) => page.getByRole("button", { name, exact: true }).click();
    await click("Account");
    await click("Create account");
    await expect(page.getByRole("heading", { name: "Create account" })).toBeFocused();
    await page.getByLabel("Display name").fill(registration.name);
    const fill = async () => {
      await page.getByLabel("Email", { exact: true }).fill(credentials.email);
      await page.getByLabel("Password", { exact: true }).fill(credentials.password);
    };
    await fill();
    await click("Create account");
    await expect(page.getByRole("dialog")).toContainText("original password");
    await fill();
    await click("Sign in");
    const trigger = page.getByRole("button", { name: "Account settings" });
    await expect(trigger).toHaveText("TS");
    expect(await page.evaluate(() => document.cookie)).not.toContain("session_token");
    await page.reload();
    await expect(trigger).toHaveText("TS");
    await trigger.click();
    await click("Change password");
    await expect(page.getByRole("heading", { name: "Change password" })).toBeFocused();
    await page.getByLabel("Current password", { exact: true }).fill(credentials.password);
    await page.getByLabel("New password", { exact: true }).fill(credentials.password + "a");
    await click("Change password");
    await expect(page.getByRole("dialog")).toContainText("Password changed");
    await click("Sign out");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.reload();
    await expect(page.getByRole("button", { name: "Account", exact: true })).toBeVisible();
    expect((await client.query("SELECT id FROM auth_session")).rows).toHaveLength(0);
  } finally {
    server.close();
    server.closeAllConnections();
    await client.close();
  }
});
