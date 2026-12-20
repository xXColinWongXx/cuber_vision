import { drizzle } from "drizzle-orm/postgres-js";
import { migrate } from "drizzle-orm/postgres-js/migrator";
import postgres from "postgres";

const target = URL.parse(process.env.DATABASE_URL ?? "");
if (!target || !["postgres:", "postgresql:"].includes(target.protocol) || !target.hostname.endsWith(".neon.tech") ||
    !target.username || !target.password || target.pathname.length < 2 ||
    [...target.searchParams.keys()].some(key => !["sslmode", "channel_binding"].includes(key)) ||
    process.env.AUTH_MIGRATION_TARGET !== target.hostname + target.pathname || process.env.NODE_ENV === "production") {
  throw Error("Confirm your development database hostname and path in AUTH_MIGRATION_TARGET.");
}
const sql = postgres(target.href, { ssl: "verify-full", prepare: false, max: 1 });
try {
  await migrate(drizzle(sql), { migrationsFolder: "./drizzle" });
  console.log("Authentication migrations complete.");
} catch {
  console.error("Migration failed. Check the development target and database permissions.");
  process.exitCode = 1;
} finally {
  await sql.end();
}
