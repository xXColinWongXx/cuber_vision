export function configuration(env: Record<string, string | undefined>) {
  const { BETTER_AUTH_URL, BETTER_AUTH_SECRET, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET } = env;
  const connection = env.DATABASE_URL_POOLED || env.DATABASE_URL;
  if (!connection || !BETTER_AUTH_URL || !BETTER_AUTH_SECRET) return null;
  try {
    const database = new URL(connection);
    const app = new URL(BETTER_AUTH_URL);
    const local = ["localhost", "127.0.0.1"].includes(app.hostname) && env.NODE_ENV !== "production";
    if (!["postgres:", "postgresql:"].includes(database.protocol) || !database.hostname.endsWith(".neon.tech") ||
        !database.username || !database.password || database.pathname.length < 2 ||
        [...database.searchParams.keys()].some(key => !["sslmode", "channel_binding"].includes(key)) ||
        app.origin !== BETTER_AUTH_URL || !(app.protocol === "https:" || local && app.protocol === "http:") ||
        BETTER_AUTH_SECRET.trim().length < 32 || new Set(BETTER_AUTH_SECRET).size < 12) return null;
    const google = GOOGLE_CLIENT_ID?.trim() && GOOGLE_CLIENT_SECRET?.trim()
      ? { clientId: GOOGLE_CLIENT_ID, clientSecret: GOOGLE_CLIENT_SECRET } : undefined;
    const ipHeader = env.AUTH_TRUSTED_IP_HEADER;
    if (ipHeader && !["x-real-ip", "cf-connecting-ip"].includes(ipHeader)) return null;
    return { database: database.href, origin: app.origin, secret: BETTER_AUTH_SECRET, google, ...(ipHeader && { ipHeader }) };
  } catch { return null; }
}

export type Configuration = NonNullable<ReturnType<typeof configuration>>;
