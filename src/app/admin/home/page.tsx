import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/** Where each role lands after signing in. Front-desk roles start on the Front Desk. */
const START: Record<string, string> = {
  SUPER_ADMIN: "/admin/front-desk",
  GENERAL_MANAGER: "/admin/front-desk",
  RECEPTION: "/admin/front-desk",
  FINANCE: "/admin",
  EVENT_MANAGER: "/admin/events",
  HOUSEKEEPING: "/admin/housekeeping",
  RESTAURANT_STAFF: "/admin/notifications",
};

export default async function AdminHome({ searchParams }: { searchParams: Promise<{ error?: string }> }) {
  const supabase = await createClient();
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) redirect("/staff-login");
  const { data: profile } = await supabase.from("profiles").select("role,active").eq("id", user.id).single();
  if (!profile?.active) redirect("/staff-login?error=access");
  const sp = await searchParams;
  const target = START[profile.role] || "/admin/notifications";
  redirect(sp.error === "forbidden" ? `${target}?notice=forbidden` : target);
}
