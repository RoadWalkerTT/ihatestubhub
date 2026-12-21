// This code runs only on the operator host. An authenticated admin starts
// Stripe Checkout, then explicitly grants the displayed terms after returning.
import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual as same } from "node:util";
import { z } from "zod";
import { hostingSummary, hostingPlan } from "@ihatestubhub/core";
import { saveBook, stopCollection, paymentSummary } from "./billing-store.mjs";
import { collector, scope, testScope, verifyProvider } from "./hosting-stripe.mjs";
import { contested } from "./hosting-adjustments.mjs";

const revision = z.uuid();
const command = z.discriminatedUnion("action", [
  z.strictObject({ revision, action: z.enum(["setup", "withdraw", "discard", "sync"]) }),
  z.strictObject({
    revision,
    action: z.literal("approve"),
    accepted: z.literal(true),
    period: z.string(),
    plan: hostingPlan
  }),
  z.strictObject({ revision, action: z.enum(["authenticate", "retry", "request-refund"]), invoice: z.uuid() })
]);
function check(ok) {
  if (!ok) throw new Error("Review the hosting plan and refresh before retrying.");
}
function approvable(loaded, now) {
  const { plan, renewal } = hostingSummary(loaded.account, now);
  return (
    !!plan && same(plan, renewal) && !Object.values(loaded.book.collection?.attempts ?? {}).some(contested)
  );
}

