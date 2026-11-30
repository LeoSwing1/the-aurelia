# Supabase migration

Apply `202611160001_initial_hotel_platform.sql` once in the target Supabase project's SQL Editor. It creates the initial hotel schema, booking RPC functions, RLS, notifications, room-rate/tax configuration tables and Storage buckets/policies.

The migration seeds only the two room categories (40 Deluxe, 2 Executive) and the client-provided venue capacity brief. It intentionally does not invent room numbers, rates, taxes, hotel contact details or a verified address.

After applying it:
1. Invite the first staff user in Supabase Auth.
2. Insert that user's UUID into `profiles` with `role='SUPER_ADMIN'` and `active=true`.
3. Invite additional staff and assign approved roles.
4. Enter actual room numbers in `rooms` and associate them with `room_types`.
5. Configure rates and taxes only after management/finance approval.
6. Test booking approval and payment webhooks in Razorpay test mode before enabling live mode.

Do not create anonymous insert policies for reservations, payments, event enquiries or guest documents. Public writes are handled by validated Next.js server endpoints using the server-only service role key.

Apply `202611160004_guest_consent_and_analytics.sql` after migrations 001–003. It adds reservation-level essential-contact and channel-specific marketing consent fields. Do not skip this migration before using the updated booking form.


## 2026-11-18 — Hotel operations scheduler

Apply `202611180001_hotel_operations_scheduler.sql` after the existing payment reconciliation migration. It creates the hotel calendar, scheduled activity records, and deduplicated email reminder queue. Configure `CRON_SECRET` in Vercel and apply `202611180002_scheduler_pg_cron_trigger.sql` (Supabase pg_cron calls `/api/cron/scheduled-reminders` every minute, because Vercel Hobby only allows daily crons). All schedule timestamps are stored as UTC `timestamptz` and entered/displayed in `Asia/Kolkata`.


## 2026-11-18 — Post-stay Google review requests

Apply `202611180003_google_review_requests.sql` after `202611180002`. It creates `guest_review_requests`, a trigger that queues one request when a consenting guest is checked out (sent 3 hours later), and a 15-minute pg_cron job that calls `/api/cron/review-requests` using the same Vault secrets. Set `NEXT_PUBLIC_GOOGLE_REVIEWS_URL`; without it nothing is sent.


## 2026-11-28: Direct Booking Engine + PMS
1. Run `202611280001_pms_payment_status.sql` **on its own** (it adds the `PARTIALLY_PAID` enum value, which Postgres cannot use in the same transaction).
2. Run `202611280002_pms_booking_engine.sql`. It adds:
   - hotel settings and GST slabs
   - rate plans
   - payment options and folio
   - GST invoices
   - front-desk RPCs
   - night audit and reports
   - a pg_cron job, `aurelia-night-audit`, at 18:20 UTC (23:50 IST)
3. Check: `select jobname, schedule from cron.job;` should list `aurelia-night-audit`.
4. Open **Admin → Rates & Taxes**, fill in the legal name, GSTIN, address and state, and confirm the GST slabs with your CA.


## 2026-11-28: Bot protection + Razorpay refunds
Run `202611280003_abuse_protection_and_refunds.sql` after `202611280002`. Check `select jobname from cron.job;` lists `aurelia-rate-limit-cleanup`. Then add `refund.created`, `refund.processed` and `refund.failed` to the Razorpay webhook events.
