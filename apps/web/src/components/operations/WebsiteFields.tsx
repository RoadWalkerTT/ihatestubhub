import { useOperations } from "./language";
import { useRef } from "react";
import { SUPPORTED_CURRENCIES, type SiteConfig, type SiteExtension, type SiteView } from "@ihatestubhub/core";
import { LOCALES } from "@/lib/i18n";

const presets = [
  ["harbor", "#103e42", "#ffd49a", "serif", 12],
  ["arena", "#0f1d4a", "#f5b800", "system", 18],
  ["plum", "#422449", "#ffb7be", "rounded", 22],
  ["grove", "#22422c", "#d1ef82", "system", 6]
] as const;
const views: SiteView[] = ["home", "marketplace", "tickets", "account", "ops"];
const sectionOrder: NonNullable<SiteConfig["home"]["sections"]> = ["hero", "trust", "events"];

function Rows<T>({
  items,
  label,
  onChange
}: {
  items: T[];
  label: (item: T) => string;
  onChange: (items: T[]) => void;
}) {
  const { t } = useOperations();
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
          <button
            aria-label={t.moveUp.replace("{name}", () => label(item))}
            disabled={!i}
            onClick={() => move(i, i - 1)}
          >
            ↑
          </button>
          <button
            aria-label={t.moveDown.replace("{name}", () => label(item))}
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

function ExtensionFields({
  extension, update, remove
}: {
  extension: SiteExtension;
  update: (next: SiteExtension) => void;
  remove: () => void;
}) {
  const { t } = useOperations();
  function field(label: string, value: string, max: number, set: (value: string) => void) {
    const Control = max > 120 && max < 1024 ? "textarea" : "input";
    return (
      <label>
        {label}
        <Control value={value} maxLength={max} onChange={e => set(e.target.value)} />
      </label>
    );
  }
  return (
    <div className="work-fields" role="group" aria-label={extension.title}>
      <b>{extension.slot === "home.top" ? t.aboveHome : t.belowHome}</b>
      {field(t.heading, extension.title, 80, title => update({ ...extension, title }))}
      {extension.type === "notice" ? (
        <>
          {field(t.description, extension.body, 320, body => update({ ...extension, body }))}
          {extension.link ? (
            <>
              {field(t.label, extension.link.label, 40, label =>
                update({ ...extension, link: { ...extension.link!, label } }))}
              {field(t.url, extension.link.href, 1024, href =>
                update({ ...extension, link: { ...extension.link!, href } }))}
              <button onClick={() => update({ ...extension, link: undefined })}>{t.removeLink}</button>
            </>
          ) : (
            <button onClick={() => update({ ...extension, link: { label: t.info, href: "/" } })}>
              {t.addLink}
            </button>
          )}
        </>
      ) : extension.items.map((item, index) => {
        const replace = (next: typeof item) =>
          update({ ...extension, items: extension.items.map((row, i) => i === index ? next : row) });
        return (
          <div key={index}>
            {field(t.question, item.question, 120, question => replace({ ...item, question }))}
            {field(t.answer, item.answer, 400, answer => replace({ ...item, answer }))}
          </div>
        );
      })}
      <button onClick={remove}>{t.removeExtension}</button>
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
  const { t } = useOperations();
  const sectionNames = { hero: t.headline, trust: t.guarantees, events: t.featured };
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
  function asset(key: "logo" | "banner") {
    const title = key === "logo" ? t.uploadLogo : t.uploadBanner;
    return (
      <div>
        {field(key === "logo" ? "site" : "home", key, key === "logo" ? t.logoPath : t.bannerPath, 1024)}
        <label className="work-file">
          {title}
          <input
            type="file"
            aria-label={title}
            accept="image/png,image/webp,image/jpeg"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (file) upload(file, key);
            }}
          />
        </label>
        <small>PNG / JPG / WebP · 1 MiB</small>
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
                  {key === "label" ? t.label : t.url}
                  <input
                    value={item[key]}
                    onChange={(e) =>
                      update(items.map((row, j) => (i === j ? { ...item, [key]: e.target.value } : row)))
                    }
                  />
                </label>
              ))}
              <button onClick={() => update(items.filter((_, j) => i !== j))}>{t.removeLink}</button>
            </div>
          )
        )}
        <button
          disabled={items.length >= max}
          onClick={() => update([...items, { label: t.info, href: "/" }])}
        >
          {t.addLink}
        </button>
      </div>
    );
  }
  return (
    <>
      <details open>
        <summary>{t.brand}</summary>
        <div className="work-fields">
          {field("site", "title", t.siteName, 55)}
          <div>
            <b>{t.themes}</b>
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
                  {t[name]}
                </button>
              ))}
            </div>
          </div>
          <div className="work-pair">
            {color("primary", t.primary, "#0f1d4a")}
            {color("accent", t.accent, "#f5b800")}
          </div>
          <label>
            {t.font}
            <select
              value={config.theme.font}
              onChange={(e) =>
                patch("theme", { font: e.target.value as SiteConfig["theme"]["font"], fontUrl: undefined })
              }
            >
              {(["default", "serif", "system", "rounded"] as const).map((k) => (
                <option key={k} value={k}>
                  {k === "default" ? t.defaultFont : t[k]}
                </option>
              ))}
            </select>
          </label>
          <label>
            {t.radius} {config.theme.borderRadius ?? t.defaultFont}
            <input
              type="range"
              min="0"
              max="32"
              value={config.theme.borderRadius ?? 16}
              onChange={(e) => patch("theme", { borderRadius: Number(e.target.value) })}
            />
          </label>
          {asset("logo")}
        </div>
      </details>
      <details>
        <summary>{t.homepage}</summary>
        <div className="work-fields">
          <b>{t.drag}</b>
          <Rows
            items={config.home.sections ?? sectionOrder}
            label={(item) => sectionNames[item]}
            onChange={(sections) => patch("home", { sections })}
          />
          {field("home", "kicker", t.eyebrow, 65)}
          {field("home", "heading", t.heading, 90)}
          {field("home", "highlight", t.highlight, 55)}
          {field("home", "subtitle", t.description, 320)}
          {asset("banner")}
        </div>
      </details>
      {!!config.extensions?.length && (
        <details>
          <summary>{t.extensions}</summary>
          {config.extensions.map(extension => (
            <ExtensionFields
              key={extension.id}
              extension={extension}
              update={next => change({
                ...config, extensions: config.extensions!.map(row => row.id === extension.id ? next : row)
              })}
              remove={() => change({
                ...config, extensions: config.extensions!.filter(row => row.id !== extension.id)
              })}
            />
          ))}
        </details>
      )}
      <details>
        <summary>{t.navFooter}</summary>
        <div className="work-fields">
          <Rows
            items={navigation}
            label={(item) => (typeof item === "string" ? t[item] : item.label)}
            onChange={(next) => change({ ...config, navigation: next })}
          />
          {views.slice(1).map((view) => (
            <label key={view} className="work-toggle">
              {t[view]}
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
          {links("navigation", t.menuLinks, 6)}
          {field("footer", "text", t.footerText, 180)}
          {links("links", t.footerLinks, 8)}
          {links("social", t.socialLinks, 6)}
        </div>
      </details>
      <details>
        <summary>{t.region}</summary>
        <div className="work-fields">
          {Object.entries({
            wallet: t.wallet,
            marketplace: t.marketplace,
            lottery: t.lottery,
            venueOps: t.showOps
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
          <small>{t.staffHintLink}</small>
          <label>
            {t.language}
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
            {t.currency}
            <select
              value={config.site.currency}
              onChange={(e) => patch("site", { currency: e.target.value as SiteConfig["site"]["currency"] })}
            >
              {SUPPORTED_CURRENCIES.map((v) => (
                <option key={v}>{v}</option>
              ))}
            </select>
          </label>
          <small>{t.currencyHint}</small>
        </div>
      </details>
    </>
  );
}
