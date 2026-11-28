import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { apiError, istToday, staffApi } from "@/lib/pms-server";

const schema = z.object({ date: z.iso.date().optional() });

export async function POST(request: NextRequest) {
  const auth = await staffApi(["SUPER_ADMIN", "GENERAL_MANAGER", "RECEPTION", "FINANCE"]);
  if (!auth.ok) return auth.response;
  try {
    const b = schema.parse(await request.json().catch(() => ({})));
    const { data, error } = await auth.db.rpc("run_night_audit", { p_date: b.date || istToday(), p_actor: auth.userId, p_automatic: false });
    if (error) throw error;
    return NextResponse.json({ ok: true, summary: data });
  } catch (e) { return apiError(e, "Night audit failed."); }
}
