import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { apiError, ROLES, staffApi } from "@/lib/pms-server";

const schema = z.object({ fromRoomId: z.uuid(), toRoomId: z.uuid() });

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await staffApi(ROLES.frontDesk);
  if (!auth.ok) return auth.response;
  try {
    const b = schema.parse(await request.json());
    const { id } = await params;
    const { error } = await auth.db.rpc("move_reservation_room", { p_reservation_id: id, p_from_room: b.fromRoomId, p_to_room: b.toRoomId, p_actor: auth.userId });
    if (error) throw error;
    return NextResponse.json({ ok: true });
  } catch (e) { return apiError(e, "Room move failed."); }
}
