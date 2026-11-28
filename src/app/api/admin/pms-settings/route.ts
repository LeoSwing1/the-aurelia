import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { apiError, ROLES, staffApi } from "@/lib/pms-server";

const settings = z.object({
  legal_name: z.string().trim().max(160).nullable().optional(),
  gstin: z.string().trim().toUpperCase().regex(/^[0-9]{2}[A-Z0-9]{13}$/, "GSTIN must be 15 characters.").or(z.literal("")).nullable().optional(),
  address: z.string().trim().max(400).nullable().optional(),
  state_name: z.string().trim().max(60).nullable().optional(),
  state_code: z.string().trim().max(4).nullable().optional(),
  phone: z.string().trim().max(30).nullable().optional(),
  email: z.union([z.email(), z.literal("")]).nullable().optional(),
  invoice_prefix: z.string().trim().regex(/^[A-Z0-9-]{1,10}$/, "Use up to 10 capital letters, digits or hyphens.").optional(),
  sac_code: z.string().trim().regex(/^\d{4,8}$/).optional(),
  allow_full_payment: z.boolean().optional(),
  allow_advance_payment: z.boolean().optional(),
  allow_pay_at_hotel: z.boolean().optional(),
  advance_percent: z.number().min(1).max(99).optional(),
  check_in_time: z.string().regex(/^\d{2}:\d{2}$/).optional(),
  check_out_time: z.string().regex(/^\d{2}:\d{2}$/).optional(),
});
const slabs = z.array(z.object({
  category: z.enum(["ROOM", "FOOD", "SERVICE"]), min_amount: z.number().min(0), max_amount: z.number().positive().nullable(),
  rate_percent: z.number().min(0).max(28), note: z.string().max(300).nullable().optional(),
})).max(20);
const roomPricing = z.object({ id: z.uuid(), base_occupancy: z.number().int().min(1).max(10), extra_adult_rate: z.number().min(0).max(100000), extra_child_rate: z.number().min(0).max(100000) });

/** Hotel billing/payment settings, GST slabs and per-category occupancy pricing. */
export async function PUT(request: NextRequest) {
  const auth = await staffApi(ROLES.managers);
  if (!auth.ok) return auth.response;
  try {
    const body = await request.json();
    if (body.settings) {
      const s = settings.parse(body.settings);
      if (s.allow_full_payment === false && s.allow_advance_payment === false && s.allow_pay_at_hotel === false) throw new Error("Keep at least one payment option switched on.");
      const { error } = await auth.db.from("hotel_settings").update({ ...s, gstin: s.gstin || null, email: s.email || null, updated_at: new Date().toISOString(), updated_by: auth.userId }).eq("id", true);
      if (error) throw error;
    }
    if (body.slabs) {
      const list = slabs.parse(body.slabs);
      for (const sl of list) if (sl.max_amount != null && sl.max_amount <= sl.min_amount) throw new Error("Each slab's upper limit must be above its lower limit.");
      const { error: delError } = await auth.db.from("gst_slabs").delete().neq("id", "00000000-0000-0000-0000-000000000000");
      if (delError) throw delError;
      if (list.length) { const { error } = await auth.db.from("gst_slabs").insert(list.map((x) => ({ ...x, active: true }))); if (error) throw error; }
    }
    if (body.roomPricing) {
      const rp = roomPricing.parse(body.roomPricing);
      const { error } = await auth.db.from("room_types").update({ base_occupancy: rp.base_occupancy, extra_adult_rate: rp.extra_adult_rate, extra_child_rate: rp.extra_child_rate }).eq("id", rp.id);
      if (error) throw error;
    }
    return NextResponse.json({ ok: true });
  } catch (e) { return apiError(e, "Settings could not be saved."); }
}
