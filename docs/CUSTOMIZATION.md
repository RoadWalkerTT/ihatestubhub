# Customize the ticket website

A standalone deployment has one website. With [company routing](COMPANIES.md), each API supplies its own public defaults and published website. Standalone operators can change the branding and available screens by restarting the web and API processes with the same `SITE_CONFIG_JSON` value. The same build works for different venues. Leaving the value empty or using `{}` restores the original site.

**Everything in this JSON is public.** Visitors can read it, and cloud deployment plans can contain it. Keep credentials, signed URLs, private contact details and personal identifiers out of the file. The application accepts only the fields below. It treats custom copy as text.

If you already have a website, [embed an event list or ticket button](EMBEDDING.md) or use the browser SDK for your own layout.

## Visual editor

The [organizer studio](ORGANIZER.md) can import this configuration and publish a database-backed override. The override takes precedence over environment settings. Publishing and rollback update subsequent page loads. `home.sections` accepts the three values `hero`, `trust` and `events` exactly once in the desired order. Older configurations keep the original order.

Administrators can use [Get started](ORGANIZER.md#publish-your-first-free-event) or **Site editor → Templates**. A template sets the website name, theme, homepage text, section order and a locally served banner from `/templates/`. It preserves the logo, navigation, footer, event artwork, feature settings, language and currency. Use a theme preset in the editor to change just the appearance.

The starter text uses the public site language when you apply the template. Changing the studio language leaves it alone. If you later change the public language, edit the text or reapply the template and review the replacement before saving.

## Versioned theme packages

Try [Matchday](../examples/themes/matchday.json), a reusable green and lime theme with an arrival notice and a gate FAQ. Download the JSON file, then open **Site editor → Apply theme file**. This replaces the appearance and any extensions supplied in the file. It keeps the site name, logo, language, currency, homepage content and order, artwork, navigation, footer and feature settings. **Import** replaces the whole website configuration, so reserve it for full-site files.

Review both previews and open **Homepage extensions** to edit the notice, link, questions or answers, or remove a block. Check every link destination, font source and instruction against your venue. Custom text stays in the language you supply. **Undo** discards the last edit. Save a private draft before publishing. After publication, **Roll back** restores the previous website, including its extension list.

For a new deployment, the same example is valid as the entire public configuration. [Build the core package](../README.md#quickstart-zero-docker-local-development), then check it locally.

```sh
SITE_CONFIG_JSON="$(cat examples/themes/matchday.json)" npm run site:check
```

### Version 1 contract

Each theme package is a JSON object with a required `theme` and optional `extensions`. The two interfaces have independent numeric versions. These numbers are separate from the application version. Older full-site files can omit `theme.version` and keep their existing appearance. A theme package must specify it. The importer rejects unknown versions, fields and extension types before changing the draft.

| Field | Rules |
| --- | --- |
| `theme` | Set `version` to `1` and use the [appearance settings](#settings) below. Omitted style settings return to their defaults. |
| `extensions` | Up to six objects. Omit this field to preserve existing blocks, provide a list to replace them or use `[]` to clear them. |
| Each extension | Set `version` to `1`. Provide a unique `id` of up to 40 lowercase ASCII letters, digits or hyphens, starting with a letter. Include a `title` of up to 80 characters and a `slot` of `home.top` or `home.bottom`. Items at each position follow file order. |
| `type: "notice"` | Include a `body` of up to 320 characters and an optional `link` using the same public URL and label rules as navigation. |
| `type: "faq"` | Supply one to six `items`, each with a `question` of up to 120 characters and an `answer` of up to 400 characters. |

The website renders these blocks as text with built-in components. Packages cannot install code, add custom CSS or change checkout and entry policies. A block appears only on the homepage.

The [core API](../packages/core/src/site-config.ts) exports `SITE_THEME_VERSION`, `SITE_EXTENSION_VERSION`, `SiteThemeSchema`, `SiteExtensionSchema` and `SiteThemePackageSchema` with the corresponding TypeScript types. Use `applySiteTheme` to validate a JSON package and return a new site configuration. It leaves the original unchanged on failure.

```js
import { readFileSync } from "node:fs";
import { applySiteTheme, parseSiteConfig } from "@ihatestubhub/core";

const site = parseSiteConfig(readFileSync("site.example.json", "utf8"));
const updated = applySiteTheme(site, readFileSync("examples/themes/matchday.json", "utf8"));
```

## Try the example

Run the [quickstart](../README.md#quickstart-zero-docker-local-development) through `npm run build`. From the repository root, copy the sample once and edit the ignored file.

```sh
cp site.example.json site.local.json
export SITE_CONFIG_JSON="$(cat site.local.json)"
npm run site:check
```

Start the [demo API](../README.md#quickstart-zero-docker-local-development) in that terminal. In a second terminal, repeat the `export` command before `npm run dev:web`. Open [localhost:3000](http://localhost:3000) to see Harbor Stage with a teal header, peach buttons and a custom footer. Repeat the export and restart both processes after edits. Run `unset SITE_CONFIG_JSON` in both terminals and restart to restore defaults.

The [example](../site.example.json) covers common settings. A minimal configuration can change just the title and one screen.

```json
{
  "site": { "title": "Community Box Office" },
  "features": { "venueOps": false }
}
```

## Settings

All fields are optional. The [schema](../packages/core/src/site-config.ts) defines length limits and validates the configuration. Invalid JSON, misspelled keys and unsupported values fail validation. `npm run site:check` reports the affected section without printing its contents.

| Field | What it changes |
| --- | --- |
| `site.title`, `site.description` | Header name, browser title, search description and social preview text. |
| `site.logo`, `site.favicon` | Header image and browser icon. Set a title as well to replace the default document title. |
| `site.url` | Canonical HTTPS origin, e.g. `https://tickets.example.invalid`. Also used to resolve the social preview image from the banner or logo. |
| `site.locale` | Initial language. Choose `en` (default), `zh-TW`, `fr`, `de` or `ja`. Visitors can switch built-in translations. Custom text and link labels stay as supplied. |
| `site.currency` | `USD` (default), `EUR`, `GBP`, `JPY`, `TWD` or `AUD`. Applies to new `POST /api/events` requests that omit currency and to account amounts without a currency code. |
| `theme.primary`, `theme.accent` | Six-digit hex colors. Use a dark primary and a light accent, then check contrast on buttons and headings. |
| `theme.font`, `theme.fontUrl` | Choose `default`, `system`, `rounded` or `serif`. A public `.woff2` file overrides the preset. Only the default preset loads Google Fonts. |
| `theme.borderRadius` | Base corner radius in whole pixels from 0 to 32. |
| `theme.version`, `extensions` | Opt into [versioned appearance and homepage extensions](#versioned-theme-packages). |
| `home.kicker`, `home.heading`, `home.highlight`, `home.subtitle` | Small headline badge, heading, accent phrase and supporting copy. A custom heading can stand alone. |
| `home.banner` | Background image behind the homepage heading and ticket preview. |
| `eventArtwork` | Map each event slug from `GET /api/events` to an image for its home and marketplace cards. Other cards keep the default artwork. |
| `navigation` | Ordered list of up to six unique entries. Include `"home"`. Other choices are `"marketplace"`, `"tickets"`, `"account"`, `"ops"` and link objects. |
| `footer.text`, `footer.links`, `footer.social` | Footer message, up to eight ordinary links and six social links. An empty footer is hidden. |

Use link objects such as `{"label":"Help","href":"https://help.example.invalid/"}`. Link destinations must already exist. Assets and links accept root-relative paths and public HTTPS URLs with simple paths. Avoid query strings, fragments, spaces and embedded credentials. For remote fonts, enable cross-origin access from the site.

**Currency never converts money.** An event keeps its own currency throughout checkout and resale. The account credit balance is a single value without a currency tag. Use a consistent currency for store credit and review existing balances before changing the default.

## Feature visibility

Each flag under `features` defaults to `true` and takes precedence over the navigation list. Omitting a navigation item only removes its menu entry. Use a flag to hide the associated controls across the website.

| Set to `false` | Result |
| --- | --- |
| `wallet` | Hides the ticket wallet, pass preview and checkout link to tickets. Provide another way to claim and access tickets before turning this off. |
| `marketplace` | Hides event browsing and new resale listings. Existing transfers, claims and listing withdrawals remain accessible in the wallet. |
| `lottery` | Shows only drawn events for new marketplace requests. Hides draw and verification controls. Existing passes and claims remain accessible in the wallet. |
| `venueOps` | Hides venue controls on the public website. The separate staff and organizer sign-in routes remain available. |

These flags control the interface. The API still enforces roles, face-value limits and event policies. Configure authorization independently.

The example theme hides venue operations. To [scan at the door](VENUE_SCANNING.md), set `features.venueOps` to `true` and include `"ops"` in the custom `navigation` list. Staff still need a valid session.

## Assets, hosting and domains

With local Next.js, put public assets under the ignored `apps/web/public/branding/` directory before startup. Reference a file named `logo.svg` as `/branding/logo.svg`. The Docker images exclude local files. For cloud hosting, use HTTPS asset URLs or serve `/branding/` through your own entry point.

Docker Compose reads the exported setting when you run `docker compose up`. For local artwork, you can copy public files into a newly created container before starting the server. After [setting a local database password](../README.md#docker-compose-and-cloud-deployments), run the following from the repository root.

```sh
docker compose create --build
docker compose cp ./apps/web/public/branding/. web:/app/apps/web/public/branding/
docker compose up -d --no-recreate
```

Use files readable by the container's unprivileged user. Repeat the copy when the container is replaced.

For [Google Cloud, AWS or Azure](MULTICLOUD.md), run `npm run site:check` first, then export `TF_VAR_site_config_json="$SITE_CONFIG_JSON"` before planning. Terraform passes the same public JSON to both containers.

For your own domain, configure DNS and a certificate at your HTTPS entry point, route the site and `/api-proxy/*` to the web container, and set `site.url` to the resulting origin. Setting the URL only changes metadata. The supplied cloud templates keep ingress private. Review the [deployment checklist](DEPLOYMENT.md#production-go-live-checklist) before enabling public access.
