// Exercise the guided runner through the built web proxy, OTP and signed
// callbacks without opening a real hosted page or using a saved profile.
import assert from "node:assert/strict";
import { simulator, signedEvent, testSecret } from "./collection-fixture.mjs";
import { callbackPath } from "./hosting-callbacks.mjs";

export function simulation(origin, login) {
  const { provider, state, payments } = simulator();
  const secret = testSecret();
  let code,
    cookie,
    port,
    stopped = false;
  async function api(path, body) {
    const response = await fetch(origin + "/api-proxy/api/" + path, {
      method: body ? "POST" : "GET",
      headers: { ...(cookie && { cookie }), ...(body && { origin, "content-type": "application/json" }) },
      body: body && JSON.stringify(body)
    });
    assert.ok(response.ok, path + " returned " + response.status);
    if (path.endsWith("/verify")) cookie = response.headers.get("set-cookie").split(";")[0];
    return response.json();
  }
  const hosting = (body) => api("organizer/hosting", body);
  async function enroll(last4) {
    const { collection } = await hosting();
    assert.ok(!collection.pending);
    const { redirect } = await hosting({ action: "setup", revision: collection.revision });
    assert.equal(new URL(redirect).origin, "https://checkout.stripe.com");
    assert.ok(!(await hosting()).collection.canApprove);
    state.completeSetup(last4);
    const preview = await hosting();
    assert.equal(preview.collection.pendingLast4, last4);
    assert.ok(preview.collection.canApprove);
    const { period, plan } = preview.hosting;
    await hosting({ action: "approve", accepted: true, revision: preview.collection.revision, plan, period });
    assert.equal(payments().length, 0);
  }
  async function notify(type) {
    const event = signedEvent(provider, secret, state.invoices[0], type);
    const response = await fetch("http://127.0.0.1:" + port + callbackPath, {
      method: "POST",
      headers: { "stripe-signature": event.signature },
      body: event.body
    });
    assert.equal(response.status, 204);
  }
  return {
    provider,
    forward(value) {
      port = value;
      return {
        secret,
        stop: () => {
          stopped = true;
        }
      };
    },
    deliverCode(value) {
      code = value;
    },
    async step(name) {
      if (name === "grant") {
        const challenge = await api("auth/otp/request", { email: login });
        assert.ok(code && !challenge.devPreviewCode);
        await api("auth/otp/verify", { challengeId: challenge.challengeId, code });
        await enroll("4242");
      } else if (name === "replace") {
        await enroll("3184");
        state.outcome = "action";
      } else if (name === "submitted") {
        await notify("invoice.payment_action_required");
      } else if (name === "authenticate") {
        const { collection } = await hosting();
        const [invoice] = Object.keys(collection.invoices);
        assert.ok(collection.invoices[invoice].canAuthenticate);
        const { redirect } = await hosting({
          action: "authenticate",
          invoice,
          revision: collection.revision
        });
        assert.equal(new URL(redirect).origin, "https://invoice.stripe.com");
        state.charge = {
          payment_method_details: {
            card: {
              last4: "3184",
              three_d_secure: { authentication_flow: "challenge", result: "authenticated" }
            }
          }
        };
        state.finish(state.invoices[0], "paid");
        await notify("invoice.paid");
      } else {
        assert.equal(name, "withdraw");
        const { collection } = await hosting();
        await hosting({ action: "sync", revision: collection.revision });
        await hosting({ action: "withdraw", revision: collection.revision });
        assert.ok(!(await hosting()).collection.enabled);
      }
    },
    check() {
      assert.ok(stopped && state.owner.deleted);
      assert.equal(payments().length, 1);
      assert.equal(state.invoices.length, 1);
    }
  };
}
