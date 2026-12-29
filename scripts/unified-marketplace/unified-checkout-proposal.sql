-- DRAFT / NOT INSTALLED. One-marketplace bridge. Separate hosted approval required.
BEGIN;
SET LOCAL lock_timeout='5s';
SET LOCAL statement_timeout='60s';
DO $guard$ BEGIN
 IF to_regprocedure('public.lb_start_buyer_demo(boolean)') is null then raise exception 'Stop: missing approved membership prerequisite'; end if;
 IF to_regclass('lb_billing.unified_quotes') is not null then raise exception 'Stop: bridge already exists'; end if;
 IF (select md5(prosrc) from pg_proc where oid='lb_preview.guard_attempt()'::regprocedure) is distinct from '313c46ed65c071f8c39285a3b01d4209' then raise exception 'Stop: reviewed function drift'; end if;
 IF (select md5(prosrc) from pg_proc where oid='stripe_record_payment(jsonb)'::regprocedure) is distinct from '8c4e293b96c287035f8311ce44d2db6f' then raise exception 'Stop: reviewed function drift'; end if;
 IF (select md5(prosrc) from pg_proc where oid='stripe_reserve(jsonb)'::regprocedure) is distinct from '5259c5b6b88aff0dc1e82927bbf0b56a' then raise exception 'Stop: reviewed function drift'; end if;
END $guard$;
-- DRAFT FOR REVIEW ONLY. Not installed. Requires explicit hosted approval.
CREATE TABLE lb_billing.unified_quotes (
 id uuid PRIMARY KEY DEFAULT pg_catalog.gen_random_uuid(),
 buyer uuid NOT NULL REFERENCES lb_billing.members(actor),
 token uuid NOT NULL, operator uuid NOT NULL REFERENCES lb_billing.members(actor),
 fingerprint text NOT NULL, items jsonb NOT NULL CHECK(jsonb_typeof(items)='array'),
 minor bigint NOT NULL CHECK(minor BETWEEN 1 AND 99999999),
 details jsonb NOT NULL CHECK(jsonb_typeof(details)='object'),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 expires_at timestamptz NOT NULL DEFAULT clock_timestamp()+interval '2 minutes',
 revoked boolean NOT NULL DEFAULT false,
 UNIQUE(buyer,token)
);
CREATE INDEX unified_quote_fingerprint ON lb_billing.unified_quotes(buyer,fingerprint);
ALTER TABLE lb_billing.unified_quotes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE lb_billing.unified_quotes FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION lb_billing.unified_line_ok(sku_value text,buyer_value uuid,token_value uuid)
RETURNS boolean LANGUAGE sql STABLE SET search_path=pg_catalog AS $$
 SELECT EXISTS(SELECT FROM lb_billing.unified_quotes q,
 jsonb_array_elements(q.items) i WHERE q.buyer=buyer_value AND q.token=token_value
 AND NOT q.revoked AND i->>'private_sku'=sku_value)
$$;
REVOKE ALL ON FUNCTION lb_billing.unified_line_ok(text,uuid,uuid) FROM PUBLIC,anon,authenticated,service_role;

