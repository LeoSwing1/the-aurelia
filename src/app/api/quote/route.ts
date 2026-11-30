import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { createAdminClient } from "@/lib/supabase/admin";
import { hasSupabase } from "@/lib/env";
import { errorMessage } from "@/lib/pms-server";
import { RATE, rateLimit } from "@/lib/abuse";

export const runtime = "nodejs";

const schema = z.object({
  roomType: z.string().trim().min(2).max(40),
  checkIn: z.iso.date(),
  checkOut: z.iso.date(),
  adults: z.coerce.number().int().min(1).max(12),
  children: z.coerce.number().int().min(0).max(8).default(0),
  rooms: z.coerce.number().int().min(1).max(5).default(1),
});

/** Booking engine: live availability, nightly prices, GST and payment options for a stay. */
export async function GET(request: NextRequest) {
  if (!hasSupabase) return NextResponse.json({ error: "Booking engine is not configured." }, { status: 503 });
  const limited = await rateLimit(request, RATE.quote);
  if (limited) return limited;
  const parsed = schema.safeParse(Object.fromEntries(request.nextUrl.searchParams));
  if (!parsed.success) return NextResponse.json({ error: "Choose valid dates, guests and rooms." }, { status: 400 });
  const q = parsed.data;
  const db = createAdminClient();
  const { data, error } = await db.rpc("quote_stay", {
    p_room_type_code: q.roomType, p_check_in: q.checkIn, p_check_out: q.checkOut,
    p_adults: q.adults, p_children: q.children, p_rooms: q.rooms,
  });
  if (error) return NextResponse.json({ error: errorMessage(error, "Price could not be calculated.") }, { status: 400 });
  return NextResponse.json(data, { headers: { "Cache-Control": "no-store" } });
}
