import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { apiError, ROLES, staffApi } from "@/lib/pms-server";

const schema = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.union([z.email().max(254), z.literal("")]).default(""),
  phone: z.string().trim().min(7).max(24),
  roomType: z.string().min(2).max(40),
  checkIn: z.iso.date(), checkOut: z.iso.date(),
  adults: z.number().int().min(1).max(20), children: z.number().int().min(0).max(10).default(0),
  rooms: z.number().int().min(1).max(10).default(1),
  source: z.enum(["WALK_IN", "PHONE", "EMAIL", "OTA", "CORPORATE", "TRAVEL_AGENT"]),
  paymentOption: z.enum(["FULL", "ADVANCE", "PAY_AT_HOTEL"]).default("PAY_AT_HOTEL"),
  rateOverride: z.number().positive().nullable().optional(),
  discount: z.number().min(0).default(0),
  notes: z.string().max(2000).optional(),
});

/** Front-desk booking (walk-in, phone, manual OTA entry): confirmed immediately. */
export async function POST(request: NextRequest) {
  const auth = await staffApi(ROLES.frontDesk);
  if (!auth.ok) return auth.response;
  try {
    const b = schema.parse(await request.json());
    const { data, error } = await auth.db.rpc("create_front_desk_reservation", {
      p_guest_name: b.name, p_guest_email: b.email, p_guest_phone: b.phone, p_room_type_code: b.roomType,
      p_check_in: b.checkIn, p_check_out: b.checkOut, p_adults: b.adults, p_children: b.children, p_rooms: b.rooms,
      p_source: b.source, p_payment_option: b.paymentOption, p_rate_override: b.rateOverride ?? null, p_discount: b.discount,
      p_notes: b.notes || null, p_actor: auth.userId,
    });
    if (error) throw error;
    return NextResponse.json({ ok: true, ...data });
  } catch (e) { return apiError(e, "Booking could not be created."); }
}
