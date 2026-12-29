import {unifiedItems} from './unified-items.mjs';
﻿// Existing RPCs only. Prevalidate and expire a synthetic Stripe Session before the legacy reserve call.
import {requireValid as check,testRequest,money} from './rules.mjs';
import {HostedCheckoutError,definitive,refreshMinimum,minimumError,paymentPolicy} from './minimum-policy.mjs';
export function noSchemaCheckout(original,readState,verify){
 return async(stripe,actor,body,origin)=>{
  const {token}=testRequest(body);await verify(stripe);
  const state=await readState();
  check(state.actor===actor&&state.role==='buyer'&&state.online===true,403);
  if(state.pending)throw new HostedCheckoutError('pending_reconciliation','An earlier checkout must be reconciled in My Orders before another request.',{status:409,definitive:false,reservation_created:true});
  check(Array.isArray(state.cart)&&state.cart.length>0,409);
  const amount=money(state.cart.reduce((total,line)=>total+money(Math.round(Number(line.line_total)*100)),0),1);
  const scope='localbites_eligibility';let probe;
  try{
   probe=await stripe.checkout.sessions.create({mode:'payment',payment_method_types:['card'],client_reference_id:token,metadata:{scope},line_items:state.stripe_items?unifiedItems(state.stripe_items,amount):[{quantity:1,price_data:{currency:'php',unit_amount:amount,product_data:{name:'LocalBites TEST eligibility — no payment'}}}],success_url:origin+'/pages/orders.html',cancel_url:origin+'/pages/orders.html'},{idempotencyKey:'eligibility:'+actor+':'+token});
  }catch(e){
   console.warn(JSON.stringify({event:'hosted_checkout_eligibility',stage:'before_reservation',http_status:e?.statusCode||null,stripe_code:/^[a-z_]+$/.test(e?.code||'')?e.code:null,amount_minor:amount,reservation_created:false}));
   if(definitive(e)){
    try{await refreshMinimum(stripe,origin,amount)}catch{throw new HostedCheckoutError('stripe_minimum_refresh','Stripe requires USD 0.50 after conversion. Select Cash on Delivery or increase the cart total.',{definitive:true,reservation_created:false})}
    throw minimumError();
   }
   if(e?.type==='StripeInvalidRequestError'&&e.statusCode===400&&e.code!=='idempotency_key_in_use')throw new HostedCheckoutError('stripe_request_rejected','Stripe rejected validation before stock reservation. Select Cash on Delivery.',{definitive:true,reservation_created:false});
   throw new HostedCheckoutError('checkout_unconfirmed','Eligibility could not be confirmed. No inventory was reserved. Retry the same checkout.',{status:503,definitive:false,reservation_created:false});
  }
  probe=await stripe.checkout.sessions.retrieve(probe.id);
  check(probe.livemode===false&&probe.mode==='payment'&&probe.metadata?.scope===scope&&probe.client_reference_id===token&&probe.currency==='php'&&probe.amount_total===amount&&probe.payment_status==='unpaid',409);
  if(probe.status==='open'){await stripe.checkout.sessions.expire(probe.id,{}, {idempotencyKey:'eligibility-expire:'+probe.id});probe=await stripe.checkout.sessions.retrieve(probe.id)}
  check(probe.status==='expired'&&probe.payment_status==='unpaid',409);
  try{return await original(stripe,actor,body,origin)}catch(e){
   if(definitive(e))throw new HostedCheckoutError('reserved_creation_rejected','Stripe rejected payment creation after eligibility changed. Open My Orders for safe reservation reconciliation. No payment is confirmed.',{status:409,definitive:false,reservation_created:true});
   throw e;
  }
 };
}
