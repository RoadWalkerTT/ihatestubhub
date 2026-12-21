# Team ticket components

Use these components with React 18.2 or 19 and a ticketing site that supports `/embed/v1/events?tiers=1`. The package ships ES modules and TypeScript declarations. The Beta is available from a local npm tarball.

From the project root, run `npm ci` and `npm pack -w @ihatestubhub/react`. In the team website project, install the resulting archive with `npm install /path/to/ihatestubhub-react-0.1.0-beta.1.tgz`.

## Example

Use the exact HTTPS origin of the team's ticket site. This client component loads the public list, shows details for the first event and offers ticket selection.

```tsx
"use client";

import { useEffect, useState } from "react";
import {
  loadEvents, EventList, EventDetails, TicketSelection, type TicketEvent
} from "@ihatestubhub/react";

const site = { origin: "https://tickets.example.invalid", locale: "en" } as const;

export function TeamTickets() {
  const [events, setEvents] = useState<TicketEvent[]>();
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const stop = new AbortController();
    loadEvents(site.origin, { signal: stop.signal })
      .then(setEvents)
      .catch(() => { if (!stop.signal.aborted) setFailed(true); });
    return () => stop.abort();
  }, []);
  if (failed) return <a href={site.origin}>Browse the ticket site</a>;
  if (!events) return <p>Loading tickets…</p>;
  const event = events[0];
  if (!event) return <p>No upcoming events</p>;
  return <>
    <EventList {...site} events={events} />
    <EventDetails {...site} event={event} />
    <TicketSelection {...site} event={event} />
  </>;
}
```

`loadEvents` accepts `event` (slug), `limit` (1–20), `offset` and `signal`. Locale options are `en`, `zh-TW`, `fr`, `de` and `ja`. Style the host classes `.ticket-events`, `.ticket-event` and `.ticket-selection` in the team website's CSS. Keep the origin fixed in your own application. Plain HTTP is available on loopback for development.

The public request omits credentials. Selecting a ticket opens the team's ticketing site with the event slug, language, tier and quantity. A selection does not hold inventory. The ticketing site checks current prices and availability and handles sign-in, verification and checkout. Use the event detail link to check the waitlist for a sold-out paid tier.
