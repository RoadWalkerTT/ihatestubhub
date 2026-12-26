import { calculateResaleBreakdown, exchangeCloseTimeMs, isExchangeWindowOpen } from "@ihatestubhub/core";
import { formatCents, type EventRecord, type Wallet } from "@/lib/api";
import type { UiStrings } from "@/lib/i18n";

export type Claim = (kind: "lottery" | "offer", id: string) => void;

export function WalletClaims({ wallet, events, t, now, busy, onClaim }: {
  wallet: Wallet;
  events: Map<string, EventRecord>;
  t: UiStrings;
  now: number;
  busy: boolean;
  onClaim: Claim;
}) {
  const items = [
    ...wallet.entries.filter((entry) => entry.status !== "CLAIMED"),
    ...wallet.offers
  ];
  if (!items.length) return null;
  return (
    <section className="card card-padded stack-md" style={{ marginBottom: 16 }}>
      <h2>{t.requests}</h2>
      {items.map((item) => {
        const event = events.get(item.eventId);
        const tier = event?.tiers.find((tier) => tier.id === item.tierId);
        if (!event || !tier) return null;
        const offer = "expiresAt" in item;
        const start = new Date(event.startsAt);
        const deadline = offer
          ? Math.min(Date.parse(item.expiresAt), exchangeCloseTimeMs(start, event.policyConfig))
          : start.getTime();
        const canClaim = (time: number) => time < deadline && (offer
          ? isExchangeWindowOpen(start, event.policyConfig, new Date(time))
          : item.status === "WON");
        const seconds = Math.ceil((deadline - now) / 1000);
        const amount = offer
          ? calculateResaleBreakdown(item.price, event.policyConfig.feeAbsorptionPolicy,
              undefined, undefined, event.currency).buyerPaysCents
          : tier.faceValueCents * item.allocatedQuantity;
        const status = offer
          ? canClaim(now) ? t.offer + " · " + Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0") : t.expired
          : item.status === "WON" ? canClaim(now) ? t.won : t.expired : item.status === "WAITLISTED" ? t.waitlist : t.pending;
        return (
          <div key={item.id} className="row-between" style={{ flexWrap: "wrap", gap: 8 }}>
            <div><strong>{event.name}</strong><div>{tier.name} · {status}</div></div>
            {canClaim(now) && (
              <button type="button" className="pill-btn green sm" disabled={busy}
                onClick={() => { if (canClaim(Date.now())) onClaim(offer ? "offer" : "lottery", item.id); }}>
                {offer ? t.claimOffer : t.claimWin} · {formatCents(amount, event.currency, t.intlLocale)}
              </button>
            )}
          </div>
        );
      })}
    </section>
  );
}
