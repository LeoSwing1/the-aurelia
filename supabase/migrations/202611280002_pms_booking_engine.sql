-- The Aurelia PMS, part 2 of 2: direct booking engine pricing, payment options, folio,
-- GST invoices, front desk (walk-ins, room moves, date changes) and night audit.
-- Run after 202611280001_pms_payment_status.sql (and all earlier migrations).
--
-- Business dates use Asia/Kolkata. Every money value is INR, rounded to 2 decimals.
-- All functions are SECURITY DEFINER and executable only by service_role (called from
-- authenticated, role-checked Next.js API routes).

-- ---------------------------------------------------------------------------
-- 1. Hotel settings (single row) and GST slabs
-- ---------------------------------------------------------------------------
create table if not exists hotel_settings (
  id boolean primary key default true check (id),
  legal_name text,
  gstin text,
  address text,
  state_name text,
  state_code text,
  phone text,
  email text,
  invoice_prefix text not null default 'AUR',
  sac_code text not null default '996311',
  allow_full_payment boolean not null default true,
  allow_advance_payment boolean not null default true,
  allow_pay_at_hotel boolean not null default true,
  advance_percent numeric(5,2) not null default 30 check (advance_percent > 0 and advance_percent < 100),
  check_in_time text not null default '12:00',
  check_out_time text not null default '11:00',
  updated_at timestamptz not null default now(),
  updated_by uuid references profiles(id)
);
insert into hotel_settings(id) values (true) on conflict (id) do nothing;

-- GST is chosen per room per night on the value of supply (room tariff incl. extra bed/guest charges).
-- A slab applies when value > min_amount and (max_amount is null or value <= max_amount).
create table if not exists gst_slabs (
  id uuid primary key default gen_random_uuid(),
  category text not null default 'ROOM' check (category in ('ROOM','FOOD','SERVICE')),
  min_amount numeric(12,2) not null default 0,
  max_amount numeric(12,2),
  rate_percent numeric(5,2) not null check (rate_percent >= 0 and rate_percent <= 28),
  note text,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  check (max_amount is null or max_amount > min_amount)
);
do $$ begin
  if not exists (select 1 from gst_slabs) then
    insert into gst_slabs(category,min_amount,max_amount,rate_percent,note) values
      ('ROOM',0,7500,5,'Room tariff up to Rs 7,500 per room per night incl. extra bed: 5% without ITC (Notification 15/2025-CTR, w.e.f. 22 Sep 2025). Confirm with your CA.'),
      ('ROOM',7500,null,18,'Room tariff above Rs 7,500 per room per night: 18% with ITC.'),
      ('FOOD',0,null,5,'Restaurant service outside specified premises: 5% without ITC. Confirm with your CA.'),
      ('SERVICE',0,null,18,'Other services (laundry, transport, etc.): verify the correct rate per service with your CA.');
  end if;
end $$;

create or replace function gst_rate_for(p_category text, p_value numeric)
returns numeric language sql stable security definer set search_path = public as $$
  select coalesce((
    select rate_percent from gst_slabs
    where active and category = p_category and p_value > min_amount and (max_amount is null or p_value <= max_amount)
    order by min_amount desc limit 1), 0)
$$;

-- ---------------------------------------------------------------------------
-- 2. Rate plans
-- ---------------------------------------------------------------------------
alter table room_types
  add column if not exists base_occupancy integer not null default 2 check (base_occupancy >= 1),
  add column if not exists extra_adult_rate numeric(12,2) not null default 0 check (extra_adult_rate >= 0),
  add column if not exists extra_child_rate numeric(12,2) not null default 0 check (extra_child_rate >= 0);

-- room_rates (from migration 001) becomes the rate-plan table: seasonal ranges, weekday rules, priority.
alter table room_rates
  add column if not exists days_of_week smallint[],          -- 0 = Sunday ... 6 = Saturday; null = every day
  add column if not exists priority integer not null default 0,
  add column if not exists min_nights integer not null default 1 check (min_nights >= 1),
  add column if not exists notes text,
  add column if not exists updated_at timestamptz not null default now();

-- Nightly rate for one room of a category on a date: highest-priority matching plan, else base rate.
create or replace function nightly_rate_for(p_room_type_id uuid, p_date date, p_nights integer default 1)
returns numeric language plpgsql stable security definer set search_path = public as $$
declare v_rate numeric; v_base numeric;
begin
  select nightly_rate into v_rate from room_rates
  where room_type_id = p_room_type_id and active
    and (valid_from is null or p_date >= valid_from)
    and (valid_to is null or p_date <= valid_to)
    and (days_of_week is null or extract(dow from p_date)::smallint = any(days_of_week))
    and min_nights <= greatest(p_nights, 1)
  order by priority desc, created_at desc limit 1;
  if v_rate is not null then return v_rate; end if;
  select base_rate into v_base from room_types where id = p_room_type_id;
  return v_base;
end $$;

-- Full price of a stay, night by night. Discount is spread evenly across nights before tax.
-- Returns {currency, nights:[{date,rate,rooms,extra,discount,taxable,tax_rate,tax}], room_total, discount, taxable, tax, total}.
create or replace function price_stay(
  p_room_type_id uuid, p_check_in date, p_check_out date,
  p_adults integer, p_children integer, p_rooms integer,
  p_rate_override numeric default null, p_discount numeric default 0
) returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_type room_types; v_nights integer; v_day date; v_i integer := 0;
  v_rate numeric; v_extra numeric; v_gross numeric; v_disc numeric; v_disc_left numeric;
  v_taxable numeric; v_tax_rate numeric; v_tax numeric;
  v_lines jsonb := '[]'::jsonb; v_room_total numeric := 0; v_taxable_total numeric := 0; v_tax_total numeric := 0;
  v_extra_adults integer;
begin
  select * into v_type from room_types where id = p_room_type_id;
  if not found then raise exception 'Room category not found.'; end if;
  v_nights := p_check_out - p_check_in;
  if v_nights < 1 then raise exception 'Departure must be after arrival.'; end if;
  if p_rooms < 1 then raise exception 'At least one room is required.'; end if;
  v_disc_left := greatest(coalesce(p_discount, 0), 0);
  v_extra_adults := greatest(0, p_adults - v_type.base_occupancy * p_rooms);
  for v_day in select generate_series(p_check_in, p_check_out - 1, interval '1 day')::date loop
    v_i := v_i + 1;
    v_rate := coalesce(p_rate_override, nightly_rate_for(v_type.id, v_day, v_nights));
    if v_rate is null then raise exception 'No room rate is configured for % on %.', v_type.name, v_day; end if;
    v_extra := v_extra_adults * v_type.extra_adult_rate + greatest(p_children, 0) * v_type.extra_child_rate;
    v_gross := round(v_rate * p_rooms + v_extra, 2);
    v_disc := case when v_i = v_nights then v_disc_left else least(v_disc_left, round(coalesce(p_discount, 0) / v_nights, 2)) end;
    v_disc := least(v_disc, v_gross);
    v_disc_left := v_disc_left - v_disc;
    v_taxable := v_gross - v_disc;
    v_tax_rate := gst_rate_for('ROOM', round(v_taxable / p_rooms, 2));
    v_tax := round(v_taxable * v_tax_rate / 100, 2);
    v_lines := v_lines || jsonb_build_object('date', v_day, 'rate', v_rate, 'rooms', p_rooms, 'extra', v_extra,
      'discount', v_disc, 'taxable', v_taxable, 'tax_rate', v_tax_rate, 'tax', v_tax);
    v_room_total := v_room_total + v_gross; v_taxable_total := v_taxable_total + v_taxable; v_tax_total := v_tax_total + v_tax;
  end loop;
  return jsonb_build_object('currency', coalesce(v_type.currency, 'INR'), 'room_type', v_type.name, 'nights', v_lines,
    'night_count', v_nights, 'room_total', v_room_total, 'discount', v_room_total - v_taxable_total,
    'taxable', v_taxable_total, 'tax', v_tax_total, 'total', v_taxable_total + v_tax_total);
