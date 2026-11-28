import { NextRequest, NextResponse } from "next/server";
import { apiError, ROLES, staffApi } from "@/lib/pms-server";

/** Issue (or return the latest) GST invoice for the stay's uninvoiced folio charges. */
export async function POST(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await staffApi(ROLES.folio);
  if (!auth.ok) return auth.response;
  try {
    const { id } = await params;
    const { data, error } = await auth.db.rpc("generate_reservation_invoice", { p_reservation_id: id, p_actor: auth.userId });
    if (error) throw error;
    return NextResponse.json({ ok: true, invoiceId: data });
  } catch (e) { return apiError(e, "Invoice could not be generated."); }
}
