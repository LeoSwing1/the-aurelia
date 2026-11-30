import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { env } from "@/lib/env";
import { apiError, ROLES, staffApi } from "@/lib/pms-server";

export const runtime = "nodejs";

const schema = z.object({
  providerPaymentId: z.string().trim().regex(/^pay_[A-Za-z0-9]{6,40}$/, "Invalid Razorpay payment ID."),
  amount: z.number().positive().max(10000000),
  reason: z.string().trim().min(3).max(200),
});

type RazorpayRefund = { id?: string; status?: string; amount?: number; error?: { code?: string; description?: string } };

/**
 * Refund (fully or partly) a Razorpay payment from the guest folio. Managers and finance only.
 * 1. The database reserves the amount (cannot exceed what is left on that payment; one refund at a time).
 * 2. Razorpay Refund API is called (amount in paise; our refund id travels in notes + receipt).
 * 3. Accepted → REFUND line posted to the folio. Rejected → reservation released, nothing posted.
 * Final status (processed / failed) arrives later through the refund.* webhooks.
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await staffApi(ROLES.finance);
  if (!auth.ok) return auth.response;
  if (!env.razorpayKeyId || !env.razorpayKeySecret) return NextResponse.json({ error: "Razorpay is not configured." }, { status: 503 });
  let refundId: string | null = null;
  try {
    const b = schema.parse(await request.json());
    const { id } = await params;
    if (Math.round(b.amount * 100) !== b.amount * 100) throw new Error("Refund amount can have at most 2 decimals.");

    const { data: begun, error: beginError } = await auth.db.rpc("begin_razorpay_refund", {
      p_reservation_id: id, p_provider_payment_id: b.providerPaymentId, p_amount: b.amount, p_reason: b.reason, p_user: auth.userId,
    });
    if (beginError) throw beginError;
    refundId = String(begun.refund_id);

    const { data: reservation } = await auth.db.from("reservations").select("booking_reference").eq("id", id).single();
    const basic = Buffer.from(`${env.razorpayKeyId}:${env.razorpayKeySecret}`).toString("base64");
    let response: Response;
    try {
      response = await fetch(`https://api.razorpay.com/v1/payments/${encodeURIComponent(b.providerPaymentId)}/refund`, {
        method: "POST",
        headers: { Authorization: `Basic ${basic}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          amount: Math.round(b.amount * 100),
          speed: "normal",
          receipt: refundId,
          notes: { aurelia_refund_id: refundId, reservation: reservation?.booking_reference || id, reason: b.reason.slice(0, 250) },
        }),
        signal: AbortSignal.timeout(20000),
        cache: "no-store",
      });
    } catch (networkError) {
      // Unknown outcome: keep the refund reserved; the refund.* webhook (matched by notes id) completes it.
      console.error("AURELIA_REFUND_TIMEOUT", refundId, networkError);
      return NextResponse.json({ ok: true, pending: true, message: "Razorpay did not answer in time. The refund is held and will be updated automatically when Razorpay confirms it. Do not retry for 10 minutes." }, { status: 202 });
    }

    const result = (await response.json().catch(() => ({}))) as RazorpayRefund;
    if (!response.ok || !result.id) {
      const reason = result.error?.description || `Razorpay error ${response.status}`;
      await auth.db.rpc("fail_razorpay_refund", { p_refund_id: refundId, p_error: reason });
      return NextResponse.json({ error: `Razorpay rejected the refund: ${reason}` }, { status: 502 });
    }

    const { data: done, error: completeError } = await auth.db.rpc("complete_razorpay_refund", {
      p_refund_id: refundId, p_provider_refund_id: result.id, p_status: result.status || "pending", p_raw: result as unknown as Record<string, unknown>,
    });
    if (completeError) {
      // Money is moving at Razorpay; the webhook will post the folio line. Surface for manual check.
      console.error("AURELIA_REFUND_COMPLETE_FAILED", refundId, result.id, completeError);
      return NextResponse.json({ ok: true, pending: true, refundId: result.id, message: "Refund created at Razorpay. The folio will update when Razorpay confirms it." }, { status: 202 });
    }
    return NextResponse.json({ ok: true, refundId: result.id, status: done?.status, message: done?.status === "PROCESSED" ? "Refund processed." : "Refund initiated. Razorpay usually completes it in 5–7 working days." });
  } catch (e) {
    return apiError(e, "Refund failed.");
  }
}
