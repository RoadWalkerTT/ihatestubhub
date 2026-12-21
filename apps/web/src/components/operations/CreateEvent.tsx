import { useOperations, displayError } from "./language";
import { useMemo, useState } from "react";
import { getCurrencySpec, POLICY_PRESETS, SUPPORTED_CURRENCIES } from "@ihatestubhub/core";
import { request, type EventRecord } from "@/lib/api";

function suggestSlug(name: string, taken: Set<string>) {
  if (!name.trim()) return "";
  const words = name
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .slice(0, 90)
    .replace(/^-|-$/g, "");
  // Names in non-Latin scripts still get an editable, valid address.
  const base = words.length >= 2 ? words : "event";
  let slug = base;
  for (let n = 2; taken.has(slug); n++) slug = base + "-" + n;
  return slug;
}

export function CreateEvent({
  expanded = false,
  directOnly = false,
  directAvailable = true,
  free = false,
  existingEvents,
  onCreated,
  initialCurrency
}: {
  expanded?: boolean;
  directOnly?: boolean;
  directAvailable?: boolean;
  free?: boolean;
  existingEvents?: EventRecord[];
  onCreated: (event: EventRecord) => Promise<void>;
  initialCurrency: string;
}) {
  const { locale, t } = useOperations();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState("");
  const [error, setError] = useState("");
  const [currency, setCurrency] = useState(initialCurrency);
  const [policy, setPolicy] = useState("");
  const [name, setName] = useState("");
  const [customSlug, setCustomSlug] = useState<string>();
  const taken = useMemo(() => new Set(existingEvents?.map((event) => event.slug)), [existingEvents]);
  const slug = customSlug ?? (free ? suggestSlug(name, taken) : "");
  const duplicate = taken.has(slug);
  const decimals = getCurrencySpec(currency).decimals;

  async function submit(form: HTMLFormElement) {
    if (busy || duplicate) return;
    setBusy(true);
    setError("");
    setResult("");
    try {
      const data = new FormData(form);
      const text = (name: string) => String(data.get(name) ?? "").trim();
      const startsAt = new Date(text("start"));
      if (!Number.isFinite(startsAt.getTime()) || startsAt.getTime() <= Date.now()) throw new Error(t.future);
      const price = free ? "0" : text("price");
      if (!(decimals === 0 ? /^\d+$/ : /^\d+(\.\d{1,2})?$/).test(price)) throw new Error(t.decimals);
      const amount = Math.round(Number(price) * 10 ** decimals);
      if (!Number.isSafeInteger(amount) || amount > 2147483647) throw new Error(t.priceError);
      const policyConfig = POLICY_PRESETS[text("policy") as keyof typeof POLICY_PRESETS];
      const body = {
        name: text("name"),
        city: text("city"),
        venueName: text("venue"),
        slug: text("slug"),
        startsAt: startsAt.toISOString(),
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        allocation: text("allocation"),
        currency,
        policyConfig:
          policyConfig.identityVerificationLevel === "SMS_CARRIER_VERIFIED" && data.has("emailOnly")
            ? { ...policyConfig, identityVerificationLevel: "EMAIL_ONLY" }
            : policyConfig,
        tiers: [{ name: text("tier"), totalCapacity: Number(text("capacity")), faceValueCents: amount }]
      };
      const { event, tiers } = await request<{
        event: Omit<EventRecord, "tiers" | "lotteryEntryCount">;
        tiers: EventRecord["tiers"];
      }>("/api/events", { method: "POST", body: JSON.stringify(body) });
      form.reset();
      setName("");
      setCustomSlug(undefined);
      setPolicy("");
      setResult(t.created);
      await onCreated({ ...event, tiers, lotteryEntryCount: 0 });
    } catch (e) {
      setError(displayError(t, e, t.siteUpdateError));
    } finally {
      setBusy(false);
    }
  }
  const ticketFields = (
    <>
      <label>
        {t.tier}
        <input name="tier" defaultValue={t.general} required />
      </label>
      <label>
        {t.currency}
        <select value={currency} onChange={(e) => setCurrency(e.target.value)}>
          {SUPPORTED_CURRENCIES.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      </label>
      <label>
        {t.faceValue} ({currency})
        <input
          name="price"
          type="number"
          readOnly={free}
          defaultValue={free ? "0" : undefined}
          min="0"
          step={decimals === 0 ? 1 : 0.01}
          required
        />
      </label>
    </>
  );
  return (
    <details open={expanded} className="work-card work-create">
      <summary>{t.createEvent}</summary>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit(e.currentTarget);
        }}
        className="work-fields"
      >
        <p>{free ? t.freeGuide : t.createHint}</p>
        <div className="work-pair">
          <label>
            {t.eventName}
            <input
              name="name"
              minLength={2}
              maxLength={100}
              required
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </label>
          <div>
            <label>
              {t.slug}
              <input
                name="slug"
                value={slug}
                onChange={(e) => setCustomSlug(e.target.value)}
                placeholder="summer-show"
                pattern="[a-z0-9][a-z0-9\-]{1,100}"
                autoCapitalize="none"
                spellCheck={false}
                title={t.slugHint}
                aria-invalid={duplicate || undefined}
                required
              />
            </label>
            {duplicate && <p role="alert">{t.slugTaken}</p>}
            {free && customSlug !== undefined && (
              <button type="button" className="guide-reset" onClick={() => setCustomSlug(undefined)}>
                {t.suggestSlug}
              </button>
            )}
          </div>
          <label>
            {t.city}
            <input name="city" minLength={2} required />
          </label>
          <label>
            {t.venue}
            <input name="venue" minLength={2} required />
          </label>
          <label>
            {t.start}
            <input type="datetime-local" name="start" required />
          </label>
          <label>
            {t.capacity}
            <input type="number" name="capacity" required min={1} max={1000000} />
          </label>
          <label>
            {t.policy}
            <select name="policy" required value={policy} onChange={(event) => setPolicy(event.target.value)}>
              <option value="" disabled>
                {t.choosePolicy}
              </option>
              {Object.entries(POLICY_PRESETS).map(([key, p]) => (
                <option value={key} key={key}>
                  {p.jurisdictionCode} ·{" "}
                  {new Intl.DisplayNames([locale], { type: "region" }).of(
                    p.jurisdictionCode.startsWith("US-")
                      ? "US"
                      : p.jurisdictionCode === "UK"
                        ? "GB"
                        : p.jurisdictionCode.replace("EU-", "")
                  )}
                </option>
              ))}
            </select>
          </label>
          {POLICY_PRESETS[policy as keyof typeof POLICY_PRESETS]?.identityVerificationLevel ===
            "SMS_CARRIER_VERIFIED" && (
            <label key={policy} className="entry-method">
              <input type="checkbox" name="emailOnly" /> {t.emailOnly}
            </label>
          )}
          <label>
            {t.allocation}
            <select name="allocation" defaultValue={directOnly ? "DIRECT" : "LOTTERY"}>
              {!directOnly && <option value="LOTTERY">{t.lottery}</option>}
              {directAvailable && <option value="DIRECT">{t.directSale}</option>}
            </select>
          </label>
          {!free && ticketFields}
        </div>
        {free && (
          <details className="guide-tickets">
            <summary>{t.ticketOptions} · {currency} 0</summary>
            <div className="work-pair">{ticketFields}</div>
          </details>
        )}
        {error && <p role="alert">{error}</p>}
        {result && <p role="status">{result}</p>}
        <button disabled={busy || duplicate} className="work-primary">
          {t.publishEvent}
        </button>
      </form>
    </details>
  );
}
