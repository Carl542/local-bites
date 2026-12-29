// Mirror the existing SQL delivery guard without changing entered values.
function checkoutDeliveryIssue(fields) {
 const length=value=>Array.from(value).length;
 if(!fields||typeof fields!=='object')return {field:null,message:'Reopen checkout and review your delivery details.'};
 if(!['route_dispatch','farm_pickup'].includes(fields.delivery))return {field:'delivery',message:'Choose Route dispatch or Farm pickup.'};
 const phone=fields.phone;
 const match=typeof phone==='string'?phone.match(/^(?:09[0-9]{9}|[+]639[0-9]{9})$/):null;
 if(!match||match[0]!==phone)return {field:'phone',message:'Enter 11 digits starting with 09, or +639 followed by 9 digits.'};
 const address=typeof fields.address==='string'?fields.address.replace(/^ +| +$/g,''):'';
 if(fields.delivery==='route_dispatch'&&(length(address)<5||length(address)>240))return {field:'address',message:'Enter a complete delivery address of 5 to 240 characters.'};
 const business=fields.business==null?'':fields.business;
 if(typeof business!=='string'||length(business)>120)return {field:'business_name',message:'Use a business name of 120 characters or fewer, or leave it blank.'};
 return null;
}
// Unified buyer payments. Uses normal Auth/catalog/cart, with no shopping modes.
function createBuyerPayments(real){
 let state={ready:false,pending:null,orders:[]};
 let stopRecovery=()=>{};
 async function refresh(){
  const {data,error}=await real.rpc('lb_unified_buyer_state');
  state=error||!data?{ready:false,pending:null,orders:[],unavailable:true}:data;
  return state;
 }
 async function invoke(body){
  const {data,error}=await real.functions.invoke('create-checkout-session',{body});
  if(!error&&data?.test===true)return data;
  let failure=data;try{if(error?.context?.clone)failure=await error.context.clone().json()}catch{}
  if(failure?.test===true){
   const amount=['stripe_minimum','stripe_minimum_refresh'].includes(failure.code)&&failure.definitive===true&&failure.reservation_created===false;
   const rejected=failure.code==='stripe_request_rejected'&&failure.definitive===true&&failure.reservation_created===false;
   const changed=failure.code==='checkout_changed'&&failure.reservation_created===false;
   const e=Error(amount?'Online payment is unavailable for this order amount. You may continue with Cash on Delivery.':rejected?'Online payment is unavailable for this order. You may continue with Cash on Delivery.':changed?'Your cart changed or the quote expired. Review checkout and try again.':failure.reservation_created?'Check the pending payment in My Orders before retrying.':'Online payment could not be verified. Check My Orders before retrying.');
   e.onlineAmountUnavailable=amount;e.resetCheckout=failure.definitive===true&&failure.reservation_created===false;throw e;
  }
  throw Error('Payment confirmation is unavailable. Check My Orders before retrying.');
 }
 async function start(fields,visibleMinor){
  const issue=checkoutDeliveryIssue(fields);
  if(issue){const e=Error(issue.message);e.checkoutField=issue.field;e.deliveryValidation=true;e.resetCheckout=true;throw e;}
  const {data,error}=await real.rpc('lb_prepare_unified_sandbox',{p:{...fields,test_acknowledged:true}});
  if(error){if(error.message==='Invalid delivery details'){const e=Error('Delivery details were rejected. Review your delivery option and contact fields; your cart is unchanged.');e.deliveryValidation=true;e.resetCheckout=true;throw e;}const pending=/pending checkout|Reconcile/i.test(error.message||'');const e=Error(pending?'Reconcile the pending payment in My Orders before retrying.':/Cart|cart|prices|Refresh/.test(error.message||'')?'Your cart changed. Review checkout and try again.':'Online payment setup is unavailable. Cash on Delivery remains available.');e.resetCheckout=!pending;throw e;}
  if(data?.already_complete)return data;
  if(!data?.ok||data.token!==fields.token)throw Error('Checkout could not be prepared. Your cart is unchanged.');
  if(!Number.isSafeInteger(visibleMinor)||data.amount_minor!==visibleMinor){const e=Error('The verified total does not match this checkout. Review your cart.');e.resetCheckout=true;throw e;}
  return invoke({token:fields.token});
 }
 async function recover(onChange){
  stopRecovery();
  const mount=document.getElementById('buyer-orders-page');if(!mount)return;
  const params=new URLSearchParams(location.search);const attempt=params.get('attempt')||state.pending?.attempt;
  if(!attempt||!/^[0-9a-f-]{36}$/i.test(attempt))return;
  mount.querySelector('[data-pending-payment]')?.remove();
  const panel=document.createElement('section');panel.className='pending-payment-notice';panel.dataset.pendingPayment='true';panel.setAttribute('aria-label','Payment recovery');
  const message=document.createElement('p');message.setAttribute('role','status');message.setAttribute('aria-live','polite');
  const actions=document.createElement('div');actions.className='pending-payment-actions';
  const checkButton=document.createElement('button'),cancelButton=document.createElement('button');checkButton.type=cancelButton.type='button';checkButton.textContent='Check payment status';cancelButton.textContent='Cancel unpaid checkout';actions.append(checkButton,cancelButton);panel.append(message,actions);mount.prepend(panel);
  let busy=false,timer,active=true;stopRecovery=()=>{active=false;clearTimeout(timer);panel.remove()};
  async function check(cancel){
   if(!active||busy)return;busy=true;clearTimeout(timer);checkButton.disabled=cancelButton.disabled=true;panel.setAttribute('aria-busy','true');
   message.textContent=cancel?'Verifying Stripe before cancellation...':'Checking Stripe payment status...';
   try{
    const result=await invoke({action:cancel?'cancel':'status',attempt});if(!active)return;await refresh();if(!active)return;
    if(params.has('attempt'))history.replaceState(null,'',location.pathname);
    if(result.confirmed===true){
     message.textContent=['cancelled','expired','failed'].includes(result.status)?'Checkout resolved. The isolated test reservation is released. Your normal cart is unchanged.':'Verified TEST payment status: '+String(result.status).replaceAll('_',' ')+'. No real fulfillment.';
     actions.hidden=true;await onChange?.();
    }else{
     message.textContent=result.code==='unbound_reservation'?'No linked Stripe session is confirmed. The reservation safety window remains active.':'Payment is not confirmed. Check again or cancel the unpaid checkout.';
     if(result.code==='unbound_reservation'&&Number.isFinite(result.retry_after))timer=setTimeout(()=>check(false),Math.min(Math.max(1,result.retry_after)*1000,2147483647));
    }
   }catch{message.textContent='Stripe verification could not be completed. No cancellation or stock release is confirmed.'}
   finally{busy=false;checkButton.disabled=cancelButton.disabled=false;panel.setAttribute('aria-busy','false')}
  }
  checkButton.onclick=()=>check(false);cancelButton.onclick=()=>check(true);
  await check(params.get('checkout')==='cancel');
 }
 return {refresh,start,recover,snapshot:()=>state,clear:()=>{stopRecovery();state={ready:false,pending:null,orders:[]}}};
}
