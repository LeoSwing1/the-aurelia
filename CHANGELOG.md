# Changelog

## 2026-11-30 — Front Desk first, with a "Today" panel
- **Front Desk is the first item** in the admin menu, and Super Admin, General Manager and Reception land on it after signing in. Other roles land on their own section: Finance on Overview, Events on Events, Housekeeping on Housekeeping, Restaurant on Notifications (new `/admin/home`).
- **Today panel** on the Front Desk:
  - live IST clock with the hotel's check-out, check-in and night-audit times, and a countdown to each
  - date sheet (month calendar) with dots for arrivals, departures and schedule/events; click any day to see that day
  - check-outs (room, phone, folio balance, check-out button) and check-ins (room assigned or not, payment status, check-in button)
  - payments received and refunded that day, split by method, plus balance still due at check-out
  - schedule & appointments for the day: calendar items, event enquiries on that date and payment holds expiring that day, with "Add to schedule"
- The current section is highlighted in the sidebar.
- The analytics cookie banner no longer appears on admin or staff-login pages, and analytics never load there.
- Fixed: a role without access to Overview could loop on the "forbidden" redirect; it now returns to that role's start page.
- No database migration needed.

## 2026-11-28 — Bot protection, rate limiting and Razorpay refunds
**Migration:** `202611280003_abuse_protection_and_refunds.sql` (after `202611280002`).
- **Rate limiting** on every public endpoint (bookings, enquiries, status lookup, payment links, quotes, availability), stored in Postgres so it works across Vercel instances. IPs are hashed. Returns `429` with a friendly message.
- **Cloudflare Turnstile** on the booking, contact and event forms. Invisible unless Cloudflare needs a click; script loads only on form interaction. Off until `NEXT_PUBLIC_TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` are set.
- **Razorpay refunds from the folio** (managers and finance): full or partial, guarded against over-refunds and double submission, posted to the folio, kept in sync by `refund.created/processed/failed` webhooks. Dashboard refunds are recorded automatically.
- Payment status becomes `REFUNDED` when everything paid has been returned.
- Admin → Integrations lists Turnstile, rate limiting and Razorpay refunds.

## 2026-11-28 — Direct Booking Engine + Property Management System (PMS)
**Migrations (run in this order, each on its own):** `202611280001_pms_payment_status.sql`, then `202611280002_pms_booking_engine.sql`.

**Direct booking engine (website)**
- Live quote on `/book`: availability and a night-by-night price from rate plans, plus GST by slab and the total. New public API: `GET /api/quote`.
- The guest chooses how to pay:
  - full payment online
  - an advance online (default 30%) with the balance at the hotel
  - pay at the hotel

  The hotel decides which options are switched on.
- The manager-approval flow is kept. Approval is now priced on the server; the browser no longer sends the total. Approval accepts a rate override, a pre-GST discount and add-ons with GST.
  - Pay-at-hotel approvals are confirmed immediately and the guest gets a confirmation email.
  - Advance approvals email a link for the advance amount; the balance can also be paid online later.
- Razorpay reconciliation v3 handles full, advance and balance payments. It accepts only the exact amount due and posts every payment to the folio.

**PMS (admin)**
- **Front Desk**: 14-day tape chart (rooms × dates), rooms left per category, arrivals, departures and in-house guests, rooms still to assign, and walk-in, phone, email or manual OTA bookings.
- **Reservation folio** (`/admin/reservations/[id]`):
  - charges, desk payments (cash, card, UPI, bank), manager credits and refunds, and voids with a reason
  - check-in and check-out
  - extending or shortening a stay, assigning rooms and moving rooms
  - guest registration: ID type and last 4 characters only, nationality, address, and company GSTIN
- **Check-in** no longer requires full prepayment. **Check-out** posts all room nights, handles early departure, and is blocked while the folio balance is unpaid.
- **GST invoices**: sequential per financial year (`AUR/2026-27/0001`), CGST/SGST split, SAC codes and amount in words. Print or save as PDF.
- **Rates & Taxes**:
  - rate plans by date range, weekday, priority and minimum nights
  - extra adult and child pricing
  - editable GST slabs, seeded with the slabs in force from 22 Sep 2025
  - payment options, advance % and hotel invoice details
- **Night audit**: posts each night's room charges and stores daily KPIs. It runs automatically at 23:50 IST via pg_cron and can be run manually. Re-running is safe.
- **Reports**: occupancy, ADR, RevPAR, room and other revenue, GST, collections by method, booking sources, in-house guests and unpaid balances, plus a CSV export.

**Fixes**
- Staff now see the real reason when an action fails. Supabase errors are plain objects, so they previously showed "Status update failed". Only our own `RAISE` messages are surfaced; database internals stay hidden.
- Rooms can be pre-assigned for future stays even when the room is occupied today. Overlap is still guarded by the exclusion constraint.

## 2026-11-28 — Simpler booking consent, Terms page, email tagging
- The booking form's four consent checkboxes are replaced by one required checkbox: "I agree to the Terms & Conditions and Privacy Policy". The link opens the new `/terms` page in a new tab, so the form is not lost.
- Promotional (email, WhatsApp, SMS) consent is no longer collected on the booking form and is saved as `false`. Marketing messages need their own separate opt-in.
- New `/terms` page covering reservation requests, the 24-hour payment hold, cancellations, the stay, communications and the privacy policy. It is linked in the footer and listed in the sitemap.
- Brevo emails are tagged `aurelia-guest` or `aurelia-hotel`, so guest and hotel copies can be filtered in Brevo → Transactional → Logs.