export function consentService(file, id, locked, provider, origin, clock = Date.now) {
  const { accountId, stripe } = provider;
  const project = locked(id, (entry) => testScope(file, entry).account.project);
  const access = (fn) =>
    locked(id, (entry) => {
      const loaded = testScope(file, entry);
      check(
        loaded.account.project === project &&
          (!loaded.book.studio || loaded.book.studio.accountId === accountId) &&
          (!loaded.book.collection || loaded.book.collection.accountId === accountId)
      );
      return fn(loaded);
    });
  const actorFor = (identity) =>
    createHash("sha256")
      .update(project + ":" + identity)
      .digest("hex");

  // Entering this mode permanently removes the CLI-only test-card shortcut.
  function initialize() {
    access((loaded) => {
      if (loaded.book.studio) return;
      const { collection } = loaded.book;
      if (collection) collection.enabled = false;
      loaded.book.studio = {
        accountId,
        revision: randomUUID(),
        history: [],
        ...(collection && { customer: collection.customer })
      };
      saveBook(loaded, false);
    });
  }
  function view(identity) {
    return access((loaded) => {
      const { studio, collection } = loaded.book;
      const { pending } = studio;
      const now = clock();
      const { period } = hostingSummary(loaded.account, now);
      return {
        revision: studio.revision,
        enabled: !!collection?.enabled,
        last4: collection?.enabled ? studio.last4 : undefined,
        eligible: approvable(loaded, now),
        pending: !!pending,
        canApprove:
          !!pending &&
          pending.actor === actorFor(identity) &&
          pending.period === period &&
          pending.expires > now &&
          approvable(loaded, now),
        approvedAt: collection?.enabled ? studio.history.at(-1)?.at : undefined,
        invoices: Object.fromEntries(
          Object.entries(collection?.attempts ?? {}).map(([key, row]) => [
            key,
            {
              ...paymentSummary(row),
              ...(row.status === "action_required" && {
                canAuthenticate: (row.method ?? collection.method) === collection.method
              })
            }
          ])
        )
      };
    });
  }
  async function verifiedMethod(studio, metadata) {
    const { pending, customer } = studio;
    const session = await stripe.checkout.sessions.retrieve(pending.session, {
      expand: ["setup_intent.payment_method"]
    });
    const setup = session.setup_intent;
    const method = setup?.payment_method;
    check(
      session.id === pending.session &&
        session.mode === "setup" &&
        session.status === "complete" &&
        session.livemode === false &&
        session.customer === customer &&
        session.client_reference_id === studio.revision &&
        Object.entries(metadata).every(([k, v]) => session.metadata?.[k] === v) &&
        setup?.object === "setup_intent" &&
        setup.livemode === false &&
        setup.status === "succeeded" &&
        setup.usage === "off_session" &&
        setup.customer === customer &&
        method?.object === "payment_method" &&
        method.type === "card" &&
        method.livemode === false &&
        method.customer === customer &&
        /^\d{4}$/.test(method.card?.last4 ?? "")
    );
    return method;
  }

  // A Checkout cancellation also returns to the studio. Only offer the
  // checkbox for a completed setup belonging to this signed-in organizer.
  async function preview(identity) {
    const before = view(identity);
    if (!before.canApprove) return before;
    const loaded = access((row) => row);
    let pendingLast4;
    try {
      const method = await verifiedMethod(loaded.book.studio, scope(loaded));
      pendingLast4 = method.card.last4;
    } catch {
      // Leave cancellation and withdrawal available during a provider outage.
    }
    const current = view(identity);
    if (!pendingLast4 || !current.canApprove || before.revision !== current.revision)
      return { ...current, canApprove: false };
    return { ...current, pendingLast4 };
  }

  async function perform(input, identity, recheck) {
    const args = command.parse(input);
    const actor = actorFor(identity);
    const read = (fn) =>
      access((loaded) => {
        check(loaded.book.studio.revision === args.revision);
        return fn(loaded);
      });
    const loaded = read((value) => value);
    const { studio, collection } = loaded.book;
    const { period, plan } = hostingSummary(loaded.account, clock());
    if (args.action === "withdraw" || args.action === "discard" || args.action === "request-refund") {
      read((next) => {
        const book = next.book;
        if (args.action === "withdraw") stopCollection(book, "withdraw", clock(), actor);
        else if (args.action === "discard") {
          check(book.studio.pending);
          delete book.studio.pending;
          book.studio.revision = randomUUID();
        } else {
          const row = book.collection?.attempts[args.invoice];
          check(row?.status === "paid" && !row.refund && !contested(row) && row.dispute !== "lost");
          row.refund = "requested";
          row.requestedBy = actor;
        }
        saveBook(next, false);
      });
      return {};
    }
    if (args.action === "sync" || args.action === "authenticate" || args.action === "retry") {
      const client = collector(file, id, locked, provider, clock);
      const [result] = await client.sync(args.action, args.invoice, recheck);
      if (args.action === "authenticate" && result.startsWith("https://invoice.stripe.com/")) {
        await recheck();
        return { redirect: result };
      }
      return {};
    }
    check(plan && approvable(loaded, clock()));
    await verifyProvider(provider);
    const metadata = scope(loaded);
    const customer =
      studio.customer ??
      (
        await stripe.customers.create(
          { metadata },
          { idempotencyKey: metadata.purpose + ":" + project + ":customer" }
        )
      ).id;
    const owner = await stripe.customers.retrieve(customer);
    check(
      owner.id === customer &&
        owner.livemode === false &&
        Object.entries(metadata).every(([k, v]) => owner.metadata?.[k] === v)
    );
    if (!studio.customer) provider.onTestCustomer?.(customer);
    const persist = async (action) => {
      await recheck();
      read((next) => {
        check(
          approvable(next, clock()) &&
            same(next.account.changes, loaded.account.changes) &&
            hostingSummary(next.account, clock()).period === period
        );
        action(next.book);
        saveBook(next, false);
      });
    };
    if (args.action === "setup") {
      check(!studio.pending);
      const nonce = randomUUID();
      const back = origin + "/organizer?hosting=return";
      const session = await stripe.checkout.sessions.create(
        {
          mode: "setup",
          allowed_payment_method_types: ["card"],
          customer,
          currency: plan.currency.toLowerCase(),
          client_reference_id: nonce,
          metadata,
          success_url: back,
          cancel_url: back,
          expires_at: Math.floor(clock() / 1000) + 3600
        },
        { idempotencyKey: "hosting-setup:" + nonce }
      );
      const url = new URL(session.url);
      check(
        session.livemode === false &&
          session.mode === "setup" &&
          session.customer === customer &&
          session.client_reference_id === nonce &&
          url.origin === "https://checkout.stripe.com" &&
          !url.username &&
          !url.password
      );
      await persist((book) => {
        book.studio.customer = customer;
        book.studio.revision = nonce;
        book.studio.pending = {
          session: session.id,
          actor,
          plan,
          period,
          expires: session.expires_at * 1000
        };
      });
      return { redirect: url.href };
    }
    const pending = studio.pending;
    check(
      args.action === "approve" &&
        pending?.actor === actor &&
        pending.period === period &&
        pending.expires > clock() &&
        args.period === period &&
        same(args.plan, plan) &&
        same(pending.plan, plan)
    );
    const method = await verifiedMethod(studio, metadata);
    await persist((book) => {
      check(pending.expires > clock());
      const prior = book.collection;
      const attempts = prior?.attempts ?? {};
      // Pin old invoices to their original payment, including pre-upgrade snapshots.
      for (const row of Object.values(attempts)) {
        row.method ??= prior.method;
        row.original ??= row.method;
      }
      book.collection = {
        accountId,
        customer,
        method: method.id,
        enabled: true,
        plan,
        since: period,
        attempts
      };
      book.studio.history.push({
        actor,
        action: collection?.enabled ? "replace" : "grant",
        plan,
        method: method.id,
        period,
        at: clock(),
        revision: studio.revision
      });
      book.studio.last4 = method.card.last4;
      delete book.studio.pending;
      book.studio.revision = randomUUID();
    });
    return {};
  }
  return { initialize, view, preview, perform };
}
