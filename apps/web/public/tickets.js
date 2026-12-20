// FairTickets browser SDK. Serve this file from the ticketing website.
(function () {
  "use strict";
  const origin = new URL(document.currentScript.src).origin;
  const mounted = new WeakMap();

  function catalogUrl(path, { event, limit, offset } = {}) {
    const url = new URL(path, origin);
    if (event !== undefined) {
      if (typeof event !== "string" || !event.trim() || event.length > 160) {
        throw new TypeError("Expected an event slug.");
      }
      url.searchParams.set("event", event);
    }
    if (limit !== undefined) {
      if (!Number.isInteger(limit) || limit < 1 || limit > 20) {
        throw new RangeError("Expected a limit from 1 to 20.");
      }
      url.searchParams.set("limit", String(limit));
    }
    if (offset !== undefined) {
      if (!Number.isSafeInteger(offset) || offset < 0) throw new RangeError("Expected a non-negative offset.");
      url.searchParams.set("offset", String(offset));
    }
    return url;
  }

  function eventUrl(slug, locale) {
    if (!slug) throw new TypeError("Expected an event slug.");
    const url = catalogUrl("/", { event: slug });
    if (locale) url.searchParams.set("locale", locale);
    return url.href;
  }

  async function listEvents(options) {
    const response = await fetch(catalogUrl("/embed/v1/events", options), {
      credentials: "omit", referrerPolicy: "no-referrer", redirect: "error"
    });
    if (!response.ok) throw new Error("Could not load the ticket catalog.");
    const { events } = await response.json();
    return events.map(event => ({
      ...event,
      artwork: event.artwork ? new URL(event.artwork, origin).href : null,
      url: eventUrl(event.slug, options?.locale)
    }));
  }

  function mount(target, options = {}) {
    const host = typeof target === "string" ? document.querySelector(target) : target;
    if (!(host instanceof HTMLElement)) throw new TypeError("Expected a widget container.");
    const url = catalogUrl("/embed", options);
    if (options.locale) url.searchParams.set("locale", options.locale);
    if (options.layout !== undefined) {
      if (options.layout !== "button" || !options.event) {
        throw new TypeError("The button layout requires an event slug.");
      }
      url.searchParams.set("layout", "button");
    }
    const frame = document.createElement("iframe");
    frame.src = url.href;
    frame.title = options.title || "Tickets";
    frame.referrerPolicy = "no-referrer";
    frame.style.cssText = "display:block;border:0;width:100%;";
    frame.height = options.layout ? "64" : options.event ? "220" : "480";

    function resize(message) {
      if (message.origin !== origin || message.source !== frame.contentWindow ||
          message.data?.type !== "fairtickets:resize") return;
      const height = message.data.height;
      if (Number.isInteger(height) && height > 0 && height <= 12000) frame.height = String(height);
    }

    function destroy() {
      window.removeEventListener("message", resize);
      frame.remove();
      if (mounted.get(host) === destroy) mounted.delete(host);
    }

    mounted.get(host)?.();
    mounted.set(host, destroy);
    window.addEventListener("message", resize);
    host.replaceChildren(frame);
    return { frame, destroy };
  }

  window.FairTickets = Object.freeze({ mount, listEvents, eventUrl });

  function initialize() {
    for (const host of document.querySelectorAll("[data-fair-tickets]")) {
      if (mounted.has(host)) continue;
      const { event, limit, offset, layout, locale, title } = host.dataset;
      try {
        mount(host, {
          event, layout, locale, title,
          limit: limit === undefined ? undefined : Number(limit),
          offset: offset === undefined ? undefined : Number(offset)
        });
      } catch (error) {
        // Preserve the fallback link and let other widgets initialize.
        console.error("FairTickets", error.message);
      }
    }
  }
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", initialize, { once: true });
  } else {
    initialize();
  }
})();
