import { betterAuth } from "better-auth";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import type { Configuration } from "./config";
import * as schema from "./schema";

export function createAccounts(config: Configuration, db: Parameters<typeof drizzleAdapter>[0]) {
  const secure = config.origin.startsWith("https:");
  const auth = betterAuth({
    appName: "Cuber Vision",
    baseURL: config.origin,
    trustedOrigins: [config.origin],
    secret: config.secret,
    database: drizzleAdapter(db, { provider: "pg", schema, transaction: true }),
    emailAndPassword: { enabled: true, minPasswordLength: 12, maxPasswordLength: 128, autoSignIn: false },
    socialProviders: config.google ? { google: config.google } : {},
    account: { accountLinking: { disableImplicitLinking: true }, encryptOAuthTokens: true },
    user: { deleteUser: { enabled: true } },
    session: { expiresIn: 604800, updateAge: 86400, freshAge: 300 },
    advanced: {
      useSecureCookies: secure,
      defaultCookieAttributes: { httpOnly: true, sameSite: "lax", secure },
      ipAddress: { ipAddressHeaders: config.ipHeader ? [config.ipHeader] : [] },
    },
    rateLimit: {
      enabled: true, storage: "database", window: 60, max: 240,
      customRules: {
        "/sign-up/email": { window: 60, max: 5 },
        "/sign-in/email": { window: 60, max: 10 },
        "/change-password": { window: 60, max: 5 },
        "/delete-user": { window: 60, max: 5 },
      },
    },
    logger: { disabled: true },
    telemetry: { enabled: false },
  });
  return { auth, origin: config.origin, google: !!config.google };
}

type Accounts = ReturnType<typeof createAccounts>;

function json(data: unknown, status = 200, source?: Response) {
  const headers = new Headers({ "Cache-Control": "private, no-store" });
  for (const cookie of source?.headers.getSetCookie() ?? []) headers.append("Set-Cookie", cookie);
  return Response.json(data, { status, headers });
}

const posts: Record<string, string[]> = {
  "sign-in/email": ["email", "password"],
  "sign-up/email": ["email", "password", "name"],
  "sign-in/social": [],
  "sign-out": [],
  "change-password": ["currentPassword", "newPassword"],
  "update-user": ["name"],
  "delete-user": ["password"],
};

export async function readJson(request: Request, limit: number) {
  if (request.headers.get("content-type")?.split(";")[0] !== "application/json" ||
      Number(request.headers.get("content-length")) > limit) return null;
  const reader = request.body?.getReader();
  if (!reader) return null;
  const buffer = new Uint8Array(limit);
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (size + value.length > buffer.length) {
      await reader.cancel();
      return null;
    }
    buffer.set(value, size);
    size += value.length;
  }
  return JSON.parse(new TextDecoder().decode(buffer.subarray(0, size)));
}

async function payload(request: Request, path: string) {
  const body = await readJson(request, 4096);
  const keys = posts[path];
  if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).length !== keys.length ||
      keys.some(k => typeof body[k] !== "string" || !body[k].trim() || body[k].length > (k === "email" ? 254 : 128))) return null;
  if (body.name && (body.name.length > 60 || /[<>]/.test(body.name))) return null;
  if (body.name) body.name = body.name.trim();
  if (path === "change-password") body.revokeOtherSessions = true;
  if (path === "sign-in/social") return { provider: "google", callbackURL: "/", errorCallbackURL: "/?account=error", disableRedirect: true };
  return body;
}

export async function handleAccount(request: Request, service: Accounts | null) {
  const url = new URL(request.url);
  const path = url.pathname.slice("/api/auth/".length);
  const read = request.method === "GET" && path === "get-session";
  const callback = request.method === "GET" && path === "callback/google";
  if (!read && !callback && (request.method !== "POST" || !Object.hasOwn(posts, path))) return json({}, 404);
  if (!service) return read ? json({ configured: false, user: null }) : json({}, 503);
  const { auth, origin, google } = service;
  if (url.origin !== origin || (!callback && url.search) || (request.method === "POST" && request.headers.get("origin") !== origin))
    return json({}, 403);
  if ((callback || path === "sign-in/social") && !google) return json({}, 404);
  try {
    if (request.method === "POST") {
      const body = await payload(request, path).catch(() => null);
      if (!body) return json({}, 400);
      const headers = new Headers(request.headers);
      headers.delete("content-length");
      request = new Request(url, { method: "POST", headers, body: JSON.stringify(body) });
    }
    const result = await auth.handler(request);
    if (callback) {
      const location = result.headers.get("location");
      const redirect = new URL(location === origin + "/" || location === "/" ? "/?account=connected" : "/?account=error", origin);
      const headers = new Headers({ location: redirect.href, "Cache-Control": "no-store" });
      for (const cookie of result.headers.getSetCookie()) headers.append("Set-Cookie", cookie);
      return new Response(null, { status: 303, headers });
    }
    if (!result.ok) return json({}, result.status, result);
    if (read) {
      const data = await result.json();
      if (!data) return json({ configured: true, google, user: null }, 200, result);
      const methods = await auth.api.listUserAccounts({ headers: request.headers });
      const { id, name, email, emailVerified } = data.user;
      return json({ configured: true, google, user: { id, name, email, emailVerified,
        password: methods.some(m => m.providerId === "credential"), expiresAt: data.session.expiresAt } }, 200, result);
    }
    if (path === "sign-in/social") {
      const target = new URL((await result.json()).url);
      if (target.origin !== "https://accounts.google.com") return json({}, 400);
      return json({ url: target.href }, 200, result);
    }
    return json({ success: true }, 200, result);
  } catch { return json({}, 503); }
}
