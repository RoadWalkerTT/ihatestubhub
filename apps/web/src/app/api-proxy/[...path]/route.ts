import { resolveUpstreamBase } from "@/lib/upstream";
import type { NextRequest } from "next/server";

export const dynamic = "force-dynamic";

async function forward(req: NextRequest, context: { params: Promise<{ path: string[] }> }) {
  // Check the browser-facing origin here, before forwarding to an internal host.
  const site = req.headers.get("sec-fetch-site");
  const origin = req.headers.get("origin");
  if ((site && site !== "same-origin" && site !== "none") ||
      (origin && origin !== req.nextUrl.protocol + "//" + req.headers.get("host"))) {
    return Response.json({ error: "Cross-origin request denied" }, { status: 403 });
  }
  const { path } = await context.params;
  const upstreamBase = resolveUpstreamBase();
  const targetUrl = `${upstreamBase}/${path.join("/")}${req.nextUrl.search}`;

  const headers = new Headers();
  for (const key of ["authorization", "cookie", "content-type", "x-forwarded-for", "stripe-signature",
    "x-expected-identity-id", "x-session-mode", "sec-fetch-site"]) {
    const val = req.headers.get(key);
    if (val) headers.set(key, val);
  }

  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  const body = hasBody ? await req.arrayBuffer() : undefined;

  let upstreamRes: Response;
  try {
    upstreamRes = await fetch(targetUrl, {
      method: req.method,
      headers,
      body,
      redirect: "manual",
      cache: "no-store"
    });
  } catch {
    return Response.json(
      {
        error: "Upstream API unavailable"
      },
      { status: 502 }
    );
  }

  const outHeaders = new Headers({ "cache-control": "private, no-store" });
  const contentType = upstreamRes.headers.get("content-type");
  if (contentType) outHeaders.set("content-type", contentType);
  const rateRemain = upstreamRes.headers.get("x-ratelimit-remaining");
  if (rateRemain) outHeaders.set("x-ratelimit-remaining", rateRemain);

  // Preserve Set-Cookie headers for first-party HttpOnly session cookies
  const getSetCookie = (upstreamRes.headers as unknown as { getSetCookie?: () => string[] }).getSetCookie;
  if (typeof getSetCookie === "function") {
    for (const cookie of getSetCookie.call(upstreamRes.headers)) {
      outHeaders.append("set-cookie", cookie);
    }
  } else {
    const singleCookie = upstreamRes.headers.get("set-cookie");
    if (singleCookie) outHeaders.set("set-cookie", singleCookie);
  }

  return new Response(upstreamRes.body, {
    status: upstreamRes.status,
    headers: outHeaders
  });
}

export async function GET(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  return forward(req, ctx);
}
export async function POST(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  return forward(req, ctx);
}
export async function PUT(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  return forward(req, ctx);
}
export async function PATCH(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  return forward(req, ctx);
}
export async function DELETE(req: NextRequest, ctx: { params: Promise<{ path: string[] }> }) {
  return forward(req, ctx);
}
