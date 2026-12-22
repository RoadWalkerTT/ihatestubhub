import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { deploymentSettings, verifySession } from "./deployed-pilot.mjs";

const random = () => randomUUID().replaceAll("-", "");
const origin = "https://pilot.example.invalid";

test("deployment requires a dedicated sandbox, one inbox and a separate HTTPS delivery token", () => {
  const key = "sk_test_" + random();
  const account = "acct_" + random();
  const email = random() + "@example.invalid";
  const url = "https://relay.example.invalid/send";
  const token = randomUUID();
  const env = {
    TICKET_TRIAL_TEST_KEY: key, TICKET_TRIAL_ACCOUNT_ID: account,
    PILOT_INBOX: " " + email.toUpperCase() + " ", PILOT_OTP_DELIVERY_URL: url, PILOT_OTP_DELIVERY_TOKEN: token
  };
  assert.deepEqual(deploymentSettings(env), { email, mail: { url, token } });
  for (const change of [
    { TICKET_TRIAL_ACCOUNT_ID: undefined }, { TICKET_TRIAL_TEST_KEY: "sk_live_" + random() },
    { TICKET_TRIAL_TEST_KEY: "rkcs_test_" + random() },
    { STRIPE_SECRET_KEY: key }, { HOSTING_STRIPE_ACCOUNT_ID: account },
    { PILOT_INBOX: undefined }, { PILOT_INBOX: email + "," + email },
    { PILOT_OTP_DELIVERY_TOKEN: " " }, { PILOT_OTP_DELIVERY_TOKEN: key },
    { PILOT_OTP_DELIVERY_TOKEN: " " + key + " " },
    { PILOT_OTP_DELIVERY_URL: undefined }, { PILOT_OTP_DELIVERY_URL: url.replace("https:", "http:") },
    { PILOT_OTP_DELIVERY_URL: url.replace("//", "//" + token + "@") },
    { PILOT_OTP_DELIVERY_URL: url + "?key=" + token }, { PILOT_OTP_DELIVERY_URL: url + "#" + email }
  ]) {
    assert.throws(() => deploymentSettings({ ...env, ...change }), error =>
      ![email, token, key].some(value => error.message.includes(value)));
  }
});

function fixture() {
  const sale = { id: randomUUID(), sessionId: "cs_test_" + random() };
  const back = origin + "/?checkout=" + sale.id;
  const intent = {
    id: "pi_" + random(), livemode: false, status: "succeeded", amount_received: 100,
    currency: "usd", metadata: { checkoutId: sale.id }
  };
  const session = {
    id: sale.sessionId, mode: "payment", livemode: false, amount_total: 100, currency: "usd",
    client_reference_id: sale.id, metadata: { checkoutId: sale.id },
    success_url: back, cancel_url: back + "&cancelled=1"
  };
  const unpaid = {
    ...session, status: "open", payment_status: "unpaid", url: "https://checkout.stripe.com/" + random() + "#test"
  };
  const paid = { ...session, status: "complete", payment_status: "paid", payment_intent: intent };
  const verify = (response, settled) => {
    const stripe = { checkout: { sessions: {
      async retrieve(id, options) {
        assert.equal(id, sale.sessionId);
        assert.deepEqual(options, { expand: ["payment_intent"] });
        return response;
      }
    } } };
    return verifySession({ stripe, origin, sale }, settled);
  };
  return { verify, unpaid, paid, intent };
}

test("both Checkout reads bind the test amount, reservation and exact return routes", async () => {
  const { verify, paid, unpaid } = fixture();
  for (const change of [
    { id: "cs_test_" + random() }, { livemode: true }, { mode: "setup" }, { amount_total: 101 },
    { currency: "hkd" }, { client_reference_id: randomUUID() }, { metadata: { checkoutId: randomUUID() } },
    { success_url: paid.success_url.replace(origin, "https://other.example.invalid") },
    { cancel_url: paid.success_url }
  ]) {
    await assert.rejects(verify({ ...unpaid, ...change }, false));
    await assert.rejects(verify({ ...paid, ...change }, true));
  }
});

test("only an open, unpaid, Stripe-hosted Checkout can be presented to the fan", async () => {
  const { verify, unpaid } = fixture();
  assert.equal(await verify(unpaid, false), unpaid.url);
  for (const change of [
    { status: "expired" }, { payment_status: "paid" }, { url: null },
    { url: "http://checkout.stripe.com" }, { url: "https://checkout.stripe.com.example.invalid" },
    { url: "https://" + random() + "@checkout.stripe.com" }
  ]) await assert.rejects(verify({ ...unpaid, ...change }, false));
});

test("a complete Checkout needs a matching, successful USD 1 sandbox payment", async () => {
  const { verify, paid, intent } = fixture();
  assert.equal(await verify(paid, true), intent.id);
  await assert.rejects(verify({ ...paid, status: "open" }, true));
  await assert.rejects(verify({ ...paid, payment_status: "unpaid" }, true));
  for (const payment_intent of [
    null, intent.id, { ...intent, livemode: true }, { ...intent, status: "processing" },
    { ...intent, currency: "hkd" }, { ...intent, amount_received: 99 },
    { ...intent, metadata: { checkoutId: randomUUID() } }
  ]) await assert.rejects(verify({ ...paid, payment_intent }, true));
});