CREATE FUNCTION public.lb_prepare_unified_sandbox(p jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE who uuid:=auth.uid(); op uuid; k uuid; cartid uuid; snapshot jsonb; expected jsonb; display_expected jsonb;
 quote lb_billing.unified_quotes; total_minor bigint; digest text; hits integer; complete lb_billing.payment_attempts;
BEGIN
 IF who IS NULL OR NOT EXISTS(SELECT FROM public.profiles WHERE id=who AND role::text='buyer')
 OR NOT EXISTS(SELECT FROM auth.users WHERE id=who AND email_confirmed_at IS NOT NULL)
 THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Confirmed buyer required'; END IF;
 IF p IS NULL OR jsonb_typeof(p)<>'object' OR length(p::text)>16384
 OR p-ARRAY['token','lines','display','delivery','phone','business','address','test_acknowledged']<>'{}'::jsonb
 OR p->'test_acknowledged' IS DISTINCT FROM 'true'::jsonb
 THEN RAISE EXCEPTION 'Invalid checkout acknowledgment'; END IF;
 IF NOT EXISTS(SELECT FROM lb_billing.control WHERE enabled) THEN RAISE EXCEPTION 'Online payment unavailable'; END IF;
 SELECT actor INTO op FROM lb_billing.members WHERE kind='seller' AND enabled;
 IF op IS NULL THEN RAISE EXCEPTION 'Test transaction operator unavailable'; END IF;
 k:=(p->>'token')::uuid;
 IF k IS NULL OR NOT coalesce((p->>'delivery') IN ('farm_pickup','route_dispatch')
 AND p->>'phone' ~ '^(09[0-9]{9}|[+]639[0-9]{9})$'
 AND ((p->>'delivery')='farm_pickup' OR length(trim(p->>'address')) BETWEEN 5 AND 240)
 AND length(coalesce(p->>'business',''))<=120,false) THEN RAISE EXCEPTION 'Invalid delivery details'; END IF;
 -- No role elevation, caller-supplied actor, or manual enrollment.
 PERFORM public.lb_start_buyer_demo(true);
 PERFORM FROM lb_billing.members WHERE actor=who FOR UPDATE;
 SELECT * INTO quote FROM lb_billing.unified_quotes WHERE buyer=who AND token=k FOR UPDATE;
 IF FOUND THEN
  IF (SELECT jsonb_agg(jsonb_build_array(i->>'product_id',(i->>'quantity')::numeric,(i->>'cents')::bigint) ORDER BY i->>'product_id') FROM jsonb_array_elements(quote.items)i) IS DISTINCT FROM p->'lines'
  OR (SELECT jsonb_agg(jsonb_build_array(i->>'product_id',i->>'product_name',i->>'unit') ORDER BY i->>'product_id') FROM jsonb_array_elements(quote.items)i) IS DISTINCT FROM p->'display'
  OR quote.details-'full_name' IS DISTINCT FROM jsonb_build_object('delivery',p->>'delivery','phone',p->>'phone','business',coalesce(p->>'business',''),'address',coalesce(p->>'address',''))
  THEN RAISE EXCEPTION 'Checkout changed; review your cart'; END IF;
  IF quote.revoked THEN RAISE EXCEPTION 'Checkout unavailable'; END IF;
  IF EXISTS(SELECT FROM lb_billing.payment_attempts WHERE buyer_id=who AND token=k AND paid_at IS NOT NULL) THEN
   SELECT * INTO complete FROM lb_billing.payment_attempts WHERE buyer_id=who AND token=k;
   RETURN jsonb_build_object('already_complete',true,'order_id',complete.order_id,'status',complete.status);
  END IF;
  IF quote.expires_at<=now() AND NOT EXISTS(SELECT FROM lb_billing.payment_attempts WHERE buyer_id=who AND token=k) THEN RAISE EXCEPTION 'Refresh cart'; END IF;
  RETURN jsonb_build_object('ok',true,'token',k,'amount_minor',quote.minor);
 END IF;
 IF EXISTS(SELECT FROM lb_billing.payment_attempts WHERE buyer_id=who AND status='pending') THEN
  RAISE EXCEPTION 'Reconcile your pending checkout in My Orders'; END IF;
 SELECT id INTO cartid FROM public.carts WHERE buyer_id=who FOR SHARE;
 IF cartid IS NULL THEN RAISE EXCEPTION 'Cart is empty'; END IF;
 PERFORM FROM public.cart_items WHERE cart_id=cartid ORDER BY product_id FOR SHARE;
 PERFORM FROM public.products x JOIN public.cart_items i ON i.product_id=x.id
 WHERE i.cart_id=cartid ORDER BY x.id FOR SHARE OF x;
 IF (SELECT count(*) FROM public.cart_items WHERE cart_id=cartid) NOT BETWEEN 1 AND 50
 OR EXISTS(SELECT FROM public.cart_items i LEFT JOIN public.products x ON x.id=i.product_id
 WHERE i.cart_id=cartid AND (x.id IS NULL OR NOT x.is_active OR i.quantity<=0
 OR i.quantity='NaN'::numeric OR x.available_quantity<i.quantity OR x.price<0 OR x.price='NaN'::numeric OR x.available_quantity='NaN'::numeric))
 THEN RAISE EXCEPTION 'Refresh unavailable cart items'; END IF;
 SELECT jsonb_agg(jsonb_build_array(x.id::text,i.quantity,round(x.price*100)::bigint) ORDER BY x.id)
 INTO expected FROM public.cart_items i JOIN public.products x ON x.id=i.product_id WHERE i.cart_id=cartid;
 SELECT jsonb_agg(jsonb_build_array(x.id::text,x.name,x.unit) ORDER BY x.id) INTO display_expected
 FROM public.cart_items i JOIN public.products x ON x.id=i.product_id WHERE i.cart_id=cartid;
 IF expected IS DISTINCT FROM p->'lines' OR display_expected IS DISTINCT FROM p->'display' THEN RAISE EXCEPTION 'Cart or prices changed; review checkout'; END IF;
 SELECT round(sum(i.quantity*x.price)*100)::bigint INTO total_minor
 FROM public.cart_items i JOIN public.products x ON x.id=i.product_id WHERE i.cart_id=cartid;
 IF total_minor NOT BETWEEN 1 AND 99999999 THEN RAISE EXCEPTION 'Online payment unavailable for this amount; COD remains available'; END IF;
 -- Largest-remainder allocation matches the public COD rounded ORDER total.
 WITH raw AS (
  SELECT i.id AS cart_item,x.id AS product_id,f.seller_id,f.farm_name,x.image_url,x.name,x.unit,
   i.quantity,round(x.price*100)::bigint AS cents,i.quantity*x.price*100 AS raw_minor
  FROM public.cart_items i JOIN public.products x ON x.id=i.product_id
  JOIN public.farms f ON f.id=x.farm_id WHERE i.cart_id=cartid
 ), allocated AS (
  SELECT *,floor(raw_minor)::bigint+CASE WHEN row_number() OVER(ORDER BY raw_minor-floor(raw_minor) DESC,product_id)
   <=total_minor-sum(floor(raw_minor)) OVER() THEN 1 ELSE 0 END AS line_minor FROM raw
 )
 SELECT jsonb_agg(jsonb_build_object('product_id',product_id,'cart_item',cart_item,
  'seller_id',seller_id,'product_name',name,'quantity',quantity,'unit',unit,
  'cents',cents,'unit_price',cents/100.0,'snapshot_minor',line_minor,'line_total',line_minor/100.0,
  'private_sku',CASE WHEN line_minor>0 THEN 'TEST-U-'||upper(replace(gen_random_uuid()::text,'-','')) END,
  'products',jsonb_build_object('image_url',image_url,'farms',jsonb_build_object('farm_name',farm_name))) ORDER BY product_id)
 INTO snapshot FROM allocated;
 digest:=md5(expected::text||display_expected::text||coalesce((SELECT jsonb_agg(id ORDER BY product_id)::text FROM public.cart_items WHERE cart_id=cartid),''));
 SELECT a.* INTO complete FROM lb_billing.unified_quotes q JOIN lb_billing.payment_attempts a
 ON a.buyer_id=q.buyer AND a.token=q.token WHERE q.buyer=who AND q.fingerprint=digest AND a.paid_at IS NOT NULL
 ORDER BY a.created_at DESC LIMIT 1;
 IF FOUND THEN RETURN jsonb_build_object('already_complete',true,'order_id',complete.order_id,'status',complete.status); END IF;
 -- Bound new quote creation; idempotent/complete lookups above do not consume it.
 INSERT INTO lb_billing.rate(actor,kind,minute,n) VALUES(who,'unified_quote',date_trunc('minute',now()),1)
 ON CONFLICT(actor,kind) DO UPDATE SET n=CASE WHEN lb_billing.rate.minute=excluded.minute THEN lb_billing.rate.n+1 ELSE 1 END,minute=excluded.minute RETURNING n INTO hits;
 IF hits>5 THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Too many checkout preparations; try again shortly'; END IF;
 INSERT INTO lb_billing.unified_quotes(buyer,token,operator,fingerprint,items,minor,details)
 VALUES(who,k,op,digest,snapshot,total_minor,jsonb_build_object('delivery',p->>'delivery','phone',p->>'phone',
 'business',coalesce(p->>'business',''),'address',coalesce(p->>'address',''),'full_name',(SELECT full_name FROM public.profiles WHERE id=who)));
 RETURN jsonb_build_object('ok',true,'token',k,'amount_minor',total_minor);
END $$;
REVOKE ALL ON FUNCTION public.lb_prepare_unified_sandbox(jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.lb_prepare_unified_sandbox(jsonb) TO authenticated;

CREATE FUNCTION public.stripe_unified_quote_state(payload jsonb) RETURNS jsonb LANGUAGE sql STABLE
SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT CASE WHEN NOT q.revoked AND lb_billing.member_ok(q.buyer,'buyer')
 AND EXISTS(SELECT FROM lb_billing.control WHERE enabled)
 AND (q.expires_at>now() OR EXISTS(SELECT FROM lb_billing.payment_attempts WHERE buyer_id=q.buyer AND token=q.token))
 THEN jsonb_build_object('stripe_items',q.items,'actor',q.buyer,'role','buyer','online',true,
 'pending',(SELECT jsonb_build_object('attempt',id) FROM lb_billing.payment_attempts WHERE buyer_id=q.buyer AND status='pending'),
 'cart',(SELECT jsonb_agg(jsonb_build_object('line_total',(i->>'snapshot_minor')::numeric/100)) FROM jsonb_array_elements(q.items)i WHERE (i->>'snapshot_minor')::bigint>0))
 ELSE jsonb_build_object('blocked',true,'pending',EXISTS(SELECT FROM lb_billing.payment_attempts WHERE buyer_id=q.buyer AND status='pending')) END
 FROM lb_billing.unified_quotes q WHERE q.buyer=(payload->>'actor')::uuid AND q.token=(payload->>'token')::uuid
$$;
REVOKE ALL ON FUNCTION public.stripe_unified_quote_state(jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.stripe_unified_quote_state(jsonb) TO service_role;

CREATE FUNCTION lb_billing.reserve_unified(p jsonb) RETURNS jsonb LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE who uuid:=(p->>'actor')::uuid;k uuid:=(p->'fields'->>'token')::uuid;
 q lb_billing.unified_quotes;a lb_billing.payment_attempts;item jsonb;expected_count integer;
BEGIN
 IF (p->'fields')-'token'<>'{}'::jsonb THEN RETURN '{"ok":false}'; END IF;
 PERFORM FROM lb_billing.members WHERE actor=who FOR UPDATE;
 IF NOT lb_billing.member_ok(who,'buyer') OR NOT EXISTS(SELECT FROM lb_billing.control WHERE enabled) THEN RETURN '{"ok":false}'; END IF;
 SELECT * INTO q FROM lb_billing.unified_quotes WHERE buyer=who AND token=k FOR UPDATE;
 IF NOT FOUND OR q.revoked THEN RETURN '{"ok":false}'; END IF;
 SELECT * INTO a FROM lb_billing.payment_attempts WHERE buyer_id=who AND token=k FOR UPDATE;
 IF FOUND THEN
  IF a.origin IS DISTINCT FROM p->>'origin' THEN RETURN '{"ok":false}'; END IF;
  RETURN lb_billing.view_attempt(a)||jsonb_build_object('stripe_items',q.items);
 END IF;
 IF q.expires_at<=now() OR NOT lb_billing.member_ok(q.operator,'seller')
 OR EXISTS(SELECT FROM lb_billing.payment_attempts WHERE buyer_id=who AND status='pending') THEN RETURN '{"ok":false}'; END IF;
 INSERT INTO lb_preview.checkouts(buyer,token,seller,method,delivery,items,minor)
 VALUES(who,k,q.operator,'stripe',q.details->>'delivery',
  (SELECT jsonb_agg(i||jsonb_build_object('source_seller_id',i->'seller_id','seller_id',q.operator) ORDER BY n) FROM jsonb_array_elements(q.items) WITH ORDINALITY AS entries(i,n)),q.minor);
 FOR item IN SELECT value FROM jsonb_array_elements(q.items) WHERE (value->>'snapshot_minor')::bigint>0 LOOP
  -- Disabled derived rows cannot enter the old shared catalog/cart endpoints.
  INSERT INTO lb_billing.catalog(sku,seller,farm,name,unit,cents,stock,enabled)
  VALUES(item->>'private_sku',q.operator,'TEST-Unified',item->>'product_name',item->>'unit',(item->>'cents')::int,(item->>'quantity')::numeric,false);
 END LOOP;
 INSERT INTO lb_billing.payment_attempts(id,buyer_id,token,amount,origin)
 VALUES(q.id,who,k,q.minor,p->>'origin') RETURNING * INTO a;
 INSERT INTO lb_billing.lines(attempt,sku,seller,name,unit,qty,minor)
 SELECT a.id,i->>'private_sku',q.operator,i->>'product_name',i->>'unit',(i->>'quantity')::numeric,(i->>'snapshot_minor')::bigint
 FROM jsonb_array_elements(q.items)i WHERE (i->>'snapshot_minor')::bigint>0;
 UPDATE lb_billing.catalog c SET stock=c.stock-l.qty FROM lb_billing.lines l
 WHERE l.attempt=a.id AND c.sku=l.sku AND c.stock>=l.qty;
 GET DIAGNOSTICS expected_count=ROW_COUNT;
 IF expected_count<>(SELECT count(*) FROM lb_billing.lines WHERE attempt=a.id) THEN RAISE EXCEPTION 'Incomplete isolated reservation'; END IF;
 RETURN lb_billing.view_attempt(a)||jsonb_build_object('stripe_items',q.items);
END $$;
REVOKE ALL ON FUNCTION lb_billing.reserve_unified(jsonb) FROM PUBLIC,anon,authenticated,service_role;

-- A distinct service-only entry prevents old deployed callers from dispatching
-- normal-cart snapshots through their legacy private-basket preflight.
CREATE FUNCTION public.stripe_reserve_unified(payload jsonb) RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog AS $$
 SELECT lb_billing.reserve_unified(payload)
$$;
REVOKE ALL ON FUNCTION public.stripe_reserve_unified(jsonb) FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.stripe_reserve_unified(jsonb) TO service_role;

CREATE FUNCTION public.lb_unified_buyer_state() RETURNS jsonb LANGUAGE plpgsql STABLE
SECURITY DEFINER SET search_path=pg_catalog AS $$
DECLARE who uuid:=auth.uid();result jsonb;
BEGIN
 IF who IS NULL OR NOT EXISTS(SELECT FROM public.profiles WHERE id=who AND role::text='buyer')
 OR NOT EXISTS(SELECT FROM auth.users WHERE id=who AND email_confirmed_at IS NOT NULL)
 THEN RAISE EXCEPTION USING ERRCODE='42501',MESSAGE='Confirmed buyer required'; END IF;
 SELECT jsonb_build_object('actor',who,'role','buyer','ready',EXISTS(SELECT FROM lb_billing.control WHERE enabled)
  AND EXISTS(SELECT FROM lb_billing.members WHERE kind='seller' AND enabled)
  AND (NOT EXISTS(SELECT FROM lb_billing.members WHERE actor=who) OR lb_billing.member_ok(who,'buyer'))
  AND has_function_privilege('authenticated','public.lb_prepare_unified_sandbox(jsonb)','execute'),
 'pending',(SELECT jsonb_build_object('attempt',id,'amount_minor',amount) FROM lb_billing.payment_attempts WHERE buyer_id=who AND status='pending'),
 'draft',(SELECT jsonb_build_object('details',q.details,
  'lines',(SELECT jsonb_agg(jsonb_build_array(i->>'product_id',(i->>'quantity')::numeric,(i->>'cents')::bigint) ORDER BY i->>'product_id') FROM jsonb_array_elements(q.items)i),
  'display',(SELECT jsonb_agg(jsonb_build_array(i->>'product_id',i->>'product_name',i->>'unit') ORDER BY i->>'product_id') FROM jsonb_array_elements(q.items)i))
  FROM lb_billing.unified_quotes q WHERE q.buyer=who AND NOT q.revoked
  AND NOT EXISTS(SELECT FROM lb_billing.payment_attempts a WHERE a.buyer_id=q.buyer AND a.token=q.token AND a.paid_at IS NOT NULL)
  ORDER BY q.created_at DESC LIMIT 1),
 'orders',coalesce((SELECT jsonb_agg(jsonb_build_object('id',coalesce(a.order_id,x.cod_id),'buyer_id',who,
  'isTest',true,'paymentState',coalesce(a.status,'unpaid'),'payment_method',x.method,'status',x.fulfillment,
  'delivery_method',x.delivery,'contact_name',coalesce(q.details->>'full_name','TEST transaction'),'phone',coalesce(q.details->>'phone',''),
  'business_name',coalesce(q.details->>'business',''),'delivery_address',coalesce(q.details->>'address',''),
  'subtotal',x.minor/100.0,'total',x.minor/100.0,'created_at',coalesce(a.paid_at,x.created),'buyer_hidden',false,
  'order_items',(SELECT jsonb_agg(i||jsonb_build_object('seller_id',coalesce(i->'source_seller_id',i->'seller_id'),'seller_status',x.fulfillment,
  'products',coalesce(i->'products',jsonb_build_object('image_url','/assets/category-'||CASE i->>'product_id' WHEN 'TEST-B' THEN 'eggs' WHEN 'TEST-C' THEN 'herbs' WHEN 'TEST-D' THEN 'meat' ELSE 'vegetables' END||'-v2.png','farms',jsonb_build_object('farm_name','Test Garden'))))) FROM jsonb_array_elements(x.items)i)) ORDER BY x.created DESC)
  FROM lb_preview.checkouts x LEFT JOIN lb_billing.payment_attempts a ON a.buyer_id=x.buyer AND a.token=x.token
  LEFT JOIN lb_billing.unified_quotes q ON q.buyer=x.buyer AND q.token=x.token
  WHERE x.buyer=who AND coalesce(a.order_id,x.cod_id) IS NOT NULL),'[]')) INTO result;
 RETURN result;
END $$;
REVOKE ALL ON FUNCTION public.lb_unified_buyer_state() FROM PUBLIC,anon,authenticated,service_role;
GRANT EXECUTE ON FUNCTION public.lb_unified_buyer_state() TO authenticated;

CREATE OR REPLACE FUNCTION lb_preview.guard_attempt() RETURNS trigger LANGUAGE plpgsql SET search_path=pg_catalog AS $function$
begin
 if tg_op='INSERT' then
  if exists(select from lb_billing.unified_quotes where buyer=new.buyer_id and token=new.token) then
   if not exists(select from lb_billing.unified_quotes q join lb_preview.checkouts x on x.buyer=q.buyer and x.token=q.token
     where q.buyer=new.buyer_id and q.token=new.token and q.id=new.id and not q.revoked
     and q.minor=new.amount and x.minor=q.minor and x.method='stripe' and x.items=(select jsonb_agg(i||jsonb_build_object('source_seller_id',i->'seller_id','seller_id',q.operator) order by n) from jsonb_array_elements(q.items) with ordinality as entries(i,n)) and x.seller=q.operator)
   then raise exception 'Owned immutable checkout snapshot required'; end if;
  elsif not exists(select from lb_preview.checkouts x where x.buyer=new.buyer_id and x.token=new.token
    and x.method='stripe' and x.minor=new.amount and x.items=lb_preview.cart(new.buyer_id))
  then raise exception 'Refresh basket'; end if;
 elsif new.order_id is not null and old.order_id is null and not exists(
  select from lb_billing.unified_quotes where buyer=new.buyer_id and token=new.token) then
  delete from lb_billing.basket where buyer=new.buyer_id;
 end if;
 return new;
end $function$;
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
   perform from lb_billing.unified_quotes where buyer=a.buyer_id and token=a.token for share;
   -- Freeze operator membership and SKU eligibility during final settlement.
   perform from lb_billing.catalog c join lb_billing.lines l using(sku)
     where l.attempt=a.id order by c.sku for share of c;
   perform from lb_billing.members m where m.actor=a.buyer_id or m.actor in
     (select seller from lb_billing.lines where attempt=a.id) order by m.actor for share;
   if left(coalesce(payload->>'intent',''),3)<>'pi_' or (a.intent_id is not null and a.intent_id<>payload->>'intent') then raise exception 'Intent mismatch'; end if;
   if a.paid_at is not null then return '{"ok":true}'; end if;
   if a.released_at is not null or not lb_billing.member_ok(a.buyer_id,'buyer')
     or exists(select from lb_billing.lines l join lb_billing.catalog c using(sku) where l.attempt=a.id
        and ((not c.enabled and not lb_billing.unified_line_ok(c.sku,a.buyer_id,a.token)) or not lb_billing.member_ok(l.seller,'seller'))) then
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
NOTIFY pgrst, 'reload schema';
COMMIT;
