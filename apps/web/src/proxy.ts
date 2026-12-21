import { NextResponse, type NextRequest } from "next/server";
import { resolveTarget } from "./lib/upstream";

// Reject unrecognized sites before rendering any page, metadata or public
// widget. The proxy and server components also resolve their own target.
export async function proxy(req: NextRequest) {
  try {
    if (await resolveTarget(req.headers.get("host"))) return NextResponse.next();
    return new Response("Unknown site", { status: 421, headers: { "cache-control": "no-store" } });
  } catch {
    return new Response("Site configuration unavailable", {
      status: 503,
      headers: { "cache-control": "no-store" }
    });
  }
}
