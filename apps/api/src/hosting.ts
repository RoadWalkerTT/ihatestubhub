import { readFile } from "node:fs/promises";
import { followingMonth, hostingAccount, hostingSummary } from "@ihatestubhub/core";
import { sql } from "drizzle-orm";
import type { AppDb } from "./db/client.js";

export type HostingSource = { project: string; file?: string };
export class HostingError extends Error {
  constructor(
    message: string,
    readonly status: 409 | 503 = 409
  ) {
    super(message);
  }
}

// Read only on billing and new event requests. Never put this check on routing,
// health, sign-in, settlement, wallet or venue paths.
export async function readHosting(
  db: Pick<AppDb, "execute">,
  source: HostingSource,
  company: string | undefined,
  now: number
) {
  let account;
  try {
    const raw = await readFile(source.file ?? "/run/fairfirst-hosting/account.json", "utf8");
    account = hostingAccount.parse(JSON.parse(raw));
    if (account.company !== company || account.project !== source.project) throw new Error();
  } catch {
    throw new HostingError("Hosting account unavailable.", 503);
  }
  if (!account.changes.length) return null;
  const summary = hostingSummary(account, now);
  const start = summary.period + "-01T00:00:00Z";
  const end = followingMonth(summary.period) + "-01T00:00:00Z";
  const result = await db.execute(sql`select count(*)::int as used from events
    where created_at >= ${start}::timestamptz and created_at < ${end}::timestamptz`);
  return { ...summary, eventsUsed: Number(result.rows[0]!.used) };
}

export async function checkEventAllowance(
  db: Pick<AppDb, "execute">,
  source: HostingSource,
  company: string | undefined
) {
  // All creators for an installation must count and insert under one lock.
  await db.execute(sql`select id from installation_scope where id = 1 for update`);
  const createdAt = new Date();
  const account = await readHosting(db, source, company, createdAt.getTime());
  if (account) {
    if (account.status !== "active" || !account.plan)
      throw new HostingError("Hosting plan requires attention.");
    if (account.eventsUsed >= account.plan.monthlyEvents)
      throw new HostingError("Monthly hosting event limit reached.");
  }
  return createdAt;
}
