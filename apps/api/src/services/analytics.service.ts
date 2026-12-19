import { desc, eq } from "drizzle-orm";
import type { AppDb } from "../db/client.js";
import {
  events,
  exchangeListings,
  gateCheckins,
  orders,
  ticketAuditEvents,
  tickets,
  waitlistEntries
} from "../db/schema.js";

export class AnalyticsService {
  constructor(private readonly db: AppDb) {}

  async getEventTelemetry(eventId: string) {
    const [ev] = await this.db.select().from(events).where(eq(events.id, eventId));
    if (!ev) throw new Error("Event not found.");

    const eventTickets = await this.db.select().from(tickets).where(eq(tickets.eventId, eventId));
    const eventOrders = await this.db.select().from(orders).where(eq(orders.eventId, eventId));
    const listings = await this.db
      .select()
      .from(exchangeListings)
      .where(eq(exchangeListings.eventId, eventId));
    const waitlist = await this.db
      .select()
      .from(waitlistEntries)
      .where(eq(waitlistEntries.eventId, eventId));
    const checkins = await this.db
      .select()
      .from(gateCheckins)
      .where(eq(gateCheckins.eventId, eventId));
    const auditLogs = await this.db
      .select()
      .from(ticketAuditEvents)
      .where(eq(ticketAuditEvents.eventId, eventId))
      .orderBy(desc(ticketAuditEvents.createdAt))
      .limit(50);

    const resaleOrders = eventOrders.filter((o) => o.orderType === "EXCHANGE_REISSUE");
    const soldListings = listings.filter((l) => l.status === "SOLD");
    const openListings = listings.filter((l) => l.status === "OPEN");
    const waitingFans = waitlist.filter((w) => w.status === "WAITING");

    const resaleFanSpendCents = resaleOrders.reduce((acc, o) => acc + o.totalChargedCents, 0);
    const organizerSubsidyCents = resaleOrders.reduce((acc, o) => acc + o.organizerSubsidyCents, 0);
    const faceValueResoldCents = soldListings.reduce((acc, l) => acc + l.listedPriceCents, 0);

    const multiplier = ev.policyConfig.estimatedSecondaryMarkupMultiplierBps / 10000;
    const estimatedScalperMarketCents = Math.round(faceValueResoldCents * multiplier);
    const estimatedFanSavingsCents = Math.max(0, estimatedScalperMarketCents - resaleFanSpendCents);

    const validLiveTickets = eventTickets.filter(
      (t) => t.status === "ACTIVE" || t.status === "CHECKED_IN" || t.status === "LISTED_IN_POOL"
    );
    const attendanceRatePct =
      validLiveTickets.length > 0
        ? Math.round((checkins.length / validLiveTickets.length) * 1000) / 10
        : 0;

    return {
      eventId: ev.id,
      eventName: ev.name,
      currency: ev.currency,
      policyConfig: ev.policyConfig,
      metrics: {
        totalActiveOrCheckedInTickets: validLiveTickets.length,
        totalCheckedIn: checkins.length,
        attendanceRatePct,
        faceValueResalesCompleted: soldListings.length,
        openPoolListings: openListings.length,
        activeWaitlistCount: waitingFans.length,
        resaleFanSpendCents,
        estimatedScalperMarketCents,
        estimatedFanSavingsCents,
        organizerNetSubsidyCents: organizerSubsidyCents,
        platformProfitCents: 0
      },
      recentAuditTrail: auditLogs
    };
  }
}
