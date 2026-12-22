# Add tickets to an existing website

The ticket server can display events inside an organizer's website. A visitor who selects an event opens ticket selection in a new tab on the ticketing site. Sign-in, payment, ticket delivery and resale rules stay there. The embed makes no reservation.

Replace `https://tickets.example.invalid` with the **web** origin of your deployment. Use a reachable HTTPS origin in production. To try the [working example](../examples/tickets.html) locally, first start both services from the [quickstart](../README.md#quickstart-zero-docker-local-development). In a separate terminal run `python3 -m http.server 3431 --bind 127.0.0.1 --directory examples` and open [the example](http://127.0.0.1:3431/tickets.html).

## WordPress and Shopify

Both examples use the read-only `/embed` frame. A separate link under the frame works even when the browser blocks embedded content. Neither example loads a third-party script into the host page or needs payment credentials. Configure one trusted ticket hostname per site. Keep the company API private.

### WordPress shortcode

1. On a WordPress site that allows custom plugins, copy [fair-tickets.php](../examples/wordpress/fair-tickets.php) to `wp-content/plugins/fair-tickets/fair-tickets.php`. [Activate the plugin](https://wordpress.org/documentation/article/manage-plugins/) named **FairFirst Tickets**.
2. In [wp-config.php](https://developer.wordpress.org/advanced-administration/wordpress/wp-config/), before WordPress loads, add the following definition. Replace the placeholder with your public HTTPS origin, without a path, port or trailing slash. Keep the file private.

   ```php
   define( 'FAIRFIRST_TICKETS_ORIGIN', 'https://tickets.example.invalid' );
   ```

3. Add a [Shortcode block](https://wordpress.org/documentation/article/shortcode-block/) to a draft page. Use one of these examples per block and preview the page.

   ```text
   [fair_tickets]
   [fair_tickets event="banana-ball-savannah-2026" locale="ja" title="チケット"]
   [fair_tickets event="banana-ball-savannah-2026" layout="button" locale="zh-TW" title="查看門票"]
   ```

The shortcode accepts only the five display options below. A post author cannot override the origin. Missing configuration and invalid options produce no widget. Remove the blocks before deactivating the plugin.

### Shopify theme section

1. Work on a copy of a theme that supports [sections in JSON templates](https://shopify.dev/docs/storefronts/themes/architecture/sections). In the [theme code editor](https://help.shopify.com/en/manual/online-store/themes/customizing-themes/edit-code/edit-theme-code) create `sections/fair-tickets.liquid` and copy the entire [example section](../examples/shopify/fair-tickets.liquid).
2. Replace `tickets.example.invalid` in `assign ticket_host` with the hostname alone. The section adds HTTPS. Save the file.
3. Open the theme editor, select a page template, choose **Add section** and select **FairFirst tickets**. The [section preset](https://shopify.dev/docs/storefronts/themes/architecture/sections/section-schema#presets) exposes display settings. Preview the list, then try an event slug and the single-event button. The editor shows a setup hint while the placeholder remains. Visitors see no unconfigured widget.

For a local theme checkout, run [Shopify Theme Check](https://shopify.dev/docs/api/shopify-cli/theme/theme-check) with `shopify theme check` from its root. This section links to independent ticket listings. It does not create Shopify products, change cart contents or process Shopify orders.

### Options and checks

| Shortcode option | Shopify control | Behavior |
| --- | --- | --- |
| `event` | Event slug | Leave empty for upcoming events. For a single event copy its exact slug from `/embed/v1/events`. |
| `layout` | Layout | `list` shows details. `button` requires a slug. |
| `limit` | Maximum events | 1–20, default 3. The frame scrolls for long lists. |
| `locale` | Ticket language | `en` by default. Also accepts `zh-TW`, `fr`, `de` and `ja`. |
| `title` | Frame title and fallback link | Use a descriptive label in the same language. Defaults to `Tickets`. |

Before publishing, test the frame and fallback link in a mobile preview. Both should open the same event on your ticket site in a new tab. If only the link works, check the [frame policy](#public-catalog-and-hosting) and confirm the reverse proxy allows embedding `/embed`.

To repeat the automated checks, run `npm ci`, `npm run build`, `npx playwright install chromium` and `npm run test:storefronts` with local Docker and `tar` available. The test downloads WordPress and Ruby images and the Liquid gem. It renders WordPress core shortcodes and the Liquid template with section settings, then opens both in Chromium against a local ticket site. It checks lists, details, invalid input, language, new-tab selection and the fallback when frames are blocked. It uses no live accounts. Verify the target theme's editor and policies in preview.

## React components

The [React package and example](../packages/react/README.md) provide `EventList`, `EventDetails`, `TicketSelection` and `loadEvents`. Run `npm pack -w @ihatestubhub/react` in a checkout with dependencies installed. Install the resulting tarball in your team site. The package has not been published to the registry.

A selection opens `/events/<slug>?locale=en&tier=<tier-id>&quantity=2` on the configured ticket origin. The ticketing site loads its own catalog, validates the choice and clears the selection parameters from the address bar. Changing the URL cannot reserve tickets, set prices or authorize a payment. The legacy `/?event=<slug>` links still work.

## Paste an iframe

Use this option when your CMS allows HTML embeds. The frame scrolls if the event list exceeds the chosen height.

```html
<iframe
  title="Upcoming events"
  src="https://tickets.example.invalid/embed?limit=3"
  width="100%" height="640" loading="lazy"
  style="border:0" referrerpolicy="no-referrer">
</iframe>
```

For one event, use `/embed?event=banana-ball-savannah-2026`. For just the ticket link, use `/embed?event=banana-ball-savannah-2026&layout=button`. Replace the sample slug with the event's `slug` from the public catalog. For a link without a frame, point directly to `/?event=banana-ball-savannah-2026`.

## Let the script size the widget

Include the classic script once per host page. Each marked container becomes a separate iframe with the ticket site's [branding](CUSTOMIZATION.md). The script sizes each frame to its content. A plain link provides a fallback if the script cannot load.

```html
<div data-fair-tickets data-limit="3" data-title="Upcoming events">
  <a href="https://tickets.example.invalid/">Browse tickets</a>
</div>
<div data-fair-tickets data-event="banana-ball-savannah-2026"
     data-layout="button" data-locale="fr" data-title="Billetterie"></div>
<script defer src="https://tickets.example.invalid/tickets.js"
        referrerpolicy="no-referrer"></script>
```

| HTML attribute | JavaScript option or iframe parameter | Meaning |
| --- | --- | --- |
| `data-event` | `event` | Exact event slug, up to 160 characters. Omit for a list. |
| `data-limit` | `limit` | Number of events, 1–20. Defaults to 6. |
| `data-offset` | `offset` | Skip this many matching events. Defaults to 0. |
| `data-locale` | `locale` | `en`, `zh-TW`, `fr`, `de` or `ja`. Defaults to the site language and carries over to ticket selection. |
| `data-layout` | `layout` | Use `button` with `event` for a compact link. Omit for event details. |
| `data-title` | `title` | Accessible iframe title. Set the HTML `title` attribute directly on a plain iframe. |

## Use the browser SDK

After the script loads, `window.FairTickets` provides three methods. [TypeScript declarations](../apps/web/public/tickets.d.ts) are included in the repository. A mount accepts a selector or element and replaces its contents. Call `destroy()` when removing the widget in a single-page app.

```js
const widget = FairTickets.mount("#shows", { limit: 4, locale: "de" });
const link = FairTickets.eventUrl("banana-ball-savannah-2026", "de");
// When your view is removed
widget.destroy();
```

To build a completely custom layout, add a container such as `<div id="lineup"></div>` and render the returned data using your own markup and CSS.

```js
async function renderLineup() {
  const container = document.querySelector("#lineup");
  try {
    const events = await FairTickets.listEvents({ limit: 10, offset: 0 });
    const links = events.map(event => {
      const link = document.createElement("a");
      link.href = event.url;
      link.textContent = event.name + " · " + event.venueName;
      const row = document.createElement("p");
      row.append(link);
      return row;
    });
    container.replaceChildren(...links);
    if (!links.length) container.textContent = "No upcoming events.";
  } catch {
    container.textContent = "Tickets are temporarily unavailable.";
  }
}
renderLineup();
```

## Public catalog and hosting

`GET /embed/v1/events?limit=6&offset=0` returns `{ "events": [...] }` with upcoming events in start-time order. `event` filters by slug. An unknown event or a disabled marketplace gives an empty list. Disabling lotteries hides open lotteries. Direct sales require Marketplace and Wallet. Invalid filters return HTTP 400. An unavailable API returns HTTP 502 and the widget offers a retry.

Each item contains `slug`, `name`, `venueName`, `city`, `startsAt`, `entry` (`lottery`, `waitlist` or `direct`), optional artwork as `artwork` or `null`, `currency`, `priceFromMinor` and `decimals`. Divide the lowest face value by `10 ** decimals` to get major units. It does not guarantee inventory or the final checkout amount. The SDK resolves artwork paths and adds an absolute ticket selection `url`.

Add `tiers=1` to include `timeZone`, the per-selection `limit` and public `tiers`. Each tier includes `id`, `name`, `priceMinor` and `available`. Availability excludes current holds for direct sales. It is `null` for lotteries and waitlists. The default feed retains its original fields.

The public feed supports cross-origin reads without credentials. The SDK uses its script origin for all destinations. Keep it on the ticketing origin. An iframe can send its height to the host for resizing. The host checks the frame and origin before using it. No ticket keys, session tokens or payment details are needed on the partner site.

If the host site uses a content security policy, allow the ticket origin in `frame-src` for frames, `script-src` for the SDK and `connect-src` for `listEvents`. Ensure your reverse proxy serves `/events/*`, `/embed`, `/embed/v1/events`, `/tickets.js`, `/_next/*` and any public assets. Keep the full ticketing page outside frames. The supplied cloud templates retain private ingress until you configure an appropriate entry point.
