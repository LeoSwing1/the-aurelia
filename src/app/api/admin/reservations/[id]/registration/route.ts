import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { apiError, ROLES, staffApi } from "@/lib/pms-server";

// Only the ID type and its last 4 characters are stored: never the full ID number.
const schema = z.object({
  idType: z.enum(["AADHAAR", "PASSPORT", "DRIVING_LICENCE", "VOTER_ID", "PAN", "OTHER"]).nullable().optional(),
  idLast4: z.string().trim().regex(/^[A-Za-z0-9]{1,4}$/, "Enter only the last 4 characters of the ID.").nullable().optional().or(z.literal("")),
  nationality: z.string().trim().max(60).optional(),
  address: z.string().trim().max(300).optional(),
  billingCompany: z.string().trim().max(160).optional(),
  billingGstin: z.string().trim().toUpperCase().regex(/^[0-9]{2}[A-Z0-9]{13}$/, "GSTIN must be 15 characters.").optional().or(z.literal("")),
});

export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const auth = await staffApi(ROLES.folio);
  if (!auth.ok) return auth.response;
  try {
    const b = schema.parse(await request.json());
    const { id } = await params;
    const { error } = await auth.db.from("reservations").update({
      id_type: b.idType || null, id_last4: b.idLast4 || null, nationality: b.nationality || null, guest_address: b.address || null,
      billing_company: b.billingCompany || null, billing_gstin: b.billingGstin || null, updated_at: new Date().toISOString(),
    }).eq("id", id);
    if (error) throw error;
    return NextResponse.json({ ok: true });
  } catch (e) { return apiError(e, "Registration details could not be saved."); }
}
