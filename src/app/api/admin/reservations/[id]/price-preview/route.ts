import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { apiError, ROLES, staffApi } from "@/lib/pms-server";

const schema = z.object({ rateOverride: z.number().positive().nullable().optional(), discount: z.number().min(0).default(0) });

/** Server-side price for the approval screen (same function the approval uses). */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await staffApi(ROLES.folio);
  if (!auth.ok) return auth.response;
  try {
    const input = schema.parse(await request.json());
    const { id } = await params;
    const { data: r, error } = await auth.db.from("reservations").select("room_type_id,check_in,check_out,adults,children,room_quantity").eq("id", id).single();
    if (error || !r) throw error || new Error("Reservation not found.");
    const { data: price, error: priceError } = await auth.db.rpc("price_stay", {
      p_room_type_id: r.room_type_id, p_check_in: r.check_in, p_check_out: r.check_out, p_adults: r.adults,
      p_children: r.children, p_rooms: r.room_quantity, p_rate_override: input.rateOverride ?? null, p_discount: input.discount,
    });
    if (priceError) throw priceError;
    const { data: settings } = await auth.db.from("hotel_settings").select("advance_percent,allow_full_payment,allow_advance_payment,allow_pay_at_hotel").single();
    return NextResponse.json({ price, settings });
  } catch (e) { return apiError(e, "Price could not be calculated."); }
}