end $$;

-- Rooms of a category still sellable for every night of a stay (holds, confirmed and in-house count).
create or replace function category_available_quantity(p_room_type_id uuid, p_check_in date, p_check_out date, p_exclude uuid default null)
returns integer language plpgsql stable security definer set search_path = public as $$
declare v_inventory integer; v_day date; v_used integer; v_min integer;
begin
  select total_inventory into v_inventory from room_types where id = p_room_type_id;
  v_min := coalesce(v_inventory, 0);
  for v_day in select generate_series(p_check_in, p_check_out - 1, interval '1 day')::date loop
    select coalesce(sum(room_quantity), 0) into v_used from reservations
    where room_type_id = p_room_type_id and (p_exclude is null or id <> p_exclude)
      and check_in <= v_day and check_out > v_day
      and (status in ('CONFIRMED','CHECKED_IN') or (status = 'AWAITING_PAYMENT' and payment_expires_at > now()));
    v_min := least(v_min, v_inventory - v_used);
  end loop;
  return greatest(v_min, 0);
end $$;

-- Public booking-engine quote: availability, nightly prices, GST, total and payment options.
create or replace function quote_stay(p_room_type_code text, p_check_in date, p_check_out date,
  p_adults integer, p_children integer, p_rooms integer)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_type room_types; v_price jsonb; v_available integer; v_s hotel_settings; v_total numeric;
begin
  if p_check_in < (now() at time zone 'Asia/Kolkata')::date or p_check_out <= p_check_in then raise exception 'Choose valid future arrival and departure dates.'; end if;
  if p_check_out - p_check_in > 30 then raise exception 'Online requests are limited to 30 nights. Please contact the hotel for longer stays.'; end if;
  if p_rooms < 1 or p_rooms > 5 then raise exception 'Room quantity must be between 1 and 5.'; end if;
  select * into v_type from room_types where code = p_room_type_code and active;
  if not found then raise exception 'Selected room category is unavailable.'; end if;
  if p_adults > v_type.max_adults * p_rooms or p_children > v_type.max_children * p_rooms then
    return jsonb_build_object('available', false, 'reason', 'CAPACITY', 'message', 'Guest count exceeds the capacity of the selected rooms. Add a room or choose another category.');
  end if;
  v_available := category_available_quantity(v_type.id, p_check_in, p_check_out);
  v_price := price_stay(v_type.id, p_check_in, p_check_out, p_adults, p_children, p_rooms);
  select * into v_s from hotel_settings where id;
  v_total := (v_price->>'total')::numeric;
  return v_price || jsonb_build_object(
    'available', v_available >= p_rooms, 'available_quantity', v_available,
    'reason', case when v_available >= p_rooms then null else 'SOLD_OUT' end,
    'payment_options', jsonb_build_object(
      'full', v_s.allow_full_payment,
      'advance', v_s.allow_advance_payment,
      'pay_at_hotel', v_s.allow_pay_at_hotel,
      'advance_percent', v_s.advance_percent,
      'advance_amount', round(v_total * v_s.advance_percent / 100, 2)));
end $$;

-- ---------------------------------------------------------------------------
-- 3. Reservation columns for payment options, approved pricing and registration
-- ---------------------------------------------------------------------------
alter table reservations
  add column if not exists payment_option text not null default 'FULL' check (payment_option in ('FULL','ADVANCE','PAY_AT_HOTEL')),
  add column if not exists amount_paid numeric(12,2) not null default 0,
  add column if not exists amount_due_now numeric(12,2),
  add column if not exists quoted_total numeric(12,2),
  add column if not exists quote_snapshot jsonb,
  add column if not exists rate_schedule jsonb,
  add column if not exists actual_check_in timestamptz,
  add column if not exists actual_check_out timestamptz,
  add column if not exists id_type text,
  add column if not exists id_last4 text check (id_last4 is null or id_last4 ~ '^[A-Za-z0-9]{1,4}$'),
  add column if not exists nationality text,
  add column if not exists guest_address text,
  add column if not exists billing_company text,
  add column if not exists billing_gstin text check (billing_gstin is null or billing_gstin ~ '^[0-9]{2}[A-Z0-9]{13}$');

alter table reservations drop constraint if exists reservations_source_check;
alter table reservations add constraint reservations_source_check check (source in ('WEBSITE','WALK_IN','PHONE','EMAIL','OTA','CORPORATE','TRAVEL_AGENT'));

-- ---------------------------------------------------------------------------
-- 4. Folio (guest ledger)
-- ---------------------------------------------------------------------------
create table if not exists folio_entries (
  id uuid primary key default gen_random_uuid(),
  reservation_id uuid not null references reservations(id) on delete cascade,
  entry_type text not null check (entry_type in ('CHARGE','PAYMENT','ADJUSTMENT','REFUND')),
  category text not null default 'MISC' check (category in ('ROOM','FOOD','BEVERAGE','LAUNDRY','SPA','TRANSPORT','MINIBAR','EVENT','SERVICE','MISC','DISCOUNT','SETTLEMENT','DEPOSIT')),
  description text not null,
  service_date date not null default ((now() at time zone 'Asia/Kolkata')::date),
  quantity numeric(10,2) not null default 1,
  amount numeric(12,2) not null check (amount >= 0),
  tax_rate numeric(5,2) not null default 0,
  tax_amount numeric(12,2) not null default 0 check (tax_amount >= 0),
  total numeric(12,2) generated always as (amount + tax_amount) stored,
  payment_method text check (payment_method is null or payment_method in ('CASH','CARD','UPI','BANK_TRANSFER','RAZORPAY','OTHER')),
  reference text,
  provider_payment_id text unique,
  invoice_id uuid references invoices(id),
  posted_by uuid references profiles(id),
  created_at timestamptz not null default now(),
  voided_at timestamptz,
  voided_by uuid references profiles(id),
  void_reason text,
  check (entry_type <> 'PAYMENT' or payment_method is not null)
);
create index if not exists folio_entries_reservation_idx on folio_entries(reservation_id, created_at);
create index if not exists folio_entries_service_date_idx on folio_entries(service_date) where voided_at is null;
-- One room charge per reservation per night; one approval add-on posting per reservation.
create unique index if not exists folio_room_night_uq on folio_entries(reservation_id, service_date)
  where entry_type = 'CHARGE' and category = 'ROOM' and voided_at is null;
create unique index if not exists folio_addon_uq on folio_entries(reservation_id)
  where entry_type = 'CHARGE' and reference = 'APPROVAL_ADDON' and voided_at is null;

-- Balance = charges - payments - credits + refunds (voided entries excluded). Positive = guest owes.
create or replace function folio_balance(p_reservation_id uuid)
returns numeric language sql stable security definer set search_path = public as $$
  select coalesce(sum(case entry_type when 'CHARGE' then total when 'REFUND' then total else -total end), 0)
  from folio_entries where reservation_id = p_reservation_id and voided_at is null
$$;

