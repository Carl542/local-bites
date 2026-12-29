-- NOT EXECUTED. Exact removal only BEFORE any quote exists.
BEGIN;
SET LOCAL lock_timeout='5s';
DO $$BEGIN IF EXISTS(SELECT FROM lb_billing.unified_quotes) THEN RAISE EXCEPTION 'Stop: preserve quote/payment history; pause new preparation instead'; END IF;END$$;
CREATE OR REPLACE FUNCTION lb_preview.guard_attempt()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog'
AS $function$
begin
 if tg_op='INSERT' then
  if not exists(select from lb_preview.checkouts x where x.buyer=new.buyer_id and x.token=new.token
   and x.method='stripe' and x.minor=new.amount and x.items=lb_preview.cart(new.buyer_id)) then
    raise exception 'Refresh basket'; end if;
 elsif new.order_id is not null and old.order_id is null then
  delete from lb_billing.basket where buyer=new.buyer_id;
 end if;
 return new;
end$function$
;
CREATE OR REPLACE FUNCTION public.stripe_record_payment(payload jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog'
AS $function$
declare a lb_billing.payment_attempts; s text:=payload->>'state';
begin
 select * into a from lb_billing.payment_attempts where id=(payload->>'id')::uuid for update;
 if not found or a.session_id is distinct from payload->>'session_id' or
 (a.session_id is null and (s is distinct from 'expired' or a.expires_at+interval '5 minutes'>now()))
 then return '{"ok":false}'; end if;
 if payload->>'event_id' is not null then
   insert into lb_billing.events(event_id,target) values(payload->>'event_id',a.id) on conflict do nothing;
   if not found then return '{"ok":true}'; end if;
 end if;
 if s='paid' then
   -- Freeze operator membership and SKU eligibility during final settlement.
   perform from lb_billing.catalog c join lb_billing.lines l using(sku)
     where l.attempt=a.id order by c.sku for share of c;
   perform from lb_billing.members m where m.actor=a.buyer_id or m.actor in
     (select seller from lb_billing.lines where attempt=a.id) order by m.actor for share;
   if left(coalesce(payload->>'intent',''),3)<>'pi_' or (a.intent_id is not null and a.intent_id<>payload->>'intent') then raise exception 'Intent mismatch'; end if;
   if a.paid_at is not null then return '{"ok":true}'; end if;
   if a.released_at is not null or not lb_billing.member_ok(a.buyer_id,'buyer')
     or exists(select from lb_billing.lines l join lb_billing.catalog c using(sku) where l.attempt=a.id
        and (not c.enabled or not lb_billing.member_ok(l.seller,'seller'))) then
     insert into lb_billing.refunds(attempt,amount) values(a.id,a.amount);
     update lb_billing.payment_attempts set intent_id=payload->>'intent',paid_at=now(),status='refund_pending' where id=a.id;
   elsif a.status='pending' then
     update lb_billing.payment_attempts set order_id=gen_random_uuid(),intent_id=payload->>'intent',paid_at=now(),status='paid' where id=a.id;
   end if;
 elsif s in ('expired','cancelled','failed') and a.status='pending' then
   perform lb_billing.restore_units(a.id,null);
   update lb_billing.payment_attempts set status=s,released_at=now() where id=a.id;
 elsif s='pending' and a.status='pending' and (payload->>'declined')::boolean then
   update lb_billing.payment_attempts set declined=true where id=a.id;
 end if;
 return '{"ok":true}';
end $function$
;
DROP FUNCTION public.lb_prepare_unified_sandbox(jsonb);
DROP FUNCTION public.lb_unified_buyer_state();
DROP FUNCTION public.stripe_unified_quote_state(jsonb);
DROP FUNCTION public.stripe_reserve_unified(jsonb);
DROP FUNCTION lb_billing.reserve_unified(jsonb);
DROP FUNCTION lb_billing.unified_line_ok(text,uuid,uuid);
DROP TABLE lb_billing.unified_quotes;
NOTIFY pgrst, 'reload schema';
COMMIT;
