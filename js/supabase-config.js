const SUPABASE_URL="https://amridlfrxkkujasrkshz.supabase.co", SUPABASE_ANON_KEY="sb_publishable_nkQl1GCDFy3plLW78yKIVg_igwjqWWn";let SUPABASE_FARM_ID="";
// Only included in the isolated Preview build. Supabase Auth supplies the identity.
function previewClient(real) {
  let state=null,isBuyer=false;
  const user={};
  async function invoke(name,body) {
    const {data,error}=await real.functions.invoke(name,{body});
    if(error || !data?.test) {
      let failure=data;
      try{if(error?.context?.clone)failure=await error.context.clone().json()}catch{}
      const allowed=['stripe_minimum','stripe_minimum_refresh','stripe_request_rejected','checkout_unconfirmed','checkout_closed','pending_reconciliation','reserved_creation_rejected'];
      if(failure?.test===true && allowed.includes(failure.code)){
        const amountUnavailable=['stripe_minimum','stripe_minimum_refresh'].includes(failure.code)
          && failure.definitive===true && failure.reservation_created===false;
        const e=Error(amountUnavailable
          ? 'Online payment is unavailable for this order amount. You may continue with Cash on Delivery.'
          :({stripe_request_rejected:'Stripe rejected checkout validation. No inventory was reserved. You can select Cash on Delivery.',checkout_unconfirmed:'Checkout confirmation is pending. Check My Orders before starting another cart.',checkout_closed:'This checkout is already resolved. Refresh My Orders.',pending_reconciliation:'An earlier checkout needs verification. Open My Orders before retrying.',reserved_creation_rejected:'Stripe rejected creation after eligibility changed. Check My Orders; the existing reservation safety window still applies.'})[failure.code] || 'Online payment could not be verified. Check My Orders before retrying.');
        e.onlineAmountUnavailable=amountUnavailable;
        e.resetCheckout=failure.definitive===true && failure.reservation_created===false;
        throw e;
      }
      throw Error('Sandbox request unconfirmed. Check My Orders before retrying.');
    }
    return data;
  }
  async function request(op,p={}){
    if(op==='return' && p.cancel) await invoke('create-checkout-session',{action:'cancel',attempt:p.attempt});
    if(op==='checkout') {
      p={...p,lines:[...p.lines].sort(([a],[b])=>a<b?-1:a>b?1:0)};
      delete p.name;delete p.business;
    }
    const {data,error}=await real.rpc('preview_action',{op,p});
    if(error || !data) throw Error('Sandbox unavailable. Verify membership and refresh the basket.');
    if(op==='seller' && data.refund) return invoke('refund-payment',{order_id:p.id});
    if(op==='checkout' && p.method==='stripe')return invoke('create-checkout-session',{token:p.token});
    return data;
  }
  const farm = {
    id: 'garden',
    farm_name: 'Test Garden',
    seller_id: null,
    location: 'Test City',
    description: 'Synthetic farm only',
  };
  function tables() {
    const products = state.products.map((p) => {
      const [fallback, image] = ({
        'TEST-A': ['Vegetables', 'vegetables'],
        'TEST-B': ['Eggs', 'eggs'],
        'TEST-C': ['Herbs', 'herbs'],
        'TEST-D': ['Meat', 'meat'],
      })[p.id] || ['Vegetables','vegetables'];
      const category=p.category||({ 'TEST-B':'Dairy & Eggs','TEST-D':'Meat & Seafood' }[p.id] || fallback);
      return {
        ...p,
        category, unit:p.unit==='piece'?'item':p.unit,
        farm_id: farm.id,
        farms: farm,
        price: p.cents / 100,
        is_active: true,
        image_url: location.origin + '/assets/category-' + image + '-v2.png',
      };
    });
    const lines = (i) => ({
      ...i,
      id: i.product_id,
      products: products.find((p) => p.id === i.product_id),
    });
    const orders = state.orders.map((o) => ({ ...o, order_items: o.items.map(lines) }));
    return {
      products,
      farms: [farm],
      profiles: [{
        id: user.id,
        role: state.role,
        full_name: isBuyer ? 'Test Buyer' : 'Test Seller',
        phone: '09000000000',
      }],
      carts: isBuyer ? [{ id: 'basket', buyer_id: user.id }] : [],
      cart_items: state.cart.map((i) => ({ ...lines(i), cart_id: 'basket' })),
      orders: isBuyer ? orders : [],
      order_items: isBuyer
        ? []
        : orders.flatMap((o) => o.order_items.map((i) => ({ ...i, order_id: o.id, orders: o }))),
    };
  }
  const refresh = async () => {
    state = await request('state');
    user.id=state.actor;isBuyer=state.role==='buyer';farm.seller_id=state.products[0]?.seller;
  };
  async function mutate(path, p) {
    try {
      const data = await request(path, p);
      await refresh();
      return { data };
    } catch (error) {
      return { error };
    }
  }
  function from(table) {
    const filters = {};
    let remove = false, edit=null;
    async function read() {
      if(table==='products' && (edit||remove)){
        const current=state.products.find(p=>p.id===filters.id);
        if(!current || filters.farm_id!==farm.id)throw Error('Refresh products first.');
        const r=await mutate(remove?'product_archive':'product_edit',{...edit,sku:current.id,revision:edit?.revision??current.revision});
        return r.error?r:{data:[r.data]};
      }
      if (remove && table === 'cart_items') {
        return filters.product_id
          ? mutate('change', { sku: filters.product_id, qty: 0 })
          : mutate('clear', {});
      }
      if (!state || ['orders', 'order_items','products','profiles'].includes(table)) await refresh();
      return {
        data: (tables()[table] || []).filter((row) =>
          Object.entries(filters).every(([k, v]) => row[k] === v)
        ),
      };
    }
    return {
      select() {
        return this;
      },
      eq(k, v) {
        filters[k] = v;
        return this;
      },
      order() {
        return this;
      },
      limit() {
        return this;
      },
      delete() {
        remove = true;
        return this;
      },
      insert(item){
        if(table!=='products'||item.farm_id!==farm.id)throw Error('Catalog unavailable');
        return mutate('product_add',item);
      },
      update(item){
        if(table!=='products')throw Error('Catalog unavailable');
        edit=item;
        return this;
      },
      upsert(item) {
        if (table !== 'cart_items') throw Error();
        return mutate('change', { sku: item.product_id, qty: item.quantity });
      },
      async single() {
        const result=await read();return result.error?result:{data:result.data[0]};
      },
      maybeSingle() {
        return this.single();
      },
      then(ok, no) {
        read().then(ok, no);
      },
    };
  }
  async function rpc(name, data) {
    
    if (name === 'place_buyer_order') {
      const r = await mutate('checkout', {
        ...data.localFields,
        method: data.p_payment_method,
        token: data.p_checkout_token,
      });
      return r.error ? r : { data: [r.data] };
    }
    if (name === 'update_seller_order_status') {
      return mutate('seller', { id: data.p_order_id, status: data.p_status });
    }
    return { error: { message: 'Unavailable in the hosted demonstration.' } };
  }
  async function checkReturn() {
    const params=new URLSearchParams(location.search);
    const attempt=params.get('attempt')||state.pending?.attempt;
    if(!attempt)return;
    document.querySelectorAll('[data-pending-payment]').forEach(el=>el.remove());
    const banner=document.createElement('section');
    banner.className='test-notice pending-payment-notice';
    banner.dataset.pendingPayment='true';
    banner.setAttribute('aria-label','Pending payment');
    const message=document.createElement('p');message.setAttribute('role','status');message.setAttribute('aria-live','polite');
    const actions=document.createElement('div');actions.className='pending-payment-actions';
    const statusButton=document.createElement('button'),cancelButton=document.createElement('button');
    statusButton.type=cancelButton.type='button';
    statusButton.textContent='Check payment status';cancelButton.textContent='Cancel unpaid checkout';
    actions.append(statusButton,cancelButton);banner.append(message,actions);
    document.querySelector('#buyer-app').prepend(banner);
    let busy=false,timer;
    const check=async(cancel)=>{
      if(busy)return;busy=true;clearTimeout(timer);
      banner.setAttribute('aria-busy','true');statusButton.disabled=cancelButton.disabled=true;
      message.textContent=cancel?'Verifying Stripe before cancellation?':'Checking Stripe payment status?';
      try{
        const result=await invoke('create-checkout-session',{action:cancel?'cancel':'status',attempt});
        await refresh();
        if(params.has('attempt'))history.replaceState(null,'',location.pathname);
        if(result.confirmed===true&&result.status==='paid'){
          const receipt=await request('return',{attempt});
          if(receipt.order_id)location.replace('/receipt/'+receipt.order_id+'?success=1');
          else message.textContent='Payment verified. Open My Orders for your receipt.';
        }else if(result.confirmed===true&&['expired','cancelled','failed'].includes(result.status)){
          banner.remove();
          location.replace(location.pathname);
        }else if(result.confirmed===true){
          message.textContent='Verified payment status: '+result.status.replaceAll('_',' ')+'.';
          actions.hidden=true;
        }else{
          message.textContent=result.code==='unbound_reservation'
            ? 'No linked Stripe session is confirmed. Stock remains reserved until the safety window ends. Both buttons remain available.'
            :result.code==='binding_reconciliation_required'
            ? 'Stripe verification needs reconciliation. No stock has been released. Check again later.'
            :'Stripe confirms the checkout is still unpaid. You can check again or cancel it.';
          if(result.code==='unbound_reservation'&&Number.isFinite(result.retry_after)){
            const minutes=Math.max(1,Math.ceil(result.retry_after/60));
            message.textContent+=' Automatic recheck in about '+minutes+' minute'+(minutes===1?'':'s')+'.';
            timer=setTimeout(()=>check(false),Math.min(result.retry_after*1000,2147483647));
          }
        }
      }catch{
        message.textContent='Stripe verification could not be completed. No cancellation or stock release is confirmed. Try either button again.';
      }finally{
        busy=false;banner.setAttribute('aria-busy','false');
        statusButton.disabled=cancelButton.disabled=false;
      }
    };
    statusButton.addEventListener('click',()=>check(false));
    cancelButton.addEventListener('click',()=>check(true));
    await check(params.get('checkout')==='cancel');
  }


  const denied=async()=>({error:new Error('Only provisioned Sandbox accounts are allowed.')});
  async function authorized(result){
    if(result.error || !result.data?.session)return result;
    try{
      await refresh();
      if(state.actor===result.data.session.user.id && ['buyer','seller'].includes(state.role))return result;
    }catch{ /* Never open the storefront on a failed membership check. */ }
    state=null;
    await real.auth.signOut({scope:'local'});
    return {data:{session:null,user:null},error:new Error('Sandbox membership required.')};
  }
  const auth={
    signInWithPassword:async credentials=>authorized(await real.auth.signInWithPassword(credentials)),
    getSession:async()=>authorized(await real.auth.getSession()),
    signOut:()=>real.auth.signOut({scope:'local'}),
    signUp:denied,resetPasswordForEmail:denied,updateUser:denied
  };
  async function stripeReady(){
    if(!isBuyer || state?.online!==true || location.protocol!=='https:')return false;
    try{return (await invoke('create-checkout-session',{action:'readiness'})).ready===true}
    catch{return false}
  }
  return {auth, from, rpc, checkReturn, stripeReady, startOnline:p=>request('checkout',p),
    channel:real.channel.bind(real), functions:real.functions};
}

