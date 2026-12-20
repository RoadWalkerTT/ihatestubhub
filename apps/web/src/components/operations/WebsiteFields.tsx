import { useRef } from "react";
import { SUPPORTED_CURRENCIES, type SiteConfig, type SiteView } from "@ihatestubhub/core";
import { LOCALES } from "@/lib/i18n";

const presets = [
  ["Harbor", "#103e42", "#ffd49a", "serif", 12],
  ["Arena", "#0f1d4a", "#f5b800", "system", 18],
  ["Plum", "#422449", "#ffb7be", "rounded", 22],
  ["Grove", "#22422c", "#d1ef82", "system", 6]
] as const;
const views: SiteView[] = ["home", "marketplace", "tickets", "account", "ops"];
const sectionOrder: NonNullable<SiteConfig["home"]["sections"]> = ["hero", "trust", "events"];
const sectionNames = { hero: "Headline", trust: "Ticket guarantees", events: "Featured events" };

function Rows<T>({
  items,
  label,
  onChange
}: {
  items: T[];
  label: (item: T) => string;
  onChange: (items: T[]) => void;
}) {
  const start = useRef<number | null>(null);
  function move(from: number, to: number) {
    if (from === to || to < 0 || to >= items.length) return;
    const next = [...items];
    next.splice(to, 0, ...next.splice(from, 1));
    onChange(next);
  }
  return (
    <div>
      {items.map((item, i) => (
        <div
          key={i}
          className="work-sort"
          draggable
          onDragStart={() => {
            start.current = i;
          }}
          onDragEnd={() => {
            start.current = null;
          }}
          onDragOver={(e) => e.preventDefault()}
          onDrop={(e) => {
            e.preventDefault();
            if (start.current !== null) move(start.current, i);
            start.current = null;
          }}
        >
          <span>⠿ {label(item)}</span>
          <button aria-label={"Move " + label(item) + " up"} disabled={!i} onClick={() => move(i, i - 1)}>
            ↑
          </button>
          <button
            aria-label={"Move " + label(item) + " down"}
            disabled={i === items.length - 1}
            onClick={() => move(i, i + 1)}
          >
            ↓
          </button>
        </div>
      ))}
    </div>
  );
}

