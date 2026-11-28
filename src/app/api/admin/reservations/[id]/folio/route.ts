import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { apiError, istToday, ROLES, staffApi } from "@/lib/pms-server";

const CATEGORIES = ["FOOD", "BEVERAGE", "LAUNDRY", "SPA", "TRANSPORT", "MINIBAR", "EVENT", "SERVICE", "MISC"] as const;
const post = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("CHARGE"), category: z.enum(CATEGORIES), description: z.string().trim().min(2).max(160), quantity: z.number().positive().max(1000).default(1), unitAmount: z.number().positive().max(10000000), taxRate: z.number().min(0).max(28).default(0), serviceDate: z.iso.date().optional() }),
  z.object({ kind: z.literal("PAYMENT"), method: z.enum(["CASH", "CARD", "UPI", "BANK_TRANSFER", "OTHER"]), amount: z.number().positive().max(10000000), reference: z.string().max(120).optional() }),
  z.object({ kind: z.literal("ADJUSTMENT"), description: z.string().trim().min(2).max(160), amount: z.number().positive().max(10000000) }),
  z.object({ kind: z.literal("REFUND"), method: z.enum(["CASH", "CARD", "UPI", "BANK_TRANSFER", "RAZORPAY", "OTHER"]), amount: z.number().positive().max(10000000), reference: z.string().max(120).optional() }),
]);
const voidSchema = z.object({ entryId: z.uuid(), reason: z.string().trim().min(3).max(200) });

/** Post a charge, desk payment, credit adjustment or refund to the guest folio. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await staffApi(ROLES.folio);
  if (!auth.ok) return auth.response;
  try {
    const b = post.parse(await request.json());
    const { id } = await params;
    // Credits, refunds and write-offs are manager/finance decisions.
    if ((b.kind === "ADJUSTMENT" || b.kind === "REFUND") && !["SUPER_ADMIN", "GENERAL_MANAGER", "FINANCE"].includes(auth.role)) {
      return NextResponse.json({ error: "Only managers or finance can post credits and refunds." }, { status: 403 });
    }
    const { data: res } = await auth.db.from("reservations").select("status").eq("id", id).single();
    if (!res || !["CONFIRMED", "CHECKED_IN", "CHECKED_OUT", "AWAITING_PAYMENT"].includes(res.status)) throw new Error("This reservation's folio is closed for postings.");
    const row =
      b.kind === "CHARGE" ? (() => { const amount = Math.round(b.quantity * b.unitAmount * 100) / 100; return { entry_type: "CHARGE", category: b.category, description: b.description, quantity: b.quantity, amount, tax_rate: b.taxRate, tax_amount: Math.round(amount * b.taxRate) / 100, service_date: b.serviceDate || istToday() }; })()
      : b.kind === "PAYMENT" ? { entry_type: "PAYMENT", category: "SETTLEMENT", description: `Payment received (${b.method.replace("_", " ").toLowerCase()})`, amount: b.amount, payment_method: b.method, reference: b.reference || null }
      : b.kind === "ADJUSTMENT" ? { entry_type: "ADJUSTMENT", category: "DISCOUNT", description: b.description, amount: b.amount }
      : { entry_type: "REFUND", category: "SETTLEMENT", description: `Refund (${b.method.replace("_", " ").toLowerCase()})`, amount: b.amount, payment_method: b.method, reference: b.reference || null };
    const { data, error } = await auth.db.from("folio_entries").insert({ ...row, reservation_id: id, posted_by: auth.userId }).select("id").single();
    if (error) throw error;
    return NextResponse.json({ ok: true, id: data.id });
  } catch (e) { return apiError(e, "Folio posting failed."); }
}

/** Void a folio entry (kept for audit, excluded from the balance). Invoiced entries cannot be voided. */
export async function PATCH(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await staffApi(ROLES.finance);
  if (!auth.ok) return auth.response;
  try {
    const b = voidSchema.parse(await request.json());
    const { id } = await params;
    const { data: entry } = await auth.db.from("folio_entries").select("id,invoice_id,voided_at,payment_method").eq("id", b.entryId).eq("reservation_id", id).single();
    if (!entry) throw new Error("Folio entry not found.");
    if (entry.voided_at) throw new Error("This entry is already void.");
    if (entry.invoice_id) throw new Error("This entry is on an issued invoice. Issue a credit adjustment instead.");
    if (entry.payment_method === "RAZORPAY") throw new Error("Gateway payments cannot be voided. Record a refund instead.");
    const { error } = await auth.db.from("folio_entries").update({ voided_at: new Date().toISOString(), voided_by: auth.userId, void_reason: b.reason }).eq("id", b.entryId);
    if (error) throw error;
    return NextResponse.json({ ok: true });
  } catch (e) { return apiError(e, "Void failed."); }
}
