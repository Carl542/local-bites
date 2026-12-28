import {requireValid as check,money,uuid,testRequest,sessionEvidence} from './rules.mjs';
import {hostedCheckoutUrl} from './hosted-checkout-url.mjs';
import {HostedCheckoutError,fresh,paymentPolicy,minimumError,definitive,params,refreshMinimum} from './minimum-policy.mjs';
export {HostedCheckoutError,paymentPolicy} from './minimum-policy.mjs';
export function hostedCheckout(rpc,verify){
 return async(stripe,actor,body,origin)=>{
  const {token}=testRequest(body);await verify(stripe);
  const a=await rpc('checkout_quote',{actor,token,origin});
  check(a.buyer_id===actor&&a.origin===origin,403);
  if(a.status!=='pending')throw new HostedCheckoutError('checkout_closed','This checkout is already resolved. Refresh My Orders before starting another cart.',{status:409,definitive:true,reservation_created:false});
  if(a.session_id){const s=await stripe.checkout.sessions.retrieve(a.session_id,{expand:['payment_intent']});check(sessionEvidence(a,s).state==='pending'&&s.status==='open'&&hostedCheckoutUrl(s.url,s.id),409);return {url:s.url}}
  if(a.existing)throw new HostedCheckoutError('pending_reconciliation','An earlier checkout must be reconciled in My Orders before another request.',{status:409,reservation_created:true});
  if(fresh()&&a.amount<paymentPolicy().minimum_minor)throw minimumError();
  check(a.id===token&&Number.isInteger(a.expires_at)&&a.expires_at-Math.floor(Date.now()/1000)>=1800,409);
  let s;
  try{s=await stripe.checkout.sessions.create(params(a,origin),{idempotencyKey:'checkout:'+a.id})}
  catch(e){
   console.warn(JSON.stringify({event:'hosted_checkout_failure',stage:'stripe_session_create',stripe_http:Number.isInteger(e?.statusCode)?e.statusCode:null,stripe_code:/^[a-z_]+$/.test(e?.code||'')?e.code:null,amount_minor:a.amount,currency:'php',reservation_created:false}));
   if(definitive(e)){
    try{await refreshMinimum(stripe,origin,a.amount)}catch{throw new HostedCheckoutError('stripe_minimum_refresh','Stripe rejected this amount because it converts below USD 0.50. Select Cash on Delivery or increase the cart total; the exact PHP threshold could not be refreshed.',{definitive:true,reservation_created:false,settlement_currency:'usd',settlement_minimum_minor:50})}
    throw minimumError();
   }
   if(e?.type==='StripeInvalidRequestError'&&e.statusCode===400&&e.code!=='idempotency_key_in_use')throw new HostedCheckoutError('stripe_request_rejected','Stripe rejected checkout validation. No inventory was reserved. Select Cash on Delivery or contact support.',{definitive:true,reservation_created:false});
   throw new HostedCheckoutError('checkout_unconfirmed','Stripe did not confirm checkout creation. Do not resubmit with a new cart; check My Orders or retry the same checkout.',{status:503,definitive:false,reservation_created:false});
  }
  // Retrieve independently; never reconstruct hosted URLs or trust a browser amount.
  s=await stripe.checkout.sessions.retrieve(s.id,{expand:['payment_intent']});
  check(s.status==='open'&&sessionEvidence({...a,session_id:s.id},s).state==='pending'&&hostedCheckoutUrl(s.url,s.id),409);
  const saved=await rpc('reserve_eligible',{actor,token,id:a.id,origin,amount:a.amount,expires_at:a.expires_at,session_id:s.id,verified:true});
  check(saved.id===a.id&&saved.session_id===s.id&&saved.amount===a.amount&&saved.status==='pending',409);
  return {url:s.url};
 };
}
export async function rejectLegacyMinimum(stripe,rpc,a){
 // Called only after the reconciler completed a zero-match Stripe lookup.
 if(a.amount>=paymentPolicy().minimum_minor||a.expires_at-Math.floor(Date.now()/1000)<1800)return null;
 try{
  const s=await stripe.checkout.sessions.create(params(a,a.origin),{idempotencyKey:'checkout:'+a.id});
  sessionEvidence({...a,session_id:s.id},s);
  return {session:s};
 }catch(e){
  if(!definitive(e))return null;
  const r=await rpc('reject_creation',{id:a.id,actor:a.buyer_id,amount:a.amount,stripe_status:400,code:'amount_too_small',lookup_complete:true,session_matches:0});
  check(r.status==='failed',409);return {failed:true};
 }
}