export function WebsiteFields({
  config,
  change,
  upload
}: {
  config: SiteConfig;
  change: (next: SiteConfig) => void;
  upload: (file: File, key: "logo" | "banner") => void;
}) {
  const navigation = config.navigation ?? views;
  function patch<G extends keyof SiteConfig>(group: G, values: Partial<SiteConfig[G]>) {
    change({ ...config, [group]: { ...config[group], ...values } });
  }
  function field(group: "site" | "home" | "footer", key: string, label: string, max: number) {
    const value = (config[group] as Record<string, unknown>)[key] as string | undefined;
    const Control = max > 120 && max < 1024 ? "textarea" : "input";
    return (
      <label>
        {label}
        <Control
          value={value ?? ""}
          maxLength={max}
          onChange={(e) => patch(group, { [key]: e.target.value || undefined })}
        />
      </label>
    );
  }
  function asset(key: "logo" | "banner", title: string) {
    return (
      <div>
        {field(key === "logo" ? "site" : "home", key, title + " URL or path", 1024)}
        <label className="work-file">
          Upload {key}
          <input
            type="file"
            aria-label={"Upload " + key}
            accept="image/png,image/webp,image/jpeg"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) upload(file, key);
            }}
          />
        </label>
        <small>PNG, JPG or WebP · 1 MiB</small>
      </div>
    );
  }
  function color(key: "primary" | "accent", label: string, fallback: string) {
    const hex = config.theme[key] ?? fallback;
    return (
      <label>
        {label}
        <span className="work-color">
          <input
            type="color"
            value={hex}
            aria-label={label}
            onChange={(e) => patch("theme", { [key]: e.target.value })}
          />
          <code>{hex.toUpperCase()}</code>
        </span>
      </label>
    );
  }
  function links(group: "links" | "social" | "navigation", title: string, max: number) {
    const items = group === "navigation" ? navigation : config.footer[group];
    const update = (next: typeof navigation) =>
      group === "navigation" ? change({ ...config, navigation: next }) : patch("footer", { [group]: next });
    return (
      <div className="work-fields">
        <b>{title}</b>
        {items.map((item, i) =>
          typeof item === "string" ? null : (
            <div key={i} className="work-link">
              {(["label", "href"] as const).map((key) => (
                <label key={key}>
                  {key === "label" ? "Label" : "Link URL"}
                  <input
                    value={item[key]}
                    onChange={(e) =>
                      update(items.map((row, j) => (i === j ? { ...item, [key]: e.target.value } : row)))
                    }
                  />
                </label>
              ))}
              <button onClick={() => update(items.filter((_, j) => i !== j))}>Remove link</button>
            </div>
          )
        )}
        <button
          disabled={items.length >= max}
          onClick={() => update([...items, { label: "Info", href: "/" }])}
        >
          Add link
        </button>
      </div>
    );
  }
  return (
    <>
      <details open>
        <summary>Brand & theme</summary>
        <div className="work-fields">
          {field("site", "title", "Site name", 55)}
          <div>
            <b>Theme presets</b>
            <div className="work-presets">
              {presets.map(([name, primary, accent, font, borderRadius]) => (
                <button
                  key={name}
                  aria-pressed={
                    config.theme.primary?.toLowerCase() === primary &&
                    config.theme.accent?.toLowerCase() === accent
                  }
                  onClick={() => patch("theme", { primary, accent, font, borderRadius, fontUrl: undefined })}
                >
                  <span style={{ background: primary }}>
                    <i style={{ background: accent }} />
                  </span>
                  {name}
                </button>
              ))}
            </div>
          </div>
          <div className="work-pair">
            {color("primary", "Primary", "#0f1d4a")}
            {color("accent", "Accent", "#f5b800")}
          </div>
          <label>
            Typography
            <select
              value={config.theme.font}
              onChange={(e) =>
                patch("theme", { font: e.target.value as SiteConfig["theme"]["font"], fontUrl: undefined })
              }
            >
              {["default", "serif", "system", "rounded"].map((k) => (
                <option key={k} value={k}>
                  {k}
                </option>
              ))}
            </select>
          </label>
          <label>
            Corner radius · {config.theme.borderRadius ?? "Default"}
            <input
              type="range"
              min="0"
              max="32"
              value={config.theme.borderRadius ?? 16}
              onChange={(e) => patch("theme", { borderRadius: Number(e.target.value) })}
            />
          </label>
          {asset("logo", "Logo")}
        </div>
      </details>
      <details>
        <summary>Homepage</summary>
        <div className="work-fields">
          <b>Drag sections or use the arrows</b>
          <Rows
            items={config.home.sections ?? sectionOrder}
            label={(item) => sectionNames[item]}
            onChange={(sections) => patch("home", { sections })}
          />
          {field("home", "kicker", "Eyebrow", 65)}
          {field("home", "heading", "Heading", 90)}
          {field("home", "highlight", "Highlight", 55)}
          {field("home", "subtitle", "Description", 320)}
          {asset("banner", "Banner")}
        </div>
      </details>
      <details>
        <summary>Navigation & footer</summary>
        <div className="work-fields">
          <Rows
            items={navigation}
            label={(item) => (typeof item === "string" ? item : item.label)}
            onChange={(next) => change({ ...config, navigation: next })}
          />
          {views.slice(1).map((view) => (
            <label key={view} className="work-toggle">
              {view}
              <input
                type="checkbox"
                checked={navigation.includes(view)}
                disabled={navigation.length >= 6 && !navigation.includes(view)}
                onChange={(e) =>
                  change({
                    ...config,
                    navigation: e.target.checked
                      ? [...navigation, view]
                      : navigation.filter((item) => item !== view)
                  })
                }
              />
            </label>
          ))}
          {links("navigation", "Menu links", 6)}
          {field("footer", "text", "Footer text", 180)}
          {links("links", "Footer links", 8)}
          {links("social", "Social links", 6)}
        </div>
      </details>
      <details>
        <summary>Features & region</summary>
        <div className="work-fields">
          {Object.entries({
            wallet: "Ticket wallet",
            marketplace: "Marketplace",
            lottery: "Lottery",
            venueOps: "Venue Ops on public site"
          }).map(([key, label]) => (
            <label key={key} className="work-toggle">
              {label}
              <input
                type="checkbox"
                checked={config.features[key as keyof SiteConfig["features"]]}
                onChange={(e) => patch("features", { [key]: e.target.checked })}
              />
            </label>
          ))}
          <small>Staff can always use the separate /staff sign-in.</small>
          <label>
            Language
            <select
              value={config.site.locale}
              onChange={(e) => patch("site", { locale: e.target.value as SiteConfig["site"]["locale"] })}
            >
              {Object.entries(LOCALES).map(([key, l]) => (
                <option key={key} value={key}>
                  {l.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Currency
            <select
              value={config.site.currency}
              onChange={(e) => patch("site", { currency: e.target.value as SiteConfig["site"]["currency"] })}
            >
              {SUPPORTED_CURRENCIES.map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </label>
          <small>The currency default applies to new events.</small>
        </div>
      </details>
    </>
  );
}
