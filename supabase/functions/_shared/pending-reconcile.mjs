import {sessionEvidence,uuid,requireValid as check} from "./rules.mjs";
export function pendingReconciler(rpc,verifyAccount,{now=()=>Math.floor(Date.now()/1000),rejectUnbound}={}){
 return async function reconcile(stripe,actor,body,origin,allowedOrigins){
  check(body.action==="status"||body.action==="cancel");
  const id=uuid(body.attempt);
  let a=await rpc("attempt",{id,actor});
  check(a.buyer_id===actor&&allowedOrigins.includes(origin)&&allowedOrigins.includes(a.origin),403);
  await verifyAccount(stripe);
  if(a.status!=="pending")return {status:a.status,order_id:a.order_id,confirmed:true};
  let s;
  if(a.session_id)s=await stripe.checkout.sessions.retrieve(a.session_id,{expand:["payment_intent"]});
  else{
   let cursor,matches=[],complete=false;
   for(let page=0;page<10;page++){
    const batch=await stripe.checkout.sessions.list({limit:100,created:{gte:a.expires_at-3660,lte:a.expires_at+300},...(cursor?{starting_after:cursor}:{})});
    check(Array.isArray(batch.data),503);
    matches.push(...batch.data.filter(x=>x.metadata?.attempt===id&&x.client_reference_id===id));
    if(!batch.has_more){complete=true;break}
    cursor=batch.data.at(-1)?.id;check(cursor,503);
   }
   check(complete&&matches.length<=1,409);
   if(matches.length){
    s=await stripe.checkout.sessions.retrieve(matches[0].id,{expand:["payment_intent"]});
    sessionEvidence({...a,session_id:s.id},s);
    if(now()<a.expires_at){
     await rpc("bind",{id,actor,session_id:s.id});a={...a,session_id:s.id};
    }else if(s.status!=="expired"){
     return {status:"pending",confirmed:false,code:"binding_reconciliation_required"};
    }
   }
   if(!a.session_id && !s && rejectUnbound){
    const resolved=await rejectUnbound(stripe,a);
    if(resolved?.failed)return {status:'failed',confirmed:true,code:'stripe_minimum_rejected'};
    if(resolved?.session){s=resolved.session;sessionEvidence({...a,session_id:s.id},s);await rpc("bind",{id,actor,session_id:s.id});a={...a,session_id:s.id};}
   }
   if(!a.session_id){
    const retry_after=Math.max(1,a.expires_at+300-now()+1);
    if(now()<=a.expires_at+300)return {status:"pending",confirmed:false,code:"unbound_reservation",retry_after};
    check(!s||sessionEvidence({...a,session_id:s.id},s).state==="expired",409);
    await rpc("expire_unbound",{id});
    return {status:"expired",confirmed:true};
   }
  }
  let evidence=sessionEvidence(a,s);
  if(body.action==="cancel"&&evidence.state==="pending"&&s.status==="open"){
   await stripe.checkout.sessions.expire(s.id,{},{idempotencyKey:"cancel:"+id});
   s=await stripe.checkout.sessions.retrieve(s.id,{expand:["payment_intent"]});
   evidence=sessionEvidence(a,s);
  }
  await rpc("record_payment",{id,session_id:s.id,...evidence,state:body.action==="cancel"&&evidence.state==="expired"?"cancelled":evidence.state});
  a=await rpc("attempt",{id,actor});
  return {status:a.status,order_id:a.order_id,confirmed:a.status!=="pending",code:a.status==="pending"?"stripe_unpaid":undefined};
 };
}

