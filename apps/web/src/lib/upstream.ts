export function resolveUpstreamBase(): string {
  const raw = (
    process.env.API_INTERNAL_URL?.trim() ||
    process.env.NEXT_PUBLIC_API_BASE_URL?.trim() ||
    "http://localhost:4000"
  ).replace(/\/$/, "");

  // Support bare host:port injected by Render Blueprint `fromService.property: hostport`
  if (!/^https?:\/\//i.test(raw)) {
    return `http://${raw}`;
  }
  return raw;
}
