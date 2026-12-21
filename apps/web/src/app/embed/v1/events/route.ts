import type { NextRequest } from "next/server";
import { catalogQuery, publicEvents } from "@/lib/public-events";

export const dynamic = "force-dynamic";

const headers = {
  "Access-Control-Allow-Origin": "*",
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff"
};

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const query = catalogQuery({
    event: params.get("event") ?? undefined,
    limit: params.get("limit") ?? undefined,
    offset: params.get("offset") ?? undefined
  });
  const tiers = params.get("tiers");
  if (!query || (tiers !== null && tiers !== "1") || ["event", "limit", "offset", "tiers"].some(key => params.getAll(key).length > 1)) {
    return Response.json({ error: "Invalid catalog query" }, { headers, status: 400 });
  }

  try {
    const events = await publicEvents(query, tiers === "1");
    return Response.json({ events }, { headers });
  } catch {
    return Response.json({ error: "Catalog unavailable" }, { headers, status: 502 });
  }
}
