import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { apiError, ROLES, staffApi } from "@/lib/pms-server";

const schema = z.object({ checkOut: z.iso.date() });

/** Extend or shorten a stay by changing the departure date. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await staffApi(ROLES.frontDesk);
  if (!auth.ok) return auth.response;
  try {
    const b = schema.parse(await request.json());
    const { id } = await params;
    const { data, error } = await auth.db.rpc("change_reservation_checkout", { p_reservation_id: id, p_new_check_out: b.checkOut, p_actor: auth.userId });
    if (error) throw error;
    return NextResponse.json({ ok: true, ...data });
  } catch (e) { return apiError(e, "Dates could not be changed."); }
}
