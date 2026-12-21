import { NextResponse, type NextRequest } from "next/server";
import { resolveTarget } from "./lib/upstream";

// The API forwarding route resolves and checks the host before forwarding
// every request. Avoid a second registry lookup for the same API request.
export const config = { matcher: "/((?!api-proxy/).*)" };

// Reject unrecognized sites before rendering any page, metadata or public widget.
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
