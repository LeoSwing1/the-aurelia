import { NextRequest, NextResponse } from "next/server";
import { errorMessage } from "@/lib/pms-server";
import { createAdminClient } from "@/lib/supabase/admin";
import { env } from "@/lib/env";
import { RATE, rateLimit } from "@/lib/abuse";
import { z } from "zod";

const schema = z.object({ bookingReference: z.string().min(6).max(40), email: z.email().max(254) });
export async function POST(request: NextRequest) {
  try {
    if (!env.razorpayKeyId || !env.razorpayKeySecret) return NextResponse.json({ error: "Payment gateway is not configured." }, { status: 503 });
    const limited = await rateLimit(request, RATE.paymentOrder);
    if (limited) return limited;
    const { bookingReference, email } = schema.parse(await request.json());
    const db = createAdminClient();
    const { data: reservation, error } = await db.from("reservations")
      .select("id,booking_reference,total_amount,amount_paid,payment_status,payment_option,status,currency,payment_expires_at,guests!inner(email)")
      .eq("booking_reference", bookingReference.trim().toUpperCase()).ilike("guests.email", email.trim()).single();
    if (error || !reservation) return NextResponse.json({ error: "Reservation reference or email was not recognised." }, { status: 404 });
    // The database decides what is payable now: the full amount or advance during the 24-hour hold,
    // or the remaining balance of a confirmed stay.
    const { data: dueValue, error: dueError } = await db.rpc("online_amount_due", { p_reservation_id: reservation.id });
    if (dueError) throw dueError;
    const due = Number(dueValue || 0);
    if (!(due > 0)) {
      const message = reservation.status === "PENDING_APPROVAL" ? "This request is still awaiting approval by the hotel. You will receive a payment link by email once it is approved."
        : reservation.status === "EXPIRED" ? "The 24-hour payment window for this reservation has expired. Please contact the hotel."
        : reservation.payment_status === "PAID" ? "This reservation is already fully paid. Thank you!"
        : "This reservation is not currently eligible for online payment.";
      return NextResponse.json({ error: message }, { status: 409 });
    }
    const amount = Math.round(due * 100);
    if (!Number.isFinite(amount) || amount < 100) return NextResponse.json({ error: "The amount due is too small for online payment. Please pay at the hotel." }, { status: 400 });
    const auth = Buffer.from(`${env.razorpayKeyId}:${env.razorpayKeySecret}`).toString("base64");
    const response = await fetch("https://api.razorpay.com/v1/orders", { method: "POST", headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/json" }, body: JSON.stringify({ amount, currency: reservation.currency || "INR", receipt: reservation.booking_reference, notes: { reservation_id: reservation.id } }) });
    const order = await response.json();
    if (!response.ok) return NextResponse.json({ error: "Payment order could not be created." }, { status: 502 });
    const { error: insertError } = await db.from("payment_transactions").insert({ reservation_id: reservation.id, provider: "razorpay", provider_order_id: order.id, amount: amount / 100, currency: order.currency, status: "CREATED" });
    if (insertError) throw insertError;
    return NextResponse.json({ orderId: order.id, amount: order.amount, currency: order.currency, keyId: env.razorpayKeyId, reservationReference: reservation.booking_reference, reservationId: reservation.id, isBalance: reservation.status !== "AWAITING_PAYMENT", paymentOption: reservation.payment_option, totalAmount: Number(reservation.total_amount), amountPaid: Number(reservation.amount_paid || 0) });
  } catch (error) { return NextResponse.json({ error: errorMessage(error, "Payment setup failed.") }, { status: 400 }); }
}
