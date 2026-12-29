import {requireValid as check} from './rules.mjs';
// Only server-owned immutable quote items are accepted here, never request prices.
export function unifiedItems(items,total){
 check(Array.isArray(items)&&items.length>0&&items.length<=50,409);
 let sum=0;
 const lines=items.map(i=>{
  const qty=Number(i.quantity),cents=Number(i.cents),minor=Number(i.snapshot_minor);
  check(typeof i.product_name==='string'&&i.product_name.length>0&&Number.isFinite(qty)&&qty>0&&Number.isSafeInteger(cents)&&cents>=0&&Number.isSafeInteger(minor)&&minor>=0,409);
  sum+=minor;
  const direct=Number.isInteger(qty)&&qty*cents===minor;
  return {quantity:direct?qty:1,price_data:{currency:'php',unit_amount:direct?cents:minor,product_data:{name:direct?i.product_name:i.product_name+' ('+qty+' '+String(i.unit)+')',description:'TEST MODE - No real funds collected. No real fulfillment. '+qty+' '+String(i.unit)+' at PHP '+(cents/100).toFixed(2)+' per '+String(i.unit)+'.'}}};
 });
 check(sum===total,409);return lines;
}
