-- =============================================================================
-- The Aurelia: abuse protection (rate limiting) + Razorpay refunds from the folio
-- Run after 202611280002_pms_booking_engine.sql.
-- =============================================================================

-- ---------------------------------------------------------------------------
-- 1. Fixed-window rate limiting for public endpoints.
--    Buckets are "<route>:<sha256(ip)>" so no raw IP address is stored.
-- ---------------------------------------------------------------------------
create table if not exists rate_limit_buckets (
  bucket text not null,
  window_start timestamptz not null,
  hits integer not null default 0,
  primary key (bucket, window_start)
);
alter table rate_limit_buckets enable row level security;

create or replace function hit_rate_limit(p_bucket text, p_limit integer, p_window_seconds integer)
returns boolean language plpgsql security definer set search_path = public as $$
declare v_start timestamptz; v_hits integer;
begin
  if p_bucket is null or length(p_bucket) = 0 or length(p_bucket) > 200 then raise exception 'Invalid rate-limit bucket'; end if;
  if p_limit < 1 or p_window_seconds < 1 or p_window_seconds > 86400 then raise exception 'Invalid rate-limit window'; end if;
  v_start := to_timestamp(floor(extract(epoch from now()) / p_window_seconds) * p_window_seconds);
  insert into rate_limit_buckets(bucket, window_start, hits) values (p_bucket, v_start, 1)
  on conflict (bucket, window_start) do update set hits = rate_limit_buckets.hits + 1
  returning hits into v_hits;
  return v_hits <= p_limit;
end $$;

create extension if not exists pg_cron;
select cron.unschedule(jobid) from cron.job where jobname = 'aurelia-rate-limit-cleanup';
select cron.schedule('aurelia-rate-limit-cleanup', '7 * * * *',
  $job$ delete from rate_limit_buckets where window_start < now() - interval '1 day' $job$);

-- ---------------------------------------------------------------------------
-- 2. Razorpay refunds
-- ---------------------------------------------------------------------------
create table if not exists payment_refunds (
  id uuid primary key default gen_random_uuid(),
  reservation_id uuid not null references reservations(id) on delete cascade,
  provider_payment_id text not null,
  provider_refund_id text unique,
  amount numeric(12,2) not null check (amount > 0),
  status text not null default 'REQUESTED' check (status in ('REQUESTED','PENDING','PROCESSED','FAILED')),
  reason text not null,
  source text not null default 'FOLIO' check (source in ('FOLIO','GATEWAY')),
  folio_entry_id uuid references folio_entries(id),
  requested_by uuid references profiles(id),
  error text,
  raw_event jsonb,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  processed_at timestamptz
);
create index if not exists payment_refunds_payment_idx on payment_refunds(provider_payment_id);
create index if not exists payment_refunds_reservation_idx on payment_refunds(reservation_id, created_at);
alter table payment_refunds enable row level security;

-- Net refundable on one gateway payment (requested, pending and processed refunds all count).
create or replace function razorpay_refundable(p_provider_payment_id text)
returns numeric language sql stable security definer set search_path = public as $$
  select greatest(0,
    coalesce((select total from folio_entries where provider_payment_id = p_provider_payment_id and entry_type = 'PAYMENT' and voided_at is null), 0)
    - coalesce((select sum(amount) from payment_refunds where provider_payment_id = p_provider_payment_id and status <> 'FAILED'), 0));
$$;

-- Step 1 (before calling Razorpay): validate, lock the payment and reserve the amount.
create or replace function begin_razorpay_refund(p_reservation_id uuid, p_provider_payment_id text, p_amount numeric, p_reason text, p_user uuid)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_pay folio_entries; v_refundable numeric; v_id uuid;
begin
  select * into v_pay from folio_entries
   where provider_payment_id = p_provider_payment_id and reservation_id = p_reservation_id
     and entry_type = 'PAYMENT' and payment_method = 'RAZORPAY' and voided_at is null
   for update;
  if not found then raise exception 'This Razorpay payment is not on the folio.'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Enter a refund amount above zero.'; end if;
  if round(p_amount, 2) <> p_amount then raise exception 'Refund amount can have at most 2 decimals.'; end if;
  if coalesce(length(trim(p_reason)), 0) < 3 then raise exception 'Enter a reason for the refund.'; end if;
  if exists (select 1 from payment_refunds where provider_payment_id = p_provider_payment_id and status = 'REQUESTED' and created_at > now() - interval '10 minutes') then
    raise exception 'A refund for this payment is already being processed. Refresh in a minute.';
  end if;
  v_refundable := razorpay_refundable(p_provider_payment_id);
  if p_amount > v_refundable + 0.001 then
    raise exception 'Only % can still be refunded on this payment.', to_char(v_refundable, 'FM999999990.00');
  end if;
  insert into payment_refunds(reservation_id, provider_payment_id, amount, reason, requested_by)
  values (p_reservation_id, p_provider_payment_id, p_amount, trim(p_reason), p_user)
  returning id into v_id;
  return jsonb_build_object('refund_id', v_id, 'refundable_before', v_refundable);