-- Keep reservations.amount_paid / payment_status in step with the folio.
create or replace function refresh_reservation_payment(p_reservation_id uuid)
returns void language plpgsql security definer set search_path = public as $$
declare v_paid numeric; v_charges numeric; v_expected numeric; v_res reservations;
begin
  select * into v_res from reservations where id = p_reservation_id;
  if not found then return; end if;
  select coalesce(sum(case entry_type when 'PAYMENT' then total when 'REFUND' then -total else 0 end), 0),
         coalesce(sum(case when entry_type = 'CHARGE' then total when entry_type = 'ADJUSTMENT' then -total else 0 end), 0)
    into v_paid, v_charges
  from folio_entries where reservation_id = p_reservation_id and voided_at is null;
  v_expected := greatest(coalesce(v_res.total_amount, 0), v_charges);
  update reservations set amount_paid = v_paid,
    payment_status = case
      when v_paid > 0 and v_expected > 0 and v_paid >= v_expected - 0.009 then 'PAID'::payment_status
      when v_paid > 0 then 'PARTIALLY_PAID'::payment_status
      when payment_status in ('REFUNDED','FAILED') then payment_status
      else 'PENDING'::payment_status end,
    updated_at = now()
  where id = p_reservation_id;
end $$;

create or replace function folio_entries_after_change() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  perform refresh_reservation_payment(coalesce(new.reservation_id, old.reservation_id));
  return null;
end $$;
drop trigger if exists folio_entries_refresh_payment on folio_entries;
create trigger folio_entries_refresh_payment after insert or update on folio_entries
  for each row execute function folio_entries_after_change();

-- Backfill: payments captured before the folio existed become folio payments.
insert into folio_entries(reservation_id, entry_type, category, description, amount, payment_method, reference, provider_payment_id, created_at)
select pt.reservation_id, 'PAYMENT', 'DEPOSIT', 'Online payment (Razorpay)', pt.amount, 'RAZORPAY', pt.provider_order_id, pt.provider_payment_id, pt.created_at
from payment_transactions pt
where pt.status = 'CAPTURED' and pt.provider_payment_id is not null
  and not exists (select 1 from folio_entries f where f.provider_payment_id = pt.provider_payment_id);

-- Post room charges for every night of the stay before p_up_to that is not yet posted.
create or replace function post_room_charges(p_reservation_id uuid, p_up_to date, p_actor uuid default null)
returns integer language plpgsql security definer set search_path = public as $$
declare v_res reservations; v_type room_types; v_day date; v_line jsonb; v_price jsonb; v_count integer := 0;
begin
  select * into v_res from reservations where id = p_reservation_id;
  if not found then raise exception 'Reservation not found.'; end if;
  select * into v_type from room_types where id = v_res.room_type_id;
  for v_day in select generate_series(v_res.check_in, least(p_up_to, v_res.check_out) - 1, interval '1 day')::date loop
    if exists (select 1 from folio_entries where reservation_id = v_res.id and entry_type = 'CHARGE' and category = 'ROOM' and service_date = v_day and voided_at is null) then
      continue;
    end if;
    select t.n into v_line from jsonb_array_elements(coalesce(v_res.rate_schedule->'nights', '[]'::jsonb)) as t(n) where (t.n->>'date')::date = v_day limit 1;
    if v_line is null then
      v_price := price_stay(v_res.room_type_id, v_day, v_day + 1, v_res.adults, v_res.children, v_res.room_quantity);
      v_line := v_price->'nights'->0;
    end if;
    insert into folio_entries(reservation_id, entry_type, category, description, service_date, quantity, amount, tax_rate, tax_amount, reference, posted_by)
    values (v_res.id, 'CHARGE', 'ROOM', 'Room charges: ' || v_type.name || ' × ' || v_res.room_quantity, v_day, v_res.room_quantity,
      (v_line->>'taxable')::numeric, (v_line->>'tax_rate')::numeric, (v_line->>'tax')::numeric, 'NIGHT ' || v_day, p_actor);
    v_count := v_count + 1;
    v_line := null;
  end loop;
  return v_count;
end $$;

-- ---------------------------------------------------------------------------
-- 5. Approval with payment options (replaces the single full-payment approval)
-- ---------------------------------------------------------------------------
create or replace function approve_reservation_v2(
  p_reservation_id uuid, p_actor uuid default null,
  p_payment_option text default null, p_rate_override numeric default null, p_discount numeric default 0,
  p_addons numeric default 0, p_addon_tax_percent numeric default 0, p_addon_label text default null,
  p_notes text default null
) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_res reservations; v_type room_types; v_s hotel_settings; v_price jsonb; v_option text;
  v_addons numeric; v_addon_tax numeric; v_total numeric; v_due numeric; v_status reservation_status;
begin
  select * into v_res from reservations where id = p_reservation_id for update;
  if not found or v_res.status <> 'PENDING_APPROVAL' then raise exception 'Reservation is not pending approval.'; end if;
  select * into v_type from room_types where id = v_res.room_type_id for update;
  if category_available_quantity(v_res.room_type_id, v_res.check_in, v_res.check_out, v_res.id) < v_res.room_quantity then
    raise exception 'Insufficient % inventory for these dates; choose other dates.', v_type.name;
  end if;
  select * into v_s from hotel_settings where id;
  v_option := coalesce(nullif(p_payment_option, ''), v_res.payment_option, 'FULL');
  if v_option not in ('FULL','ADVANCE','PAY_AT_HOTEL') then raise exception 'Unknown payment option.'; end if;
  if (v_option = 'FULL' and not v_s.allow_full_payment) or (v_option = 'ADVANCE' and not v_s.allow_advance_payment)
     or (v_option = 'PAY_AT_HOTEL' and not v_s.allow_pay_at_hotel) then
    raise exception 'The % payment option is switched off in hotel settings.', v_option;
  end if;
  if p_rate_override is not null and p_rate_override <= 0 then raise exception 'Nightly rate must be greater than zero.'; end if;
  v_price := price_stay(v_res.room_type_id, v_res.check_in, v_res.check_out, v_res.adults, v_res.children, v_res.room_quantity, p_rate_override, coalesce(p_discount, 0));
  v_addons := round(greatest(coalesce(p_addons, 0), 0), 2);
  v_addon_tax := round(v_addons * greatest(coalesce(p_addon_tax_percent, 0), 0) / 100, 2);
  v_total := (v_price->>'total')::numeric + v_addons + v_addon_tax;
  if v_total <= 0 then raise exception 'The approved total must be greater than zero.'; end if;
  v_due := case v_option when 'FULL' then v_total when 'ADVANCE' then round(v_total * v_s.advance_percent / 100, 2) else 0 end;
  v_status := case when v_option = 'PAY_AT_HOTEL' then 'CONFIRMED'::reservation_status else 'AWAITING_PAYMENT'::reservation_status end;

  update reservations set
    status = v_status, payment_option = v_option, total_amount = v_total, amount_due_now = v_due,
    rate_schedule = v_price || jsonb_build_object('addons', v_addons, 'addon_tax_percent', coalesce(p_addon_tax_percent, 0),
                      'addon_tax', v_addon_tax, 'addon_label', nullif(p_addon_label, ''), 'grand_total', v_total),
    pricing_breakdown = jsonb_build_object('roomName', v_type.name, 'nights', (v_price->>'night_count')::int, 'roomQuantity', v_res.room_quantity,
      'nightlyRate', coalesce(p_rate_override, (v_price->'nights'->0->>'rate')::numeric), 'roomSubtotal', (v_price->>'room_total')::numeric,
      'addOns', v_addons, 'discount', (v_price->>'discount')::numeric, 'taxAmount', (v_price->>'tax')::numeric + v_addon_tax,
      'paymentOption', v_option, 'dueNow', v_due, 'currency', 'INR'),
    front_desk_notes = coalesce(nullif(left(coalesce(p_notes, ''), 2000), ''), front_desk_notes),
    approved_at = now(),
    payment_expires_at = case when v_status = 'AWAITING_PAYMENT' then now() + interval '24 hours' else null end,
    confirmed_at = case when v_status = 'CONFIRMED' then now() else confirmed_at end,
    updated_at = now()
  where id = v_res.id returning * into v_res;

  insert into reservation_status_history(reservation_id, old_status, new_status, changed_by, note)
  values (v_res.id, 'PENDING_APPROVAL', v_status, p_actor,
    case v_option when 'FULL' then 'Approved; full payment due within 24 hours.'
      when 'ADVANCE' then 'Approved; ' || v_s.advance_percent || '% advance due within 24 hours, balance at the hotel.'
      else 'Approved and confirmed; full amount payable at the hotel.' end);
  insert into notifications(title, body, category, entity_type, entity_id)
  values ('Reservation approved', 'Reservation ' || v_res.booking_reference || ' approved (' || replace(lower(v_option), '_', ' ') || ').', 'RESERVATION', 'reservation', v_res.id);

  return jsonb_build_object('id', v_res.id, 'booking_reference', v_res.booking_reference, 'status', v_res.status,
    'payment_option', v_option, 'total_amount', v_total, 'amount_due_now', v_due, 'payment_expires_at', v_res.payment_expires_at);
