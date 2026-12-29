import "server-only";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { configuration } from "@/lib/auth/config";
import { createAccounts } from "@/lib/auth/service";


function connect(config: NonNullable<ReturnType<typeof configuration>>) {
  const db = drizzle(postgres(config.database, {
    ssl: "verify-full", prepare: false, max: 3, connect_timeout: 5, idle_timeout: 20,
  }));
  return { ...createAccounts(config, db), db };
}

let service: ReturnType<typeof connect> | undefined;

export function accounts() {
  const config = configuration(process.env);
  return config ? service ??= connect(config) : null;
}
