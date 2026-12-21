import { z } from "zod";
import { SUPPORTED_CURRENCIES } from "./currency.js";

// A hosting month is a UTC calendar month, independent of event dates and ticket currencies.
export function hostingMonth(now: number) {
  return new Date(now).toISOString().slice(0, 7);
}

export function followingMonth(period: string) {
  const date = new Date(period + "-01T00:00:00Z");
  return hostingMonth(date.setUTCMonth(date.getUTCMonth() + 1));
}

const month = z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/);
const instant = z.number().int().min(Date.UTC(2000, 0)).max(Date.UTC(2101, 0));
export const hostingPlan = z.strictObject({
  code: z.string().regex(/^[a-z][a-z0-9-]{0,23}$/),
  currency: z.enum(SUPPORTED_CURRENCIES),
  amountMinor: z.number().int().positive().max(2147483647),
  monthlyEvents: z.number().int().positive().max(2147483647),
  termsDays: z.number().int().min(0).max(365)
});
const change = z.strictObject({ effective: month, plan: hostingPlan.nullable(), recordedAt: instant });
const invoice = z.strictObject({
  id: z.string().uuid(),
  period: month,
  plan: hostingPlan,
  issuedAt: instant,
  dueAt: instant,
  resolution: z.strictObject({ kind: z.enum(["paid", "void"]), at: instant }).nullable()
});

export const hostingAccount = z
  .strictObject({
    version: z.literal(1),
    company: z.string().regex(/^[a-z][a-z0-9-]{0,47}$/),
    project: z.string().regex(/^fairfirst-[a-f0-9]{24}$/),
    changes: z.array(change),
    invoices: z.array(invoice)
  })
  .refine(
    ({ changes, invoices }) =>
      (!changes.length || (changes[0]!.plan !== null && invoices[0]?.period === changes[0]!.effective)) &&
      changes.every(
        (item, i) =>
          (!i ||
            (changes[i - 1]!.effective <= item.effective && changes[i - 1]!.recordedAt <= item.recordedAt)) &&
          (item.effective === hostingMonth(item.recordedAt) ||
            item.effective === followingMonth(hostingMonth(item.recordedAt)))
      ) &&
      invoices.every(
        (item, i) =>
          (!i || (invoices[i - 1]!.period < item.period && invoices[i - 1]!.issuedAt <= item.issuedAt)) &&
          item.period <= hostingMonth(item.issuedAt) &&
          JSON.stringify(planFor({ changes }, item.period)) === JSON.stringify(item.plan) &&
          item.dueAt === item.issuedAt + item.plan.termsDays * 86400000 &&
          (!item.resolution || item.resolution.at >= item.issuedAt)
      ) &&
      new Set(invoices.map((row) => row.id)).size === invoices.length
  );

export type HostingAccount = z.infer<typeof hostingAccount>;

export function planFor(account: { changes: z.infer<typeof change>[] }, month: string) {
  for (let i = account.changes.length - 1; i >= 0; i--) {
    const item = account.changes[i]!;
    if (item.effective <= month) return item.plan;
  }
  return null;
}

export function hostingSummary(account: HostingAccount, now: number) {
  const period = hostingMonth(now);
  const plan = planFor(account, period);
  const next = followingMonth(period);
  const invoices = account.invoices.map(({ id, period, plan, issuedAt, dueAt, resolution }) => ({
    id,
    period,
    code: plan.code,
    currency: plan.currency,
    amountMinor: plan.amountMinor,
    issuedAt,
    dueAt,
    resolvedAt: resolution?.at ?? null,
    status: resolution?.kind ?? (now >= dueAt ? ("past_due" as const) : ("open" as const))
  }));
  const pastDue = invoices.some((row) => row.status === "past_due");
  const status = !plan ? ("canceled" as const) : pastDue ? ("past_due" as const) : ("active" as const);
  return { period, plan, status, next, renewal: planFor(account, next), invoices };
}
export type HostingSummary = ReturnType<typeof hostingSummary> & { eventsUsed: number };