end $$;

-- Amount a guest can pay online right now (0 = nothing payable online).
create or replace function online_amount_due(p_reservation_id uuid)
returns numeric language plpgsql stable security definer set search_path = public as $$
declare v_res reservations; v_balance numeric;
begin
  select * into v_res from reservations where id = p_reservation_id;
  if not found then return 0; end if;
  if v_res.status = 'AWAITING_PAYMENT' then
    if v_res.payment_expires_at is null or v_res.payment_expires_at <= now() then return 0; end if;
    return greatest(coalesce(v_res.amount_due_now, v_res.total_amount, 0) - v_res.amount_paid, 0);
  end if;
  if v_res.status in ('CONFIRMED','CHECKED_IN') then
    v_balance := greatest(coalesce(v_res.total_amount, 0), (select coalesce(sum(case when entry_type='CHARGE' then total when entry_type='ADJUSTMENT' then -total else 0 end),0) from folio_entries where reservation_id = v_res.id and voided_at is null)) - v_res.amount_paid;
    return greatest(round(v_balance, 2), 0);
  end if;
  return 0;
end $$;

-- Webhook reconciliation for full, advance and balance payments.
create or replace function mark_reservation_paid_v3(
  p_provider_order_id text, p_provider_payment_id text, p_amount numeric, p_currency text, p_raw_event jsonb default '{}'::jsonb
) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_tx payment_transactions; v_res reservations; v_due numeric; v_was reservation_status;
begin
  select * into v_tx from payment_transactions where provider_order_id = p_provider_order_id for update;
  if not found then raise exception 'Payment order is not recognised.'; end if;
  if v_tx.status = 'CAPTURED' then
    if v_tx.provider_payment_id = p_provider_payment_id then
      return jsonb_build_object('result', 'DUPLICATE', 'reservation_id', v_tx.reservation_id);
    end if;
    update payment_transactions set status = 'RECONCILIATION_REQUIRED', raw_event = coalesce(p_raw_event, '{}'::jsonb) where id = v_tx.id;
    return jsonb_build_object('result', 'RECONCILIATION_REQUIRED', 'reservation_id', v_tx.reservation_id);
  end if;
  select * into v_res from reservations where id = v_tx.reservation_id for update;
  if not found then raise exception 'Reservation for payment order was not found.'; end if;
  v_was := v_res.status;
  v_due := online_amount_due(v_res.id);

  if round(coalesce(v_tx.amount, 0), 2) <> round(coalesce(p_amount, 0), 2)
     or upper(coalesce(v_tx.currency, '')) <> upper(coalesce(p_currency, ''))
     or upper(coalesce(v_res.currency, 'INR')) <> upper(coalesce(p_currency, ''))
     -- orders are always created for the exact amount due; anything else needs a human
     or abs(round(p_amount, 2) - round(v_due, 2)) > 0.009 or v_due <= 0 then
    update payment_transactions set status = case when v_due <= 0 then 'LATE_CAPTURED_REVIEW' else 'RECONCILIATION_REQUIRED' end,
      provider_payment_id = p_provider_payment_id, raw_event = coalesce(p_raw_event, '{}'::jsonb) where id = v_tx.id;
    insert into notifications(title, body, category, entity_type, entity_id)
    values ('Payment requires review', 'A captured payment for ' || v_res.booking_reference || ' does not match the amount currently due, or arrived after the hold expired. Reconcile or refund manually. Order ' || p_provider_order_id || '.', 'PAYMENT', 'reservation', v_res.id);
    return jsonb_build_object('result', case when v_due <= 0 then 'LATE_PAYMENT_REVIEW' else 'RECONCILIATION_REQUIRED' end, 'reservation_id', v_res.id);
  end if;

  update payment_transactions set provider_payment_id = p_provider_payment_id, status = 'CAPTURED', raw_event = coalesce(p_raw_event, '{}'::jsonb) where id = v_tx.id;
  insert into folio_entries(reservation_id, entry_type, category, description, amount, payment_method, reference, provider_payment_id)
  values (v_res.id, 'PAYMENT', 'DEPOSIT',
    case when v_was = 'AWAITING_PAYMENT' and v_res.payment_option = 'ADVANCE' then 'Online advance payment (Razorpay)' else 'Online payment (Razorpay)' end,
    p_amount, 'RAZORPAY', p_provider_order_id, p_provider_payment_id)
  on conflict (provider_payment_id) do nothing;

  if v_was = 'AWAITING_PAYMENT' then
    update reservations set status = 'CONFIRMED', confirmed_at = now(), payment_expires_at = null, updated_at = now() where id = v_res.id;
    insert into reservation_status_history(reservation_id, old_status, new_status, note)
    values (v_res.id, 'AWAITING_PAYMENT', 'CONFIRMED', case when v_res.payment_option = 'ADVANCE' then 'Advance payment verified by Razorpay webhook; balance payable at the hotel.' else 'Full payment verified by Razorpay webhook.' end);
  end if;
  select * into v_res from reservations where id = v_res.id;
  insert into notifications(title, body, category, entity_type, entity_id)
  values ('Reservation payment received', 'Payment of Rs ' || p_amount || ' received for ' || v_res.booking_reference || '.', 'PAYMENT', 'reservation', v_res.id);
  return jsonb_build_object('result', 'CONFIRMED', 'reservation_id', v_res.id, 'booking_reference', v_res.booking_reference,
    'payment_status', v_res.payment_status, 'amount_paid', v_res.amount_paid, 'total_amount', v_res.total_amount, 'was_status', v_was);
end $$;

