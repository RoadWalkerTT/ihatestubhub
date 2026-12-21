import { fetchPrivate } from "@ihatestubhub/core/registry-client";
import { sessionCookieName } from "@ihatestubhub/core";
import { resolveTarget } from "@/lib/upstream";
import type { NextRequest } from "next/server";

export const dynamic = "force-dynamic";

async function forward(req: NextRequest, context: { params: Promise<{ path: string[] }> }) {
  const { path } = await context.params;
  let target;
  try {
    target = await resolveTarget(req.headers.get("host"));
  } catch {
    return new Response(null, { status: 503, headers: { "cache-control": "no-store" } });
  }
  if (!target) return new Response(null, { status: 421, headers: { "cache-control": "no-store" } });
  // Each segment is already decoded by Next. Keep it within the configured
  // company's path even when a client supplies encoded separators.
  if (
    path.some((part) => !part || part === "." || part === ".." || /[/\\]/.test(part)) ||
    path[0] === "companies"
  )
    return new Response(null, { status: 400 });
  let targetUrl = `${target.base}/${path.map(encodeURIComponent).join("/")}${req.nextUrl.search}`;
  // Only the operator's loopback rehearsal routes this one resource through
  // the private billing process. No provider settings reach the web build.
  const studio = process.env.HOSTING_STUDIO_PORT;
  if (studio && path.join("/") === "api/organizer/hosting") {
    if (
      !/^\d{4,5}$/.test(studio) ||
      !target.company ||
      process.env.COMPANY_ROUTES_FILE ||
      req.headers.get("host") !== "127.0.0.1:4526" ||
      (req.method !== "GET" && req.headers.get("origin") !== "http://127.0.0.1:4526")
    )
      return new Response(null, { status: 403 });
    targetUrl = `http://127.0.0.1:${studio}/companies/${target.company}/api/organizer/hosting`;
  }

  const headers = new Headers();
  for (const key of ["authorization", "cookie", "content-type", "x-forwarded-for", "stripe-signature"]) {
    if (key === "cookie" && target.company) {
      const name = sessionCookieName(target.company);
      const cookie = req.cookies.get(name);
      if (cookie) headers.set("cookie", name + "=" + encodeURIComponent(cookie.value));
      continue;
    }
    const val = req.headers.get(key);
    if (val) headers.set(key, val);
  }

  const hasBody = req.method !== "GET" && req.method !== "HEAD";
  const origin = req.headers.get("origin");
  if (
    hasBody &&
    origin &&
    (req.headers.get("sec-fetch-site") === "cross-site" ||
      URL.parse(origin)?.host !== req.headers.get("host"))
  ) {
    return Response.json({ error: "Disallowed request origin." }, { status: 403 });
  }
  const body = hasBody ? await req.arrayBuffer() : undefined;

  let upstreamRes: Response;
  try {
    upstreamRes = await fetchPrivate(targetUrl, {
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

  const outHeaders = new Headers();
  outHeaders.set("cache-control", "no-store");
  outHeaders.set("x-content-type-options", "nosniff");
  if (path.join("/").startsWith("api/site/images/"))
    outHeaders.set("content-security-policy", "default-src 'none'; sandbox");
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
