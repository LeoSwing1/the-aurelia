import { NextResponse } from "next/server";
import { createClient } from "@/lib/supabase/server";
import { createAdminClient } from "@/lib/supabase/admin";

/** Role groups for PMS features. */
export const ROLES = {
  frontDesk: ["SUPER_ADMIN", "GENERAL_MANAGER", "RECEPTION"],
  folio: ["SUPER_ADMIN", "GENERAL_MANAGER", "RECEPTION", "FINANCE"],
  finance: ["SUPER_ADMIN", "GENERAL_MANAGER", "FINANCE"],
  managers: ["SUPER_ADMIN", "GENERAL_MANAGER"],
  reports: ["SUPER_ADMIN", "GENERAL_MANAGER", "FINANCE"],
} as const;

/** Supabase/PostgREST errors are plain objects, not Error instances: surface their message to staff. */
export function errorMessage(e: unknown, fallback: string): string {
  if (e && typeof e === "object" && "issues" in e) return "Please check the values entered.";
  if (e instanceof Error && e.message) return e.message;
  // Only messages we raise ourselves (plpgsql RAISE = P0001) are shown; constraint/driver errors stay generic.
  if (e && typeof e === "object" && "message" in e && typeof (e as { message: unknown }).message === "string") {
    const { message: m, code } = e as { message: string; code?: string };
    if (m && (code === "P0001" || code === undefined)) return m;
  }
  if (e && typeof e === "object" && "issues" in e) return "Please check the values entered.";
  return fallback;
}

export function apiError(e: unknown, fallback: string, status = 400) {
  return NextResponse.json({ error: errorMessage(e, fallback) }, { status });
}

type StaffOk = { ok: true; userId: string; role: string; db: ReturnType<typeof createAdminClient> };
type StaffFail = { ok: false; response: NextResponse };

/** Authenticate a staff API call and check the role. */
export async function staffApi(roles: readonly string[]): Promise<StaffOk | StaffFail> {
  const session = await createClient();
  const { data: { user } } = await session.auth.getUser();
  if (!user) return { ok: false, response: NextResponse.json({ error: "Authentication required." }, { status: 401 }) };
  const { data: profile } = await session.from("profiles").select("role,active").eq("id", user.id).single();
  if (!profile?.active || !roles.includes(profile.role)) return { ok: false, response: NextResponse.json({ error: "Not authorised." }, { status: 403 }) };
  return { ok: true, userId: user.id, role: profile.role, db: createAdminClient() };
}

/** Today's business date in IST (YYYY-MM-DD). */
export function istToday(): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

export function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}
