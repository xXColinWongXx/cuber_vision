import "server-only";
import postgres from "postgres";
import { drizzle } from "drizzle-orm/postgres-js";
import { configuration } from "@/lib/auth/config";
import { createAccounts, handleAccount } from "@/lib/auth/service";

let service: ReturnType<typeof createAccounts> | undefined;

async function handle(request: Request) {
  try {
    const config = configuration(process.env);
    if (!config) return handleAccount(request, null);
    service ??= createAccounts(config, drizzle(postgres(config.database, {
      ssl: "verify-full", prepare: false, max: 3, connect_timeout: 5, idle_timeout: 20,
    })));
    return await handleAccount(request, service);
  } catch {
    return Response.json({}, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}

export { handle as GET, handle as POST };
