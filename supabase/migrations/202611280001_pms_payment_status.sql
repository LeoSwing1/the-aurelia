-- The Aurelia PMS, part 1 of 2.
-- Adds the PARTIALLY_PAID payment status (advance paid, balance at the hotel).
-- Run this file on its own, BEFORE 202611280002_pms_booking_engine.sql:
-- Postgres cannot use a new enum value in the same transaction that adds it.
alter type payment_status add value if not exists 'PARTIALLY_PAID';