-- ---------------------------------------------------------------------------
-- 6. Front desk: assignment, check-in/out, room moves, date changes, walk-ins
-- ---------------------------------------------------------------------------
-- Room status is only checked when the stay includes today; future stays can be pre-assigned.
create or replace function assign_reservation_room_v2(p_reservation_id uuid, p_room_id uuid, p_actor uuid default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_res reservations; v_room rooms; v_assignment uuid; v_assigned integer; v_today date := (now() at time zone 'Asia/Kolkata')::date;
begin
  select * into v_res from reservations where id = p_reservation_id for update;
  if not found or v_res.status not in ('CONFIRMED','CHECKED_IN') then raise exception 'Only confirmed or in-house reservations can be assigned a room.'; end if;
  select * into v_room from rooms where id = p_room_id and active for update;
  if not found then raise exception 'Room not found or inactive.'; end if;
  if v_room.room_type_id <> v_res.room_type_id then raise exception 'Room % is not in the reserved category.', v_room.room_number; end if;
  if v_res.check_in <= v_today and v_room.status not in ('AVAILABLE','INSPECTED') then
    raise exception 'Room % is currently % and cannot be assigned for a stay starting today.', v_room.room_number, lower(v_room.status);
  end if;
  select count(*) into v_assigned from reservation_room_assignments where reservation_id = v_res.id and released_at is null;
  if v_assigned >= v_res.room_quantity then raise exception 'All rooms for this reservation are already assigned.'; end if;
  begin
    insert into reservation_room_assignments(reservation_id, room_id, stay_period, assigned_by)
    values (v_res.id, v_room.id, daterange(greatest(v_res.check_in, case when v_res.status = 'CHECKED_IN' then v_today else v_res.check_in end), v_res.check_out, '[)'), p_actor)
    returning id into v_assignment;
  exception when exclusion_violation then
    raise exception 'Room % is already assigned to another stay on these dates.', v_room.room_number;
  end;
  if v_res.status = 'CHECKED_IN' then update rooms set status = 'OCCUPIED' where id = v_room.id; end if;
  return v_assignment;
end $$;

create or replace function move_reservation_room(p_reservation_id uuid, p_from_room uuid, p_to_room uuid, p_actor uuid default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_res reservations; v_old reservation_room_assignments; v_to rooms; v_today date := (now() at time zone 'Asia/Kolkata')::date; v_start date;
begin
  select * into v_res from reservations where id = p_reservation_id for update;
  if not found or v_res.status not in ('CONFIRMED','CHECKED_IN') then raise exception 'Only confirmed or in-house reservations can change rooms.'; end if;
  select * into v_old from reservation_room_assignments where reservation_id = v_res.id and room_id = p_from_room and released_at is null for update;
  if not found then raise exception 'The current room assignment was not found.'; end if;
  select * into v_to from rooms where id = p_to_room and active for update;
  if not found then raise exception 'Target room not found or inactive.'; end if;
  if v_to.room_type_id <> v_res.room_type_id then raise exception 'Room % is in a different category. Change the reservation category first.', v_to.room_number; end if;
  v_start := case when v_res.status = 'CHECKED_IN' then greatest(v_today, v_res.check_in) else v_res.check_in end;
  if v_start <= v_today and v_to.status not in ('AVAILABLE','INSPECTED') then raise exception 'Room % is % right now.', v_to.room_number, lower(v_to.status); end if;
  update reservation_room_assignments set released_at = now() where id = v_old.id;
  begin
    insert into reservation_room_assignments(reservation_id, room_id, stay_period, assigned_by)
    values (v_res.id, v_to.id, daterange(v_start, v_res.check_out, '[)'), p_actor);
  exception when exclusion_violation then
    raise exception 'Room % is already assigned to another stay on these dates.', v_to.room_number;
  end;
  if v_res.status = 'CHECKED_IN' then
    update rooms set status = 'DIRTY' where id = p_from_room and status = 'OCCUPIED';
    update rooms set status = 'OCCUPIED' where id = v_to.id;
  end if;
  insert into audit_logs(actor_id, action, entity_type, entity_id, details)
  values (p_actor, 'ROOM_MOVE', 'reservation', v_res.id::text, jsonb_build_object('from', p_from_room, 'to', p_to_room));
  return jsonb_build_object('ok', true);
end $$;

-- Extend or shorten a stay (new departure date). Prices added nights at current rates.
create or replace function change_reservation_checkout(p_reservation_id uuid, p_new_check_out date, p_actor uuid default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_res reservations; v_add jsonb; v_nights jsonb; v_kept jsonb; v_room_total numeric; v_tax numeric; v_taxable numeric;
  v_extra numeric; v_today date := (now() at time zone 'Asia/Kolkata')::date; v_a record;
begin
  select * into v_res from reservations where id = p_reservation_id for update;
  if not found or v_res.status not in ('CONFIRMED','CHECKED_IN') then raise exception 'Only confirmed or in-house reservations can change dates.'; end if;
  if p_new_check_out <= v_res.check_in then raise exception 'Departure must be after arrival.'; end if;
  if p_new_check_out = v_res.check_out then return jsonb_build_object('ok', true, 'unchanged', true); end if;
  if v_res.status = 'CHECKED_IN' and p_new_check_out < v_today then raise exception 'An in-house stay cannot end before today.'; end if;
  if p_new_check_out > v_res.check_out then
    if category_available_quantity(v_res.room_type_id, v_res.check_out, p_new_check_out, v_res.id) < v_res.room_quantity then
      raise exception 'Not enough rooms in this category for the extra nights.';
    end if;
    v_add := price_stay(v_res.room_type_id, v_res.check_out, p_new_check_out, v_res.adults, v_res.children, v_res.room_quantity);
    v_nights := coalesce(v_res.rate_schedule->'nights', '[]'::jsonb) || (v_add->'nights');
  else
    if exists (select 1 from folio_entries where reservation_id = v_res.id and category = 'ROOM' and entry_type = 'CHARGE' and voided_at is null and service_date >= p_new_check_out) then
      raise exception 'Room charges are already posted for nights being removed. Void them on the folio first.';
    end if;
    select coalesce(jsonb_agg(t.n order by (t.n->>'date')::date), '[]'::jsonb) into v_nights
    from jsonb_array_elements(coalesce(v_res.rate_schedule->'nights', '[]'::jsonb)) as t(n) where (t.n->>'date')::date < p_new_check_out;
  end if;
  -- move assignments' end date; the exclusion constraint guards against clashes
  for v_a in select * from reservation_room_assignments where reservation_id = v_res.id and released_at is null loop
    begin
      if lower(v_a.stay_period) >= p_new_check_out then
        update reservation_room_assignments set released_at = now() where id = v_a.id;  -- segment no longer needed
      else
        update reservation_room_assignments set stay_period = daterange(lower(stay_period), p_new_check_out, '[)') where id = v_a.id;
      end if;
    exception when exclusion_violation then
      raise exception 'An assigned room is booked by another guest for the new dates. Move the guest to another room first.';
    end;
  end loop;
  select coalesce(sum((t.n->>'rate')::numeric * (t.n->>'rooms')::numeric + (t.n->>'extra')::numeric), 0),
         coalesce(sum((t.n->>'taxable')::numeric), 0), coalesce(sum((t.n->>'tax')::numeric), 0)
    into v_room_total, v_taxable, v_tax from jsonb_array_elements(v_nights) as t(n);
  v_extra := coalesce((v_res.rate_schedule->>'addons')::numeric, 0) + coalesce((v_res.rate_schedule->>'addon_tax')::numeric, 0);
  update reservations set check_out = p_new_check_out,
    rate_schedule = coalesce(rate_schedule, '{}'::jsonb) || jsonb_build_object('nights', v_nights, 'night_count', jsonb_array_length(v_nights),
      'room_total', v_room_total, 'discount', v_room_total - v_taxable, 'taxable', v_taxable, 'tax', v_tax, 'total', v_taxable + v_tax, 'grand_total', v_taxable + v_tax + v_extra),
    total_amount = v_taxable + v_tax + v_extra, updated_at = now()
  where id = v_res.id;
  insert into audit_logs(actor_id, action, entity_type, entity_id, details)
  values (p_actor, 'STAY_DATES_CHANGED', 'reservation', v_res.id::text, jsonb_build_object('from', v_res.check_out, 'to', p_new_check_out));
  perform refresh_reservation_payment(v_res.id);
  return jsonb_build_object('ok', true, 'check_out', p_new_check_out, 'total_amount', v_taxable + v_tax + v_extra);
end $$;

-- Front-desk booking (walk-in, phone, OTA entered manually, corporate...). Confirmed immediately.
create or replace function create_front_desk_reservation(
  p_guest_name text, p_guest_email text, p_guest_phone text, p_room_type_code text,
  p_check_in date, p_check_out date, p_adults integer, p_children integer, p_rooms integer,
  p_source text, p_payment_option text default 'PAY_AT_HOTEL', p_rate_override numeric default null,
  p_discount numeric default 0, p_notes text default null, p_actor uuid default null
) returns jsonb language plpgsql security definer set search_path = public as $$
declare v_type room_types; v_guest uuid; v_price jsonb; v_res reservations; v_today date := (now() at time zone 'Asia/Kolkata')::date; v_email text;
begin
  if p_check_in < v_today or p_check_out <= p_check_in then raise exception 'Choose valid arrival and departure dates.'; end if;
  if p_source not in ('WALK_IN','PHONE','EMAIL','OTA','CORPORATE','TRAVEL_AGENT') then raise exception 'Choose a booking source.'; end if;
  if p_payment_option not in ('FULL','ADVANCE','PAY_AT_HOTEL') then raise exception 'Unknown payment option.'; end if;
  select * into v_type from room_types where code = p_room_type_code and active for update;
  if not found then raise exception 'Room category not found.'; end if;
  if p_adults > v_type.max_adults * p_rooms or p_children > v_type.max_children * p_rooms then raise exception 'Guest count exceeds room capacity.'; end if;
  if category_available_quantity(v_type.id, p_check_in, p_check_out) < p_rooms then raise exception 'Not enough % rooms available for these dates.', v_type.name; end if;
  v_price := price_stay(v_type.id, p_check_in, p_check_out, p_adults, p_children, p_rooms, p_rate_override, coalesce(p_discount, 0));
  -- Walk-ins without email get a non-deliverable placeholder so the guest record stays unique per phone.
  v_email := lower(coalesce(nullif(trim(p_guest_email), ''), 'walkin+' || regexp_replace(p_guest_phone, '\D', '', 'g') || '@no-email.invalid'));
  insert into guests(full_name, email, phone) values (trim(p_guest_name), v_email, trim(p_guest_phone))
  on conflict (lower(email), phone) do update set full_name = excluded.full_name returning id into v_guest;
  insert into reservations(guest_id, room_type_id, check_in, check_out, adults, children, room_quantity, special_requests, status, payment_status,
    total_amount, amount_due_now, quoted_total, rate_schedule, payment_option, source, approved_at, confirmed_at, front_desk_notes, transactional_contact_consent,
    pricing_breakdown)
  values (v_guest, v_type.id, p_check_in, p_check_out, p_adults, p_children, p_rooms, null, 'CONFIRMED', 'PENDING',
    (v_price->>'total')::numeric, 0, (v_price->>'total')::numeric, v_price || jsonb_build_object('grand_total', (v_price->>'total')::numeric), p_payment_option, p_source, now(), now(),
    nullif(left(coalesce(p_notes, ''), 2000), ''), position('@no-email.invalid' in v_email) = 0,
    jsonb_build_object('roomName', v_type.name, 'nights', (v_price->>'night_count')::int, 'roomQuantity', p_rooms, 'nightlyRate', coalesce(p_rate_override, (v_price->'nights'->0->>'rate')::numeric),
      'roomSubtotal', (v_price->>'room_total')::numeric, 'discount', (v_price->>'discount')::numeric, 'taxAmount', (v_price->>'tax')::numeric, 'paymentOption', p_payment_option, 'currency', 'INR'))
  returning * into v_res;
  insert into reservation_status_history(reservation_id, new_status, changed_by, note)
  values (v_res.id, 'CONFIRMED', p_actor, 'Front-desk booking (' || replace(lower(p_source), '_', ' ') || ').');
  return jsonb_build_object('id', v_res.id, 'booking_reference', v_res.booking_reference, 'total_amount', v_res.total_amount);
end $$;

-- Status transitions for the PMS. Check-in no longer requires full prepayment (balance is
-- settled on the folio); check-out posts room nights and requires a settled folio.
create or replace function transition_reservation_status(p_reservation_id uuid, p_new_status reservation_status, p_actor uuid default null)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_res reservations; v_assigned integer; v_old reservation_status; v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_balance numeric; v_end date;
begin
  select * into v_res from reservations where id = p_reservation_id for update;
  if not found then raise exception 'Reservation not found.'; end if;
  v_old := v_res.status;
  if p_new_status = 'CHECKED_IN' then
    if v_old <> 'CONFIRMED' then raise exception 'Only confirmed reservations can check in.'; end if;
    if v_res.check_in > v_today then raise exception 'This reservation arrives on %; it cannot check in early. Change the dates first.', v_res.check_in; end if;
    select count(*) into v_assigned from reservation_room_assignments where reservation_id = v_res.id and released_at is null;
    if v_assigned < v_res.room_quantity then raise exception 'Assign all rooms before check-in.'; end if;
    update rooms set status = 'OCCUPIED' where id in (select room_id from reservation_room_assignments where reservation_id = v_res.id and released_at is null);
    -- one-time add-ons agreed at approval
    if coalesce((v_res.rate_schedule->>'addons')::numeric, 0) > 0 then
      insert into folio_entries(reservation_id, entry_type, category, description, amount, tax_rate, tax_amount, reference, posted_by)
      values (v_res.id, 'CHARGE', 'SERVICE', coalesce(v_res.rate_schedule->>'addon_label', 'Additional services agreed at booking'),
        (v_res.rate_schedule->>'addons')::numeric, coalesce((v_res.rate_schedule->>'addon_tax_percent')::numeric, 0), coalesce((v_res.rate_schedule->>'addon_tax')::numeric, 0), 'APPROVAL_ADDON', p_actor)
      on conflict do nothing;
    end if;
    update reservations set actual_check_in = now() where id = v_res.id;
  elsif p_new_status = 'CHECKED_OUT' then
    if v_old <> 'CHECKED_IN' then raise exception 'Only in-house guests can check out.'; end if;
    -- early departure shortens the stay (at least one night is always charged)
    v_end := greatest(v_res.check_in + 1, least(v_today, v_res.check_out));
    if v_end < v_res.check_out then
      perform change_reservation_checkout(v_res.id, v_end, p_actor);
      select * into v_res from reservations where id = v_res.id;
    end if;
    perform post_room_charges(v_res.id, v_res.check_out, p_actor);
    v_balance := folio_balance(v_res.id);
    if v_balance > 0.009 then
      raise exception 'Folio balance of Rs % is outstanding. Record the payment (or a manager settlement) before check-out.', round(v_balance, 2);
    end if;
    update rooms set status = 'DIRTY' where id in (select room_id from reservation_room_assignments where reservation_id = v_res.id and released_at is null);
    update reservation_room_assignments set released_at = now() where reservation_id = v_res.id and released_at is null;
    update reservations set actual_check_out = now() where id = v_res.id;
  elsif p_new_status = 'CANCELLED' then
    if v_old in ('CHECKED_IN','CHECKED_OUT','CANCELLED','EXPIRED','REJECTED') then raise exception 'This reservation can no longer be cancelled.'; end if;
    update rooms set status = 'AVAILABLE' where id in (select room_id from reservation_room_assignments where reservation_id = v_res.id and released_at is null) and status = 'OCCUPIED';
    update reservation_room_assignments set released_at = now() where reservation_id = v_res.id and released_at is null;
  elsif p_new_status = 'REJECTED' then
    if v_old <> 'PENDING_APPROVAL' then raise exception 'Only pending requests can be declined.'; end if;
  elsif p_new_status = 'NO_SHOW' then
    if v_old <> 'CONFIRMED' then raise exception 'Only confirmed reservations can be marked no-show.'; end if;
    if v_res.check_in > v_today then raise exception 'A reservation cannot be a no-show before its arrival date.'; end if;
    update reservation_room_assignments set released_at = now() where reservation_id = v_res.id and released_at is null;
  else
    raise exception 'Unsupported reservation status transition.';
  end if;
  update reservations set status = p_new_status, updated_at = now() where id = v_res.id;
  insert into reservation_status_history(reservation_id, old_status, new_status, changed_by, note)
  values (v_res.id, v_old, p_new_status, p_actor, 'Updated by authorised hotel staff.');
  return jsonb_build_object('id', v_res.id, 'status', p_new_status);
end $$;

-- ---------------------------------------------------------------------------
-- 7. GST invoices
-- ---------------------------------------------------------------------------
create table if not exists invoice_sequences (financial_year text primary key, last_number integer not null default 0);

alter table invoices
  add column if not exists guest_name text,
  add column if not exists billing_company text,
  add column if not exists billing_gstin text,
  add column if not exists place_of_supply text,
  add column if not exists cgst_amount numeric(12,2) not null default 0,
  add column if not exists sgst_amount numeric(12,2) not null default 0,
  add column if not exists amount_paid numeric(12,2) not null default 0,
  add column if not exists balance_due numeric(12,2) not null default 0,
  add column if not exists hotel_snapshot jsonb,
  add column if not exists created_by uuid references profiles(id);
alter table invoice_items
  add column if not exists category text,
  add column if not exists sac_code text,
  add column if not exists tax_amount numeric(12,2) not null default 0,
  add column if not exists service_date date;

create or replace function generate_reservation_invoice(p_reservation_id uuid, p_actor uuid default null)
returns uuid language plpgsql security definer set search_path = public as $$
declare v_res reservations; v_guest guests; v_s hotel_settings; v_inv uuid; v_fy text; v_no integer; v_today date := (now() at time zone 'Asia/Kolkata')::date;
  v_sub numeric; v_tax numeric; v_credit numeric; v_paid numeric;
begin
  select * into v_res from reservations where id = p_reservation_id for update;
  if not found then raise exception 'Reservation not found.'; end if;
  if v_res.status not in ('CHECKED_IN','CHECKED_OUT') then raise exception 'Invoices are issued for in-house or checked-out stays.'; end if;
  if v_res.status = 'CHECKED_IN' then perform post_room_charges(v_res.id, least(v_today + 1, v_res.check_out), p_actor); end if;
  if not exists (select 1 from folio_entries where reservation_id = v_res.id and entry_type in ('CHARGE','ADJUSTMENT') and voided_at is null and invoice_id is null) then
    select id into v_inv from invoices where reservation_id = v_res.id and status <> 'VOID' order by issued_at desc limit 1;
    if v_inv is not null then return v_inv; end if;
    raise exception 'There are no folio charges to invoice yet.';
  end if;
  select * into v_guest from guests where id = v_res.guest_id;
  select * into v_s from hotel_settings where id;
  v_fy := case when extract(month from v_today) >= 4 then extract(year from v_today)::int || '-' || lpad(((extract(year from v_today)::int + 1) % 100)::text, 2, '0')
               else (extract(year from v_today)::int - 1) || '-' || lpad((extract(year from v_today)::int % 100)::text, 2, '0') end;
  insert into invoice_sequences(financial_year, last_number) values (v_fy, 1)
  on conflict (financial_year) do update set last_number = invoice_sequences.last_number + 1 returning last_number into v_no;
  select coalesce(sum(amount) filter (where entry_type = 'CHARGE'), 0), coalesce(sum(tax_amount) filter (where entry_type = 'CHARGE'), 0),
         coalesce(sum(total) filter (where entry_type = 'ADJUSTMENT'), 0)
    into v_sub, v_tax, v_credit
  from folio_entries where reservation_id = v_res.id and voided_at is null and invoice_id is null;
  select coalesce(sum(case entry_type when 'PAYMENT' then total when 'REFUND' then -total else 0 end), 0) into v_paid
  from folio_entries where reservation_id = v_res.id and voided_at is null;
  insert into invoices(reservation_id, invoice_number, subtotal, tax_amount, total_amount, currency, status, guest_name, billing_company, billing_gstin,
    place_of_supply, cgst_amount, sgst_amount, amount_paid, balance_due, hotel_snapshot, created_by)
  values (v_res.id, v_s.invoice_prefix || '/' || v_fy || '/' || lpad(v_no::text, 4, '0'), v_sub - v_credit, v_tax, v_sub - v_credit + v_tax, 'INR',
    case when folio_balance(v_res.id) <= 0.009 then 'PAID' else 'ISSUED' end, v_guest.full_name, v_res.billing_company, v_res.billing_gstin,
    coalesce(v_s.state_name, ''), round(v_tax / 2, 2), v_tax - round(v_tax / 2, 2), least(v_paid, v_sub - v_credit + v_tax), greatest(folio_balance(v_res.id), 0),
    to_jsonb(v_s), p_actor)
  returning id into v_inv;
  insert into invoice_items(invoice_id, description, quantity, unit_price, tax_rate, line_total, category, sac_code, tax_amount, service_date)
  select v_inv, description, quantity, case when quantity > 0 then round(amount / quantity, 2) else amount end, tax_rate,
    case when entry_type = 'ADJUSTMENT' then -amount else amount end, category,
    case when category in ('FOOD','BEVERAGE','MINIBAR') then '996331' else v_s.sac_code end,
    case when entry_type = 'ADJUSTMENT' then 0 else tax_amount end, service_date
  from folio_entries where reservation_id = v_res.id and entry_type in ('CHARGE','ADJUSTMENT') and voided_at is null and invoice_id is null
  order by service_date, created_at;
  update folio_entries set invoice_id = v_inv where reservation_id = v_res.id and entry_type in ('CHARGE','ADJUSTMENT') and voided_at is null and invoice_id is null;
  return v_inv;
end $$;

-- ---------------------------------------------------------------------------
-- 8. Night audit and reports
-- ---------------------------------------------------------------------------
create table if not exists night_audits (
  business_date date primary key,
  run_at timestamptz not null default now(),
  run_by uuid references profiles(id),
  automatic boolean not null default false,
  summary jsonb not null default '{}'::jsonb
);

create or replace function daily_stats(p_date date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_inventory integer; v_sold numeric; v_rev numeric; v_tax numeric; v_other numeric; v_pay jsonb;
begin
  select coalesce(sum(total_inventory), 0) into v_inventory from room_types where active;
  select coalesce(sum(quantity), 0), coalesce(sum(amount), 0), coalesce(sum(tax_amount), 0) into v_sold, v_rev, v_tax
  from folio_entries where entry_type = 'CHARGE' and category = 'ROOM' and service_date = p_date and voided_at is null;
  select coalesce(sum(amount), 0) into v_other from folio_entries
  where entry_type = 'CHARGE' and category <> 'ROOM' and service_date = p_date and voided_at is null;
  select coalesce(jsonb_object_agg(payment_method, amt), '{}'::jsonb) into v_pay from (
    select payment_method, sum(total) amt from folio_entries
    where entry_type = 'PAYMENT' and voided_at is null and (created_at at time zone 'Asia/Kolkata')::date = p_date group by payment_method) x;
  return jsonb_build_object('date', p_date, 'inventory', v_inventory, 'rooms_sold', v_sold,
    'occupancy_percent', case when v_inventory > 0 then round(v_sold * 100.0 / v_inventory, 1) else 0 end,
    'room_revenue', v_rev, 'room_tax', v_tax, 'other_revenue', v_other,
    'adr', case when v_sold > 0 then round(v_rev / v_sold, 2) else 0 end,
    'revpar', case when v_inventory > 0 then round(v_rev / v_inventory, 2) else 0 end,
    'collections', v_pay,
    'arrivals', (select count(*) from reservations where check_in = p_date and status in ('CONFIRMED','CHECKED_IN','CHECKED_OUT')),
    'departures', (select count(*) from reservations where check_out = p_date and status in ('CHECKED_IN','CHECKED_OUT')),
    'in_house', (select coalesce(sum(room_quantity), 0) from reservations where status = 'CHECKED_IN' and check_in <= p_date and check_out > p_date),
    'no_shows', (select count(*) from reservations where status = 'NO_SHOW' and check_in = p_date));
end $$;

-- Posts tonight's room charges for every in-house guest and stores the day's summary.
-- Safe to re-run: room nights are posted once (unique index) and the summary is replaced.
create or replace function run_night_audit(p_date date default null, p_actor uuid default null, p_automatic boolean default false)
returns jsonb language plpgsql security definer set search_path = public as $$
declare v_date date := coalesce(p_date, (now() at time zone 'Asia/Kolkata')::date); v_r record; v_posted integer := 0; v_summary jsonb; v_pending jsonb;
begin
  if v_date > (now() at time zone 'Asia/Kolkata')::date then raise exception 'Night audit cannot run for a future date.'; end if;
  for v_r in select id from reservations where status = 'CHECKED_IN' and check_in <= v_date and check_out > v_date loop
    v_posted := v_posted + post_room_charges(v_r.id, v_date + 1, p_actor);
  end loop;
  select coalesce(jsonb_agg(jsonb_build_object('id', id, 'booking_reference', booking_reference)), '[]'::jsonb) into v_pending
  from reservations where status = 'CONFIRMED' and check_in <= v_date;
  v_summary := daily_stats(v_date) || jsonb_build_object('room_nights_posted', v_posted, 'pending_arrivals', v_pending,
    'outstanding_in_house', (select coalesce(sum(greatest(folio_balance(id), 0)), 0) from reservations where status = 'CHECKED_IN'));
  insert into night_audits(business_date, run_at, run_by, automatic, summary) values (v_date, now(), p_actor, p_automatic, v_summary)
  on conflict (business_date) do update set run_at = excluded.run_at, run_by = excluded.run_by, automatic = excluded.automatic, summary = excluded.summary;
  return v_summary;
end $$;

-- Daily rows and totals for a date range (max 366 days).
create or replace function pms_report(p_from date, p_to date)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare v_day date; v_rows jsonb := '[]'::jsonb; v_row jsonb; v_sold numeric := 0; v_rev numeric := 0; v_tax numeric := 0; v_other numeric := 0; v_inv numeric := 0;
  v_sources jsonb; v_pay jsonb;
begin
  if p_to < p_from or p_to - p_from > 366 then raise exception 'Choose a date range of up to one year.'; end if;
  for v_day in select generate_series(p_from, p_to, interval '1 day')::date loop
    v_row := daily_stats(v_day);
    v_rows := v_rows || v_row;
    v_sold := v_sold + (v_row->>'rooms_sold')::numeric; v_rev := v_rev + (v_row->>'room_revenue')::numeric;
    v_tax := v_tax + (v_row->>'room_tax')::numeric; v_other := v_other + (v_row->>'other_revenue')::numeric; v_inv := v_inv + (v_row->>'inventory')::numeric;
  end loop;
  select coalesce(jsonb_object_agg(source, n), '{}'::jsonb) into v_sources from (
    select source, count(*) n from reservations where (created_at at time zone 'Asia/Kolkata')::date between p_from and p_to group by source) s;
  select coalesce(jsonb_object_agg(payment_method, amt), '{}'::jsonb) into v_pay from (
    select payment_method, sum(total) amt from folio_entries where entry_type = 'PAYMENT' and voided_at is null
      and (created_at at time zone 'Asia/Kolkata')::date between p_from and p_to group by payment_method) p;
  return jsonb_build_object('from', p_from, 'to', p_to, 'days', v_rows, 'totals', jsonb_build_object(
    'rooms_sold', v_sold, 'room_revenue', v_rev, 'room_tax', v_tax, 'other_revenue', v_other,
    'occupancy_percent', case when v_inv > 0 then round(v_sold * 100.0 / v_inv, 1) else 0 end,
    'adr', case when v_sold > 0 then round(v_rev / v_sold, 2) else 0 end,
    'revpar', case when v_inv > 0 then round(v_rev / v_inv, 2) else 0 end,
    'collections', v_pay, 'sources', v_sources,
    'outstanding', (select coalesce(sum(greatest(folio_balance(id), 0)), 0) from reservations where status in ('CHECKED_IN','CHECKED_OUT'))));
end $$;

-- ---------------------------------------------------------------------------
-- 9. Security: service-role only
-- ---------------------------------------------------------------------------
alter table hotel_settings enable row level security;
alter table gst_slabs enable row level security;
alter table folio_entries enable row level security;
alter table invoice_sequences enable row level security;
alter table night_audits enable row level security;
revoke all on hotel_settings, gst_slabs, folio_entries, invoice_sequences, night_audits from anon, authenticated;
grant all on hotel_settings, gst_slabs, folio_entries, invoice_sequences, night_audits to service_role;

do $$ declare f text; begin
  foreach f in array array[
    'gst_rate_for(text,numeric)', 'nightly_rate_for(uuid,date,integer)',
    'price_stay(uuid,date,date,integer,integer,integer,numeric,numeric)',
    'category_available_quantity(uuid,date,date,uuid)', 'quote_stay(text,date,date,integer,integer,integer)',
    'folio_balance(uuid)', 'refresh_reservation_payment(uuid)', 'post_room_charges(uuid,date,uuid)',
    'approve_reservation_v2(uuid,uuid,text,numeric,numeric,numeric,numeric,text,text)', 'online_amount_due(uuid)',
    'mark_reservation_paid_v3(text,text,numeric,text,jsonb)', 'assign_reservation_room_v2(uuid,uuid,uuid)',
    'move_reservation_room(uuid,uuid,uuid,uuid)', 'change_reservation_checkout(uuid,date,uuid)',
    'create_front_desk_reservation(text,text,text,text,date,date,integer,integer,integer,text,text,numeric,numeric,text,uuid)',
    'transition_reservation_status(uuid,reservation_status,uuid)', 'generate_reservation_invoice(uuid,uuid)',
    'daily_stats(date)', 'run_night_audit(date,uuid,boolean)', 'pms_report(date,date)']
  loop
    execute format('revoke all on function %s from public, anon, authenticated', f);
    execute format('grant execute on function %s to service_role', f);
  end loop;
end $$;

-- ---------------------------------------------------------------------------
-- 10. Automatic night audit at 23:50 IST (18:20 UTC) if staff have not run it.
-- ---------------------------------------------------------------------------
create extension if not exists pg_cron;
select cron.unschedule(jobid) from cron.job where jobname = 'aurelia-night-audit';
select cron.schedule('aurelia-night-audit', '20 18 * * *',
  $job$ select run_night_audit((now() at time zone 'Asia/Kolkata')::date, null, true) $job$);