// This non-secret per-tab preference selects a workspace; only the RPC grants access.
const LB_DEMO_MODE_KEY = 'localbites.sandbox-mode';
function buyerDemoMode(userId) {
  try { return sessionStorage.getItem(LB_DEMO_MODE_KEY) === userId; } catch { return false; }
}
function setBuyerDemoMode(userId) {
  try {
    if (userId) sessionStorage.setItem(LB_DEMO_MODE_KEY,userId);
    else sessionStorage.removeItem(LB_DEMO_MODE_KEY);
  } catch { throw Error('Allow session storage to enter the separate Sandbox workspace.'); }
}
async function selectWorkspace(real,user){
  const {data,error}=await real.rpc('lb_demo_workspace');
  if(!error && data?.demo_only===true){
    if(data.kind==='buyer' && data.disabled===false && data.buyer_eligible===true && buyerDemoMode(user.id)){
      return previewClient(real);
    }
    setBuyerDemoMode(null);
    return real;
  }
  if(!error && data?.member===false && !user.app_metadata?.lb_preview_role){setBuyerDemoMode(null);return real;}
  if(!error && data?.member===true && data.disabled===false && ['buyer','seller'].includes(data.kind)){
    return previewClient(real);
  }
  await real.auth.signOut({scope:'local'});
  throw Error('Unable to verify workspace access.');
}
