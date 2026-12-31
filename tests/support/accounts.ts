import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { randomBytes, randomUUID } from "node:crypto";
import { createAccounts, handleAccount } from "../../src/lib/auth/service";
import { handleSync } from "../../src/lib/sync/service";
import type { Operation } from "../../src/features/solves/protocol";

export async function setup(origin: string) {
  const client = new PGlite();
  const db = drizzle(client);
  await migrate(db, { migrationsFolder: "./drizzle" });
  const service = { db, ...createAccounts({ database: "", secret: randomBytes(32).toString("hex"), origin, google: undefined }, db) };
  async function account() {
    const credentials = { email: randomUUID() + "@example.org", password: randomBytes(16).toString("hex") };
    const headers = { origin, "content-type": "application/json", cookie: "" };
    const auth = (path: string, body?: object) => handleAccount(new Request(origin + "/api/auth/" + path, {
      method: body ? "POST" : "GET", headers, body: body && JSON.stringify(body),
    }), service);
    await auth("sign-up/email", { ...credentials, name: "Tester" });
    headers.cookie = (await auth("sign-in/email", credentials)).headers.getSetCookie()[0].split(";")[0];
    const identity = await (await auth("get-session")).json();
    const owner = identity.user.id;
    const post = (body: string, from = origin) => handleSync(new Request(origin + "/api/practice", {
      method: "POST", headers: { ...headers, origin: from }, body,
    }), service);
    const send = (operations: Operation[], cursor = 0) => post(JSON.stringify({ owner, cursor, operations }));
    return { send, post, identity, owner };
  }
  return { client, account };
}
