import {requireValid as check,money,uuid,testRequest,sessionEvidence} from './rules.mjs';
export class HostedCheckoutError extends Error {
 constructor(code,message,{status=422,...fields}={}){super(message);this.safe={code,error:message,test:true,...fields};this.httpStatus=status;}
}
let policy={minimum_minor:3187,minimum_verified_at:'2026-12-28T16:12:15.661Z',settlement_currency:'usd',settlement_minimum_minor:50};
export const fresh=()=>Date.now()-Date.parse(policy.minimum_verified_at)<300000;
export const paymentPolicy=()=>({...policy,minimum_current:fresh()});
export function minimumError(){return new HostedCheckoutError('stripe_minimum',`Stripe currently requires at least PHP ${(policy.minimum_minor/100).toFixed(2)} for this USD-settlement Sandbox account. Select Cash on Delivery or increase your cart total.`,{...paymentPolicy(),definitive:true,reservation_created:false})}
export function definitive(e){return e?.statusCode===400&&e?.type==='StripeInvalidRequestError'&&e?.code==='amount_too_small'}
export function params(a,origin){const redirect=origin+'/pages/orders.html?attempt='+a.id;return {mode:'payment',payment_method_types:['card'],client_reference_id:a.id,metadata:{attempt:a.id,scope:'localbites_test'},payment_intent_data:{metadata:{attempt:a.id,scope:'localbites_test'}},line_items:[{quantity:1,price_data:{currency:'php',unit_amount:money(a.amount,50),product_data:{name:'LocalBites TEST — No funds collected. No real fulfillment.'}}}],success_url:redirect+'&checkout=return',cancel_url:redirect+'&checkout=cancel',expires_at:a.expires_at}}
export async function refreshMinimum(stripe,origin,rejected){
 if(fresh()&&rejected<policy.minimum_minor)return;
 const bucket=Math.floor(Date.now()/300000),scope='localbites_minimum_probe';
 async function accepts(amount){
  try{
   const s=await stripe.checkout.sessions.create({mode:'payment',payment_method_types:['card'],metadata:{scope},line_items:[{quantity:1,price_data:{currency:'php',unit_amount:amount,product_data:{name:'Synthetic eligibility probe — no payment'}}}],success_url:origin+'/pages/orders.html',cancel_url:origin+'/pages/orders.html'}, {idempotencyKey:'minimum:'+bucket+':'+encodeURIComponent(origin)+':'+amount});
   check(s.livemode===false&&s.payment_status==='unpaid'&&s.metadata?.scope===scope,409);
   let current=await stripe.checkout.sessions.retrieve(s.id);
   check(current.livemode===false&&current.payment_status==='unpaid'&&current.metadata?.scope===scope,409);
   if(current.status==='open'){await stripe.checkout.sessions.expire(s.id,{}, {idempotencyKey:'minimum-expire:'+s.id});current=await stripe.checkout.sessions.retrieve(s.id)}
   check(current.status==='expired'&&current.payment_status==='unpaid',409);return true;
  }catch(e){if(definitive(e))return false;throw e}
 }
 let low=rejected,high=Math.max(17000,rejected+1);
 check(high<=99999999&&await accepts(high),503);
 for(let i=0;i<27&&high-low>1;i++){const mid=Math.floor((high+low)/2);if(await accepts(mid))high=mid;else low=mid}
 check(high-low===1,503);
 policy={...policy,minimum_minor:high,minimum_verified_at:new Date().toISOString()};
}
