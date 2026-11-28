import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { apiError, ROLES, staffApi } from "@/lib/pms-server";

const plan = z.object({
  roomTypeId: z.uuid(),
  name: z.string().trim().min(2).max(80),
  nightlyRate: z.number().positive().max(1000000),
  validFrom: z.iso.date().nullable().optional(),
  validTo: z.iso.date().nullable().optional(),
  daysOfWeek: z.array(z.number().int().min(0).max(6)).max(7).nullable().optional(),
  priority: z.number().int().min(0).max(100).default(10),
  minNights: z.number().int().min(1).max(30).default(1),
  notes: z.string().max(200).optional(),
}).refine((p) => !p.validFrom || !p.validTo || p.validTo >= p.validFrom, { message: "End date must be on or after the start date." });

/** Create a rate plan (seasonal, weekend, long-stay...). */
export async function POST(request: NextRequest) {
  const auth = await staffApi(ROLES.managers);
  if (!auth.ok) return auth.response;
  try {
    const p = plan.parse(await request.json());
    const { data, error } = await auth.db.from("room_rates").insert({
      room_type_id: p.roomTypeId, rate_name: p.name, nightly_rate: p.nightlyRate, valid_from: p.validFrom || null, valid_to: p.validTo || null,
      days_of_week: p.daysOfWeek?.length ? p.daysOfWeek : null, priority: p.priority, min_nights: p.minNights, notes: p.notes || null, active: true,
    }).select("id").single();
    if (error) throw error;
    return NextResponse.json({ ok: true, id: data.id });
  } catch (e) { return apiError(e, "Rate plan could not be saved."); }
}

/** Switch a plan on/off. */
export async function PATCH(request: NextRequest) {
  const auth = await staffApi(ROLES.managers);
  if (!auth.ok) return auth.response;
  try {
    const b = z.object({ id: z.uuid(), active: z.boolean() }).parse(await request.json());
    const { error } = await auth.db.from("room_rates").update({ active: b.active, updated_at: new Date().toISOString() }).eq("id", b.id);
    if (error) throw error;
    return NextResponse.json({ ok: true });
  } catch (e) { return apiError(e, "Rate plan could not be updated."); }
}

export async function DELETE(request: NextRequest) {
  const auth = await staffApi(ROLES.managers);
  if (!auth.ok) return auth.response;
  try {
    const id = z.uuid().parse(request.nextUrl.searchParams.get("id"));
    const { error } = await auth.db.from("room_rates").delete().eq("id", id);
    if (error) throw error;
    return NextResponse.json({ ok: true });
  } catch (e) { return apiError(e, "Rate plan could not be deleted."); }
}
