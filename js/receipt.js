const esc = s => String(s).replace(/[&<>"']/g,c=>'&#'+c.charCodeAt(0)+';');
const money = cents => '₱'+(cents/100).toLocaleString('en-PH',{minimumFractionDigits:2,maximumFractionDigits:2});
export function buyerReceipt(bill,success){
  const title=success?'Payment successful':'Payment receipt';
  const date=new Intl.DateTimeFormat('en-PH',{timeZone:'Asia/Manila',month:'short',day:'numeric',year:'numeric',hour:'numeric',minute:'2-digit'}).format(new Date(bill.paidAt));
  const ref=esc(bill.id.slice(0,8).toUpperCase());
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${title} | LocalBites</title><style>
*{box-sizing:border-box}body{margin:0;color:#182033;background:#f7f8fc;font:15px/1.45 'DM Sans',Arial,sans-serif}
header,.row,nav,.brand,a,button{display:flex;align-items:center;justify-content:space-between;gap:10px}
header{padding:16px max(4%,calc((100% - 1100px)/2));background:white;border-bottom:1px solid #e8ebee}
a,button{justify-content:center;color:#056532;font-weight:700;text-decoration:none}
.brand,h1,.total{font-family:'Plus Jakarta Sans',Arial,sans-serif;letter-spacing:-.7px}
.brand{font-size:22px;gap:5px;font-weight:800}
.badge{color:#056532;font-weight:bold;background:#e6f8ed;border-radius:20px;font-size:12px;padding:5px 11px}
main{width:min(100% - 24px,540px);margin:clamp(16px,4vh,40px) auto;text-align:center}
article{padding:clamp(17px,4vw,32px);background:white;border:1px solid #e8ebee;border-radius:22px;box-shadow:0 8px 30px #122d2110}
h1{font-size:clamp(23px,5vw,29px);margin:6px 0 0;color:#102019}p,small,dt{color:#52615a}p{margin:3px 0 20px;font-size:14px}
.check{background:#056532;border:6px solid #ddf8e6;border-radius:50%;padding:10px}
dl{font-size:14px;margin:16px 0}dd{margin:0;text-align:right;font-weight:600}dl .row{margin:10px 0}
section{text-align:left;background:#f4f9f5;padding:16px;border-radius:14px}
.item+.item{margin-top:10px}strong{overflow-wrap:anywhere}small{display:block;margin-top:2px}
.total{border-top:1px dashed #bbd3c3;margin-top:14px;padding-top:12px;font-size:16px;font-weight:bold;letter-spacing:0}
.total strong{color:#056532;font-size:22px}aside{font-size:13px;margin:15px 0;color:#456251}
nav>*{flex:1;border-radius:12px;border:1px solid #056532;min-height:46px;padding:8px;font-size:14px}
nav a:first-child{color:white;background:#056532}button{margin:12px auto 0;border:0;background:none;cursor:pointer;font:inherit;font-weight:600;color:#056532;padding:9px}
a:hover,button:hover{text-decoration:underline}
@media(max-width:450px){nav{flex-direction:column}nav>*{width:100%}dl{font-size:13px}.brand{font-size:19px}.row{gap:6px}}
@media print{body{background:white}article{box-shadow:none;border:none}nav,button,.check{display:none}main{margin:10px auto}}
</style><link rel="stylesheet" href="/css/buyer-theme.css"><script src="/js/buyer-appearance.js" defer></script></head><body data-localbites-page="receipt"><header><a class="brand" href="/pages/home.html" aria-label="LocalBites buyer dashboard"><svg width="28" height="28" viewBox="0 0 32 32" aria-hidden="true"><path fill="#108044" d="M4 23Q-1 3 29 3Q30 30 10 26L22 11Q11 18 4 30Z"/></svg>LocalBites</a><span class="badge">Stripe Sandbox</span></header>
<main><article><svg class="check" width="60" height="60" viewBox="0 0 32 32" aria-hidden="true"><path d="M5 16l7 7L27 8" stroke="white" stroke-width="4" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>
<h1>${title}</h1><p>Order #${ref}</p>
<section aria-label="Order summary">${bill.lines.map(i=>`<div class="item"><div class="row"><strong>${esc(i.product_name)}</strong><b>${money(Number.isSafeInteger(i.snapshot_minor)?i.snapshot_minor:i.cents*i.quantity)}</b></div><small>${esc(i.quantity)} ${esc(i.unit)} × ${money(i.cents)}</small></div>`).join('')}
<div class="row total">Total paid<strong>${money(Math.round(bill.total*100))}</strong></div></section>
<dl><div class="row"><dt>Payment date</dt><dd>${esc(date)} PHT</dd></div><div class="row"><dt>Payment method</dt><dd>Online via Stripe</dd></div><div class="row"><dt>Payment status</dt><dd class="badge">Paid</dd></div></dl>
<aside>TEST — No funds collected. No real fulfillment.</aside>
<nav><a href="/pages/orders.html">View My Orders</a><a href="/pages/browse.html">Continue Shopping</a></nav>
<button type="button"><svg width="18" height="18" viewBox="0 0 24 24" stroke="currentColor" stroke-width="2" fill="none" aria-hidden="true"><path d="M6 9V3h12v6M6 17H3V9h18v8h-3M6 14h12v7H6z"/></svg>Print Receipt</button></article></main><script src="/receipt-print.js"></script></body></html>`;
}

try {
 const id=location.pathname.split('/').pop();
 if(!/^[a-f0-9-]{36}$/.test(id))throw Error();
 const client=window.supabase.createClient(SUPABASE_URL,SUPABASE_ANON_KEY,{auth:{storageKey:'localbites-preview',detectSessionInUrl:false}});
 const {data,error}=await client.rpc('preview_action',{op:'receipt',p:{id}});
 if(error||data?.id!==id)throw Error();
 const doc=new DOMParser().parseFromString(buyerReceipt(data,new URLSearchParams(location.search).get('success')==='1'),'text/html');
 document.head.replaceChildren(...doc.head.childNodes);
 document.body.replaceChildren(...doc.body.childNodes);
 document.body.dataset.localbitesPage='receipt';
 window.applyBuyerThemePreference?.();
 document.querySelector('button').onclick=()=>window.print();
}catch{document.body.innerHTML='Receipt unavailable. <a href="/pages/orders.html">My Orders</a>'}
