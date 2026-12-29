import {unifiedItems} from './unified-items.mjs';
import {
  money,
  plannedRefund,
  refundEvidence,
  requireValid as check,
  sessionEvidence,
  testRequest,
  uuid,
} from "./rules.mjs";

import {hostedCheckoutUrl as productionCheckoutUrl} from "./hosted-checkout-url.mjs";

export function paymentHandlers(rpc, verifyAccount, acceptUrl = productionCheckoutUrl) {
  async function checkout(stripe, actor, body, origin) {
    if (body.action === "cancel") {
      const id = uuid(body.attempt);
      const a = await rpc("attempt", { id, actor });
      check(a.buyer_id === actor && a.origin === origin, 403);
      if (a.status !== "pending") return { status: a.status };
      check(a.session_id, 409);
      let session = await stripe.checkout.sessions.retrieve(a.session_id, {
        expand: ["payment_intent"],
      });
      sessionEvidence(a, session);
      if (session.status === "open") {
        await stripe.checkout.sessions.expire(a.session_id, {}, {
          idempotencyKey: "cancel:" + id,
        });
        session = await stripe.checkout.sessions.retrieve(a.session_id, {
          expand: ["payment_intent"],
        });
      }
      const evidence = sessionEvidence(a, session);
      const state = evidence.state === "expired" ? "cancelled" : evidence.state;
      await rpc("record_payment", {
        id,
        session_id: a.session_id,
        ...evidence,
        state,
      });
      return { status: state };
    }
    const fields = testRequest(body);
    await verifyAccount(stripe);
    const a = await rpc("reserve", { actor, fields, origin, minimum: 50 });
    const id = uuid(a.id);
    check(
      a.buyer_id === actor && a.origin === origin && a.status === "pending",
      409,
    );
    const amount = money(a.amount, 50);
    const redirect = origin + "/pages/orders.html?attempt=" + id;
    let session;
    if (a.session_id) {
      session = await stripe.checkout.sessions.retrieve(a.session_id);
    } else {
      const ttl = a.expires_at - Math.floor(Date.now() / 1000);
      check(Number.isInteger(a.expires_at) && ttl >= 1800 && ttl <= 86400, 409);
      session = await stripe.checkout.sessions.create({
        mode: "payment",
        payment_method_types: ["card"],
        client_reference_id: id,
        metadata: { attempt: id, scope: "localbites_test" },
        payment_intent_data: {
          metadata: { attempt: id, scope: "localbites_test" },
        },
        line_items: a.stripe_items ? unifiedItems(a.stripe_items,amount) : [{
          quantity: 1,
          price_data: {
            currency: "php",
            unit_amount: amount,
            product_data: {
              name: "LocalBites TEST — No funds collected. No real fulfillment.",
            },
          },
        }],
        success_url: redirect + "&checkout=return",
        cancel_url: redirect + "&checkout=cancel",
        expires_at: a.expires_at,
      }, { idempotencyKey: "checkout:" + id });
    }
    check(
      session.id.startsWith("cs_test_") && session.status === "open" &&
        acceptUrl(session.url, session.id) && (!a.session_id || a.session_id === session.id),
      409,
    );
    sessionEvidence({ ...a, session_id: session.id }, session);
    await rpc("bind", { id, session_id: session.id, actor });
    return { url: session.url };
  }
  async function refund(stripe, actor, body) {
    const job = await rpc("claim_refund", {
      actor,
      order_id: uuid(body.order_id),
    });
    if (job.done) return { status: job.status };
    return processRefund(stripe, job);
  }
  async function processRefund(stripe, job) {
    if (job.done) return { status: job.status };
    const params = plannedRefund(job);
    let refundId = job.refund_id;
    if (!refundId) {
      // A prior request may have committed remotely even if no response was saved.
      const existing = await stripe.refunds.list({
        payment_intent: job.intent_id, limit: 100,
      });
      check(existing.has_more === false && Array.isArray(existing.data), 409);
      const matches = existing.data.filter(r => r.metadata?.job === job.id);
      check(matches.length <= 1, 409);
      if (matches.length) {
        refundId = matches[0].id;
      } else {
        // Unknown outcome: never reissue a POST, even beyond Stripe key retention.
        if (job.can_create !== true) return { status: "pending", reconciliation: true };
        const session = await stripe.checkout.sessions.retrieve(job.session_id, {
          expand: ["payment_intent"],
        });
        const settled = sessionEvidence({
          id: job.attempt, amount: job.total, session_id: job.session_id,
          intent_id: job.intent_id,
        }, session);
        check(settled.state === "paid" && settled.intent === job.intent_id, 409);
        let committed = 0;
        for (const prior of existing.data) {
          check(prior.payment_intent === job.intent_id && prior.currency === "php" &&
            prior.livemode !== true && prior.metadata?.scope === "localbites_test", 409);
          if (prior.status === "succeeded") committed += money(prior.amount);
          else check(["failed","canceled"].includes(prior.status), 409);
        }
        check(committed === job.total - job.remaining, 409);
        const created = await stripe.refunds.create(params, {
          idempotencyKey: "refund:" + job.id,
        });
        refundId = created.id;
      }
    }
    check(typeof refundId === "string" && /^re_[A-Za-z0-9]+$/.test(refundId), 409);
    // Only a separate authenticated fetch may authorize the database transition.
    const current = await stripe.refunds.retrieve(refundId);
    const evidence = refundEvidence({ ...job, refund_id: refundId }, current);
    const recorded = await rpc("record_refund", { id: job.id, ...evidence });
    check(recorded.ok, 409);
    return { status: recorded.status || evidence.state };
  }
  return { checkout, refund, processRefund };
}
