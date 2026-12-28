export function requireValid(ok, status = 400) {
  if (!ok) throw new Response(null, { status });
}
export function uuid(value) {
  requireValid(
    typeof value === "string" &&
      /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value),
  );
  return value;
}
export function testRequest(body) {
  // Never forward live cart data, addresses or caller-selected inventory.
  requireValid(Object.keys(body).length === 1);
  return { token: uuid(body.token) };
}
export function money(n, min = 1) {
  requireValid(Number.isSafeInteger(n) && n >= min && n <= 99999999, 422);
  return n;
}
export function sessionEvidence(a, s) {
  requireValid(
    s.livemode === false && s.id?.startsWith("cs_test_") &&
      s.metadata?.scope === "localbites_test" && s.mode === "payment" &&
      s.id === a.session_id &&
      s.client_reference_id === a.id && s.metadata?.attempt === a.id &&
      s.currency === "php" && s.amount_total === money(a.amount, 50),
    409,
  );
  const pi = s.payment_intent;
  if (s.payment_status === "paid") {
    requireValid(
      s.status === "complete" && pi?.status === "succeeded" &&
        pi.livemode === false && pi.metadata?.scope === "localbites_test" &&
        pi.metadata?.attempt === a.id && pi.currency === "php" &&
        pi.amount_received === a.amount &&
        (!a.intent_id || a.intent_id === pi.id),
      409,
    );
    return { state: "paid", intent: pi.id };
  }
  requireValid(s.payment_status === "unpaid", 409);
  return {
    state: s.status === "expired" ? "expired" : "pending",
    intent: pi?.id || null,
  };
}
export function refundEvidence(job, r) {
  requireValid(
    r.object === "refund" && /^re_[A-Za-z0-9]+$/.test(r.id) && r.livemode !== true && r.metadata?.scope === "localbites_test" &&
      r.metadata?.job === job.id && r.currency === "php" &&
      r.payment_intent === job.intent_id && r.amount === money(job.amount) &&
      (!job.refund_id || r.id === job.refund_id),
    409,
  );
  return {
    refund_id: r.id, verified: true,
    amount: r.amount, currency: r.currency, intent: r.payment_intent,
    state: r.status === "succeeded"
      ? "succeeded"
      : ["failed", "canceled"].includes(r.status)
      ? "failed"
      : "pending",
  };
}
export function plannedRefund(job) {
  const amount = money(job.amount);
  requireValid(
    amount <= money(job.remaining) && job.intent_id?.startsWith("pi_"),
    409,
  );
  return {
    payment_intent: job.intent_id,
    amount,
    metadata: { job: uuid(job.id), scope: "localbites_test" },
  };
}
