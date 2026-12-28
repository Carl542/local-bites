// Accept only an original URL supplied by authenticated Stripe Session retrieval.
// Session mode, metadata, amount and account binding are checked by the caller.
export function hostedCheckoutUrl(value,id){
 if(typeof value!=='string'||!/^cs_test_[A-Za-z0-9_-]+$/.test(id)||/[\\\s]/.test(value))return false;
 try{
  const url=new URL(value);
  if(url.protocol!=='https:'||url.hostname!=='checkout.stripe.com'||url.port||url.username||url.password)return false;
  const rawPath=value.split(/[?#]/,1)[0].slice('https://checkout.stripe.com'.length);
  if(!/^\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+$/.test(rawPath))return false;
  const token=url.pathname.split('/').pop();
  if(token===id)return true;
  return /^\/c\/pay\/[A-Za-z0-9_-]+$/.test(url.pathname)&&!token.startsWith('cs_');
 }catch{return false}
}

