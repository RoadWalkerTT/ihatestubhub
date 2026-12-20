import { useState } from "react";
import { getCurrencySpec, POLICY_PRESETS, SUPPORTED_CURRENCIES } from "@ihatestubhub/core";
import { request } from "@/lib/api";

export function CreateEvent({ onCreated }: { onCreated: () => Promise<void> }) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState("");
  const [error, setError] = useState("");
  const [currency, setCurrency] = useState("USD");
  const decimals = getCurrencySpec(currency).decimals;

  async function submit(form: HTMLFormElement) {
    setBusy(true);
    setError("");
    setResult("");
    try {
      const data = new FormData(form);
      const text = (name: string) => String(data.get(name) ?? "").trim();
      const startsAt = new Date(text("start"));
      if (!Number.isFinite(startsAt.getTime()) || startsAt.getTime() <= Date.now())
        throw new Error("Choose a future date and time.");
      const price = text("price");
      if (!(decimals === 0 ? /^\d+$/ : /^\d+(\.\d{1,2})?$/).test(price))
        throw new Error("Check the number of decimal places for this currency.");
      const amount = Math.round(Number(price) * 10 ** decimals);
      if (!Number.isSafeInteger(amount) || amount > 2147483647) throw new Error("Check the ticket price.");
      const policyConfig = POLICY_PRESETS[text("policy") as keyof typeof POLICY_PRESETS];
      const body = {
        name: text("name"),
        city: text("city"),
        venueName: text("venue"),
        slug: text("slug"),
        startsAt: startsAt.toISOString(),
        currency,
        policyConfig,
        tiers: [{ name: text("tier"), totalCapacity: Number(text("capacity")), faceValueCents: amount }]
      };
      await request("/api/events", { method: "POST", body: JSON.stringify(body) });
      form.reset();
      setResult("Event created. Select it below to invite gate staff.");
      await onCreated();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <details className="work-card work-create">
      <summary>Create an event</summary>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit(e.currentTarget);
        }}
        className="work-fields"
      >
        <p>
          Create a public event with one ticket tier. Check the policy preset, currency and venue time before
          publishing.
        </p>
        <div className="work-pair">
          <label>
            Event name
            <input name="name" minLength={2} maxLength={100} required />
          </label>
          <label>
            Website slug
            <input name="slug" placeholder="summer-show" pattern="[a-z0-9][a-z0-9\-]{1,100}" required />
          </label>
          <label>
            City
            <input name="city" minLength={2} required />
          </label>
          <label>
            Venue
            <input name="venue" minLength={2} required />
          </label>
          <label>
            Start in this device’s time zone
            <input type="datetime-local" name="start" required />
          </label>
          <label>
            Policy preset
            <select name="policy" required defaultValue="">
              <option value="" disabled>
                Choose a preset
              </option>
              {Object.entries(POLICY_PRESETS).map(([key, p]) => (
                <option value={key} key={key}>
                  {p.jurisdictionCode} · {key.replaceAll("_", " ")}
                </option>
              ))}
            </select>
          </label>
          <label>
            Ticket tier
            <input name="tier" defaultValue="General admission" required />
          </label>
          <label>
            Capacity
            <input type="number" name="capacity" required min={1} max={1000000} />
          </label>
          <label>
            Currency
            <select value={currency} onChange={(e) => setCurrency(e.target.value)}>
              {SUPPORTED_CURRENCIES.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
          </label>
          <label>
            Face value ({currency})
            <input name="price" type="number" min="0" step={decimals === 0 ? 1 : 0.01} required />
          </label>
        </div>
        {error && <p role="alert">{error}</p>}
        {result && <p role="status">{result}</p>}
        <button disabled={busy} className="work-primary">
          Publish event
        </button>
      </form>
    </details>
  );
}