## 2026-11-21 — Stabilisation, performance and marketing pass
**Fixes**
- The deployed commit still had the every-minute cron in `vercel.json`, so Vercel Hobby deploys failed and the cron routes returned 404. `vercel.json` now has daily crons only; reminders run through Supabase pg_cron (migrations 202611180002 and 202611180003).
- Removed the stale root `middleware.ts`. `src/middleware.ts` is the only middleware.
- **Mobile layout:** the homepage intro headline and the room, venue, facility and experience grids pushed phone pages to 419–502px wide. Phones zoomed the page out and the layout jumped (CLS 0.14). Every public page now fits the screen exactly. Desktop and tablet are unchanged.
- Payment links, canonical URLs, the sitemap and robots.txt no longer use `http://localhost:3000` when `NEXT_PUBLIC_SITE_URL` is unset or local on Vercel; they fall back to the Vercel production domain.
- The `G-XXXXXXXXXX` placeholder GA ID no longer loads Google Analytics.
- Admin Settings and Integrations now flag a free-mailbox `EMAIL_FROM` (Gmail etc.), a placeholder GA ID and a missing Google review link.
- Guest email addresses are masked in server logs.
- Security: overrode the nested PostCSS version (`npm audit`: 0 vulnerabilities). Added an HSTS header.

**Performance (no visual change)**
- Guestbook animations use framer-motion `LazyMotion` with `domAnimation`: homepage JS is 46.3 kB → 35.6 kB.
- Inlined the stylesheet (`experimental.inlineCss`), which removes the render-blocking CSS request. Added `optimizePackageImports` for framer-motion and date-fns.
- Below-the-fold homepage sections use `content-visibility:auto`.
- The consent banner is server-rendered, so it no longer paints late as the page's LCP element. Returning visitors are hidden before paint.
- The brand splash plays once per browser session instead of on every page load or refresh.
- Local mobile Lighthouse on the homepage: performance 87 → 91–95, CLS 0, SEO 92 → 100 on all public pages.

**SEO, accessibility, marketing**
- Guestbook profile cards render as text, not as crawlable-anchor failures (`<a>` without `href`), until their URLs are set. Links use `rel="noopener noreferrer"`.
- Consent banner is no longer an `<aside role="dialog">`. The logo link's accessible name now matches its visible text.
- New consent-gated **Meta Pixel** (`NEXT_PUBLIC_META_PIXEL_ID`):
  - PageView
  - Lead on stay and event enquiries
  - InitiateCheckout and AddPaymentInfo on payment
- GBP Level 1 post-stay Google review requests are included (migration 202611180003).

## 2026-11-16 — Integrated development pass
- Combined the latest public-site design with the hotel platform modules and Supabase migration.
- Added staff authentication gate, role-based admin navigation and server-side page/API role checks.
- Added booking request, availability, manager approval, 24-hour payment hold, Razorpay order and signed webhook flow.
- Added event enquiry and versioned quotation workflow.
- Added email and WhatsApp server adapters with environment-based activation.
- Added in-app notifications for new reservations, event/contact enquiries and reservation status changes.
- Added room assignment RPC/API with room-category validation and overlapping-stay protection.
- Added room rate and tax configuration tables without inventing prices or tax rates.
- Added Storage buckets and policies for public marketing images and private guest documents.
- Added guest-facing thank-you dialogs and request receipt emails when Resend is configured.
- Improved image delivery with Next Image, SEO metadata and production documentation.
- Removed local environment secrets and browser audit artefacts from the deliverable archive.

## Continued development — physical room inventory and operations

- Added Super Admin / General Manager API endpoints to create and update physical room records.
- Added Admin → Rooms physical inventory editor for room number, floor, category, operational status and active state.
- Added a guard against reducing category inventory below the number of active physical room records.
- Added a guard against changing the category or disabling/marking a physically assigned room as maintenance while it has an unreleased assignment.
- Added `vercel.json` hourly schedule for the 24-hour reservation-hold expiry endpoint.
- Added `ADMIN-BOOTSTRAP.md` with safe first-admin provisioning and staff setup instructions.

Validation note: dependency installation could not complete in the build environment; run `npm ci`, `npm run lint`, `npm run typecheck`, and `npm run build` locally before deployment. No live payment, email, WhatsApp, Supabase or Lighthouse test is claimed by this source update.


## 16 Nov 2026 — guestbook, SEO and payment reconciliation
- Restored the homepage Guestbook with animated page-turn navigation and configurable Google Business, Google Reviews and Instagram links. No fictional guest reviews are displayed.
- Added public profile environment variables and setup instructions for Google Business Profile, Search Console and Analytics.
- Added exact-order Razorpay reconciliation with amount/currency validation, duplicate webhook protection and manual-review states for late or mismatched captures.

## Live admin notifications and guestbook polish
- Added an admin-wide live notification control backed by the Supabase `notifications` table, refreshing every 15 seconds with unread counts and mark-as-read actions.
- Added a Chrome/Edge notification permission control. Desktop alerts are delivered while an authenticated admin portal tab is open; background push while the browser is closed still requires a configured Web Push/VAPID subscription service.
- Reworked the Guestbook into a layered editorial book with animated page turns, page navigation, official Google Business/reviews and Instagram cards, and a wedding enquiry panel. It does not fabricate customer testimonials or ratings.
- Booking, event and contact operational records continue to be written to Supabase through server-side APIs; local storage is used only for the analytics-consent preference, not reservations or guest records.
