import { accounts } from "@/lib/auth/server";
import { handleAccount } from "@/lib/auth/service";

async function handle(request: Request) {
  try {
    return await handleAccount(request, accounts());
  } catch {
    return Response.json({}, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}

export { handle as GET, handle as POST };
