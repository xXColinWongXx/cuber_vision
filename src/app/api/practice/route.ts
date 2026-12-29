import { accounts } from "@/lib/auth/server";
import { handleSync } from "@/lib/sync/service";

export async function POST(request: Request) {
  try {
    return await handleSync(request, accounts());
  } catch {
    return Response.json({}, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
