import {pendingReconciler} from "./pending-reconcile.mjs";
import {HostedCheckoutError,paymentPolicy} from "./minimum-policy.mjs";
import {noSchemaCheckout} from "./minimum-no-schema.mjs";
import {verifyPreviewAccount} from "./sandbox-account.mjs";
const previewPolicy=()=>Deno.env.get("LB_STAGE_ACCOUNT_POLICY")==="pinned-sandbox";
import { paymentHandlers } from "./payments.mjs";
import Stripe from "npm:stripe@18.5.0";
import {
  refundEvidence,
  requireValid as check,
  sessionEvidence,
  uuid,
} from "./rules.mjs";

function env(name) {
  const value = Deno.env.get(name);
  check(value, 503);
  return value;
}
async function database(path, token, body) {
  const service = env("SUPABASE_SERVICE_ROLE_KEY");
  const response = await fetch(env("SUPABASE_URL") + path, {
    headers: {
      apikey: service,
      authorization: "Bearer " + (token || service),
      "content-type": "application/json",
    },
    method: body ? "POST" : "GET",
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(8000),
  });
  check(response.ok, token ? 401 : 503);
  return response.json();
}
// All RPCs are service-only. Each receives one JSON argument.
async function rpc(name, input) {
  const result = await database("/rest/v1/rpc/stripe_" + name, null, {
    payload: input,
  });
  check(result?.ok, result?.limited ? 429 : result?.forbidden ? 403 : 409);
  return result;
}
export function client() {
  check(env("SUPABASE_URL") === env("LB_STAGE_URL"),503);
  const key = env("LB_HOSTED_STRIPE_TEST_KEY");
  check(
    key.startsWith("sk_test_") &&
      env("LB_HOSTED_STRIPE_WEBHOOK_SECRET").startsWith("whsec_"),
    503,
  );
  return new Stripe(key, { maxNetworkRetries: 1, timeout: 8000 });
}
export async function signedEvent(stripe, raw, signature, secret) {
  let event;
  try {
    event = await stripe.webhooks.constructEventAsync(
      raw,
      signature,
      secret,
      300,
      Stripe.createSubtleCryptoProvider(),
    );
  } catch {
    throw new Response(null, { status: 400 });
  }
  const stamp = signature?.match(/(?:^|,)t=(\d+)(?:,|$)/);
  check(stamp && Math.abs(Date.now()/1000 - Number(stamp[1])) <= 300);
  check(event?.object === "event" && event.livemode === false);
  return event;
}
const { checkout, refund, processRefund } = paymentHandlers((name,payload)=>rpc(name==='reserve'?'reserve_unified':name,payload), async (stripe) => {
  if (previewPolicy()) return verifyPreviewAccount(stripe,env,check);
  const account = await stripe.accounts.retrieve();
  check(
    account.charges_enabled &&
      account.capabilities?.card_payments === "active" &&
      account.default_currency === "php" && account.country === "PH",
    503,
  );
  const spec = await stripe.countrySpecs.retrieve(account.country);
  check(spec.supported_payment_currencies.includes("php"), 503);
});
export async function webhook(stripe, req, db = rpc, secret = env("LB_HOSTED_STRIPE_WEBHOOK_SECRET")) {
  check(req.method === "POST", 405);
  const raw = new Uint8Array(await req.arrayBuffer());
  const event = await signedEvent(stripe, raw, req.headers.get("stripe-signature"), secret);
  if (previewPolicy()) await verifyPreviewAccount(stripe,env,check);
  const obj = event.data?.object;
  check(obj && typeof obj.id === "string" && typeof event.type === "string" &&
    typeof event.id === "string" && /^evt_[A-Za-z0-9_.-]+$/.test(event.id));
  check(obj.livemode !== true);
  if (obj.metadata?.scope !== "localbites_test") return "ignored";
  const event_id = event.id;
  async function syncRefund(ref, key, intent) {
    const id = uuid(ref.metadata.job);
    const job = await db("refund_job", { id });
    check(job.id === id && (!intent || job.intent_id === intent), 409);
    const current = await stripe.refunds.retrieve(ref.id);
    check(current.id === ref.id, 409);
    await db("record_refund", {event_id:key, id, ...refundEvidence(job,current)});
  }
  if (["refund.created","refund.updated","refund.failed"].includes(event.type)) {
    check(obj.object === "refund" && /^re_[A-Za-z0-9_]+$/.test(obj.id));
    if (!obj.metadata.job) return "ignored";
    await syncRefund(obj,event_id);
  } else if (event.type === "charge.refunded") {
    check(obj.object === "charge" && /^ch_[A-Za-z0-9_]+$/.test(obj.id));
    if (!obj.metadata.attempt) return "ignored";
    const id = uuid(obj.metadata.attempt);
    const a = await db("attempt",{id});
    check(a.id === id && a.intent_id && a.intent_id === obj.payment_intent,409);
    const charge = await stripe.charges.retrieve(obj.id);
    check(charge.id === obj.id && charge.livemode === false &&
      charge.payment_intent === a.intent_id && charge.currency === "php" &&
      charge.amount === a.amount && charge.metadata?.attempt === id &&
      charge.metadata?.scope === "localbites_test",409);
    // Partial refunds may involve several jobs. Never credit an external refund.
    let count=0;
    for await (const r of stripe.refunds.list({charge:charge.id,limit:100})) {
      if (r.metadata?.scope !== "localbites_test" || !r.metadata.job) continue;
      check(r.charge===charge.id && r.payment_intent===a.intent_id,409);
      await syncRefund(r,event_id+":"+uuid(r.metadata.job),a.intent_id);
      count++;
    }
    if (!count) return "ignored";
  } else if ([
    "checkout.session.completed","checkout.session.expired",
    "checkout.session.async_payment_succeeded","checkout.session.async_payment_failed",
    "payment_intent.succeeded","payment_intent.payment_failed"
  ].includes(event.type)) {
    if (!obj.metadata.attempt) return "ignored";
    const id = uuid(obj.metadata.attempt);
    const a = await db("attempt",{id});
    const intent = event.type.startsWith("payment_intent.");
    check(a.id===id && a.session_id && (intent ? obj.object==="payment_intent" :
      obj.object==="checkout.session" && obj.id===a.session_id),409);
    const s=await stripe.checkout.sessions.retrieve(a.session_id,{expand:["payment_intent"]});
    const evidence=sessionEvidence(a,s);
    if (intent) {
      const pi=s.payment_intent;
      check(pi && obj.id===pi.id && pi.livemode===false &&
        pi.metadata?.scope==="localbites_test" && pi.metadata?.attempt===id &&
        pi.currency==="php" && (!a.intent_id || pi.id===a.intent_id),409);
      if(event.type==="payment_intent.succeeded") check(evidence.state==="paid",409);
    }
    if(event.type==="checkout.session.async_payment_failed" && s.status==="complete" &&
      s.payment_status==="unpaid" && ["canceled","requires_payment_method"].includes(s.payment_intent?.status)){
      evidence.state="failed";
    }
    await db("record_payment",{id,event_id,session_id:s.id,...evidence,
      declined:event.type==="payment_intent.payment_failed" && evidence.state==="pending" &&
        s.payment_intent.status==="requires_payment_method"});
  } else return "ignored";
  return "processed";
}
export async function handle(kind, req) {
  const headers = new Headers({
    "Cache-Control": "no-store",
    "Vary": "Origin",
  });
  try {
    if (kind === "webhook") {
      check(req.method === "POST", 405);
      await webhook(client(), req);
      return new Response(null, { status: 200 });
    }
    const origin = req.headers.get("origin");
    check(
      origin && origin.startsWith("https://") && env("CHECKOUT_ORIGINS").split(",").includes(origin) &&
        /^(https:\/\/|http:\/\/(localhost|127\.0\.0\.1):)/.test(origin),
      403,
    );
    headers.set("Access-Control-Allow-Origin", origin);
    headers.set(
      "Access-Control-Allow-Headers",
      "authorization,apikey,x-client-info,content-type",
    );
    headers.set("Access-Control-Allow-Methods", "POST, OPTIONS");
    if (req.method === "OPTIONS") {
      return new Response(null, { status: 204, headers });
    }
    check(req.method === "POST", 405);
    const token = req.headers.get("authorization")?.match(/^Bearer (\S+)$/i)
      ?.[1];
    check(token, 401);
    const actor = uuid((await database("/auth/v1/user", token)).id);

    const raw = await req.text();
    check(raw.length <= 4096, 413);
    const body = JSON.parse(raw);
    check(body && typeof body === "object");
    const stripe = client();
    if (kind==="checkout" && body.action!=="cancel") {
      check(env("LB_VERIFIED_WEBHOOK_ORIGIN")===origin,503);
      if (body.action==="readiness") {
        check(previewPolicy(),503);
        const state=await database("/rest/v1/rpc/lb_unified_buyer_state",token,{});
        check(state.actor===actor && state.role==="buyer" && state.ready===true,403);
        await verifyPreviewAccount(stripe,env,check);
        return Response.json({test:true,ready:true,...paymentPolicy()},{headers});
      }
    }
    await rpc("admit", { actor, kind });
    if (kind === "refund" && previewPolicy()) await verifyPreviewAccount(stripe,env,check);
    if(kind==="checkout"&&(body.action==="status"||body.action==="cancel")){
      const reconcile=pendingReconciler(rpc,async s=>{if(previewPolicy())await verifyPreviewAccount(s,env,check)});
      const result=await reconcile(stripe,actor,body,origin,env("CHECKOUT_ORIGINS").split(",").map(s=>s.trim()).filter(Boolean));
      return Response.json({...result,test:true},{headers});
    }
    const result = kind === "checkout"
      ? await noSchemaCheckout(checkout,async()=>{
          // Read RPC returns a typed quote, not the mutation envelope {ok:true}.
          const quote=await database("/rest/v1/rpc/stripe_unified_quote_state",null,{payload:{actor,token:body.token}});
          if(!quote||quote.blocked)throw new HostedCheckoutError(quote?.pending?'pending_reconciliation':'checkout_changed','Review the current cart or pending payment in My Orders.',{definitive:!quote?.pending,reservation_created:quote?.pending===true});
          return quote;
        },s=>verifyPreviewAccount(s,env,check))(stripe,actor,body,origin)
      : await refund(stripe, actor, body);
    return Response.json({
      ...result,
      test: true,
      notice: "TEST — No funds collected. No real fulfillment.",
    }, { headers });
  } catch (e) {
    if(e instanceof HostedCheckoutError)return Response.json(e.safe,{status:e.httpStatus,headers});
    const status = e instanceof Response
      ? e.status
      : e instanceof SyntaxError
      ? 400
      : 503;
    return Response.json({ error: "Request could not be processed." }, {
      status,
      headers,
    });
  }
}
// Called by a trusted scheduled process only. No HTTP endpoint.
export async function reconcileOne(stripe = client()) {
  if (previewPolicy()) await verifyPreviewAccount(stripe,env,check);
  const job = await rpc("lease_reconciliation", {});
  if (!job.kind) return false;
  if (job.kind === "refund") {
    await processRefund(stripe, job);
  } else {
    check(job.kind === "reservation", 409);
    const id = uuid(job.id);
    if (!job.session_id) {
      // Never release an unbound attempt before its fixed Stripe expiry.
      check(job.expires_at < Math.floor(Date.now() / 1000) - 300, 409);
      await rpc("expire_unbound", { id });
    } else {
      const s = await stripe.checkout.sessions.retrieve(job.session_id, {
        expand: ["payment_intent"],
      });
      const evidence = sessionEvidence(job, s);
      await rpc("record_payment", {
        id,
        session_id: s.id,
        ...evidence,
        reconciliation: true,
      });
    }
  }
  return true;
}