end $$;

-- Post (once) the folio REFUND line for a refund row.
create or replace function post_refund_to_folio(p_refund_id uuid)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_ref payment_refunds; v_entry uuid;
begin
  select * into v_ref from payment_refunds where id = p_refund_id for update;
  if not found then raise exception 'Refund not found.'; end if;
  if v_ref.folio_entry_id is not null then return v_ref.folio_entry_id; end if;
  insert into folio_entries(reservation_id, entry_type, category, description, amount, payment_method, reference, posted_by)
  values (v_ref.reservation_id, 'REFUND', 'SETTLEMENT',
          'Refund via Razorpay' || case when v_ref.source = 'GATEWAY' then ' (dashboard)' else '' end || ': ' || left(v_ref.reason, 120),
          v_ref.amount, 'RAZORPAY', coalesce(v_ref.provider_refund_id, v_ref.provider_payment_id), v_ref.requested_by)
  returning id into v_entry;
  update payment_refunds set folio_entry_id = v_entry, updated_at = now() where id = p_refund_id;
  return v_entry;
end $$;

-- Step 2a: Razorpay accepted the refund (status pending or processed).
create or replace function complete_razorpay_refund(p_refund_id uuid, p_provider_refund_id text, p_status text, p_raw jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_status text := case lower(coalesce(p_status, '')) when 'processed' then 'PROCESSED' else 'PENDING' end;
begin
  update payment_refunds set provider_refund_id = p_provider_refund_id,
    status = case when status = 'PROCESSED' then status else v_status end,
    processed_at = case when v_status = 'PROCESSED' then coalesce(processed_at, now()) else processed_at end,
    raw_event = p_raw, updated_at = now()
  where id = p_refund_id and status in ('REQUESTED','PENDING','PROCESSED');
  if not found then raise exception 'Refund is not open.'; end if;
  perform post_refund_to_folio(p_refund_id);
  return jsonb_build_object('refund_id', p_refund_id, 'status', v_status);
end $$;

-- Step 2b: Razorpay rejected the API call. Nothing was refunded; the amount is released.
create or replace function fail_razorpay_refund(p_refund_id uuid, p_error text)
returns void language plpgsql security definer set search_path = public as $$
begin
  update payment_refunds set status = 'FAILED', error = left(coalesce(p_error, 'Gateway error'), 500), updated_at = now()
  where id = p_refund_id and status = 'REQUESTED' and folio_entry_id is null;
end $$;

-- Webhook sync (refund.created / refund.processed / refund.failed). Idempotent.
-- Also records refunds made directly in the Razorpay dashboard, so the folio always matches the gateway.
create or replace function sync_razorpay_refund(p_provider_refund_id text, p_provider_payment_id text, p_amount numeric,
                                                p_status text, p_notes_refund_id text, p_raw jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_ref payment_refunds; v_pay folio_entries; v_status text; v_prev text;
begin
  v_status := case lower(coalesce(p_status, '')) when 'processed' then 'PROCESSED' when 'failed' then 'FAILED' else 'PENDING' end;
  select * into v_ref from payment_refunds where provider_refund_id = p_provider_refund_id for update;
  if not found and p_notes_refund_id ~* '^[0-9a-f-]{36}$' then
    select * into v_ref from payment_refunds where id = p_notes_refund_id::uuid and provider_payment_id = p_provider_payment_id for update;
  end if;

  if v_ref.id is null then
    -- Refund created outside the PMS (Razorpay dashboard).
    if v_status = 'FAILED' then return jsonb_build_object('result', 'IGNORED_FAILED_UNKNOWN'); end if;
    select * into v_pay from folio_entries where provider_payment_id = p_provider_payment_id and entry_type = 'PAYMENT' and voided_at is null;
    if not found then return jsonb_build_object('result', 'UNKNOWN_PAYMENT'); end if;
    insert into payment_refunds(reservation_id, provider_payment_id, provider_refund_id, amount, status, reason, source, raw_event, processed_at)
    values (v_pay.reservation_id, p_provider_payment_id, p_provider_refund_id, p_amount, v_status, 'Refunded from Razorpay dashboard', 'GATEWAY', p_raw,
            case when v_status = 'PROCESSED' then now() end)
    returning * into v_ref;
    perform post_refund_to_folio(v_ref.id);
    return jsonb_build_object('result', 'RECORDED', 'refund_id', v_ref.id, 'reservation_id', v_ref.reservation_id, 'status', v_status);
  end if;

  v_prev := v_ref.status;
  if v_prev = 'FAILED' or (v_prev = 'PROCESSED' and v_status <> 'FAILED') then
    return jsonb_build_object('result', 'DUPLICATE', 'refund_id', v_ref.id, 'reservation_id', v_ref.reservation_id, 'status', v_prev);
  end if;

  update payment_refunds set provider_refund_id = coalesce(provider_refund_id, p_provider_refund_id), status = v_status, raw_event = p_raw,
    processed_at = case when v_status = 'PROCESSED' then coalesce(processed_at, now()) else processed_at end, updated_at = now()
  where id = v_ref.id;

  if v_status = 'FAILED' then
    -- Money never left: reverse the folio refund line (kept for audit).
    update folio_entries set voided_at = now(), void_reason = 'Razorpay refund failed'
     where id = v_ref.folio_entry_id and voided_at is null;
  else
    perform post_refund_to_folio(v_ref.id);
  end if;
  return jsonb_build_object('result', 'UPDATED', 'refund_id', v_ref.id, 'reservation_id', v_ref.reservation_id, 'status', v_status, 'previous', v_prev);
end $$;

-- Payment status: a stay whose gateway/desk money has all been returned shows REFUNDED.
create or replace function refresh_reservation_payment(p_reservation_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_paid numeric; v_charges numeric; v_expected numeric; v_refunds numeric; v_res reservations;
begin
  select * into v_res from reservations where id = p_reservation_id;
  if not found then return; end if;
  select coalesce(sum(case entry_type when 'PAYMENT' then total when 'REFUND' then -total else 0 end), 0),
         coalesce(sum(case when entry_type = 'CHARGE' then total when entry_type = 'ADJUSTMENT' then -total else 0 end), 0),
         coalesce(sum(case when entry_type = 'REFUND' then total else 0 end), 0)
    into v_paid, v_charges, v_refunds
  from folio_entries where reservation_id = p_reservation_id and voided_at is null;
  v_expected := greatest(coalesce(v_res.total_amount, 0), v_charges);
  update reservations set amount_paid = v_paid,
    payment_status = case
      when v_paid > 0 and v_expected > 0 and v_paid >= v_expected - 0.009 then 'PAID'::payment_status
      when v_paid > 0 then 'PARTIALLY_PAID'::payment_status
      when v_refunds > 0 then 'REFUNDED'::payment_status
      when payment_status in ('REFUNDED','FAILED') then payment_status
      else 'PENDING'::payment_status end,
    updated_at = now()
  where id = p_reservation_id;
end $$;

-- ---------------------------------------------------------------------------
-- 3. Lock down: server (service role) only.
-- ---------------------------------------------------------------------------
revoke all on rate_limit_buckets, payment_refunds from anon, authenticated;
grant all on rate_limit_buckets, payment_refunds to service_role;
do $$ declare f text; begin
  foreach f in array array[
    'hit_rate_limit(text,integer,integer)', 'razorpay_refundable(text)',
    'begin_razorpay_refund(uuid,text,numeric,text,uuid)', 'post_refund_to_folio(uuid)',
    'complete_razorpay_refund(uuid,text,text,jsonb)', 'fail_razorpay_refund(uuid,text)',
    'sync_razorpay_refund(text,text,numeric,text,text,jsonb)', 'refresh_reservation_payment(uuid)']
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;
