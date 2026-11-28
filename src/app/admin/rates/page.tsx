import { requireStaffRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";
import { inr } from "@/lib/pms-format";
import { GstSlabsForm, HotelSettingsForm, OccupancyPricingForm, RatePlanForm, RatePlanRowActions } from "@/components/pms/pms-actions";

export const dynamic = "force-dynamic";
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export default async function RatesPage() {
  await requireStaffRole(["SUPER_ADMIN", "GENERAL_MANAGER"]);
  const db = createAdminClient();
  const [{ data: types }, { data: plans }, { data: slabs }, { data: settings }] = await Promise.all([
    db.from("room_types").select("id,code,name,base_rate,base_occupancy,extra_adult_rate,extra_child_rate,max_adults").eq("active", true).order("name"),
    db.from("room_rates").select("id,room_type_id,rate_name,nightly_rate,valid_from,valid_to,days_of_week,priority,min_nights,active").order("priority", { ascending: false }).order("created_at", { ascending: false }),
    db.from("gst_slabs").select("category,min_amount,max_amount,rate_percent,note").eq("active", true).order("category").order("min_amount"),
    db.from("hotel_settings").select("*").maybeSingle(),
  ]);
  const typeName = new Map<string, string>((types || []).map((t: { id: string; name: string }) => [t.id, t.name] as [string, string]));
  return <>
    <div className="admin-top"><div><div className="eyebrow">PROPERTY MANAGEMENT · PRICING</div><h1>Rates &amp; taxes</h1><p className="admin-lead">Rate plans drive website quotes, approvals, walk-ins and the folio. The highest-priority plan that matches a night wins; otherwise the category&apos;s base rate (Rooms page) applies.</p></div></div>

    <section className="panel"><div className="panel-heading"><div><h2>Rate plans</h2><p className="admin-lead">Weekend rates, wedding-season or festival pricing, long-stay offers. Plans can overlap; priority decides.</p></div></div>
      <div className="admin-table-wrap"><table className="table"><thead><tr><th>Category</th><th>Plan</th><th>Rate / room / night</th><th>Dates</th><th>Days</th><th>Priority</th><th>Min nights</th><th>Status</th><th></th></tr></thead><tbody>
        {(plans || []).map((p: { id: string; room_type_id: string; rate_name: string; nightly_rate: number; valid_from: string | null; valid_to: string | null; days_of_week: number[] | null; priority: number; min_nights: number; active: boolean }) => <tr key={p.id} className={p.active ? "" : "voided"}>
          <td>{typeName.get(p.room_type_id) || "—"}</td><td><b>{p.rate_name}</b></td><td>{inr(p.nightly_rate, 0)}</td>
          <td>{p.valid_from || p.valid_to ? `${p.valid_from || "…"} → ${p.valid_to || "…"}` : "Always"}</td>
          <td>{p.days_of_week?.length ? p.days_of_week.map((d) => DOW[d]).join(", ") : "Every day"}</td><td>{p.priority}</td><td>{p.min_nights}</td>
          <td><span className="pill">{p.active ? "ON" : "OFF"}</span></td><td><RatePlanRowActions id={p.id} active={p.active} /></td></tr>)}
        {!(plans || []).length && <tr><td colSpan={9}>No rate plans yet: every night uses the base rate.</td></tr>}
      </tbody></table></div>
      <h3 className="pms-h3">Add a rate plan</h3>
      <RatePlanForm roomTypes={types || []} />
    </section>

    <section className="panel"><h2>Occupancy pricing</h2><p className="admin-lead">Extra adult and child charges are added per night. GST is decided on the room&apos;s tariff per night including these charges.</p>
      <div className="pms-stack">{(types || []).map((t: Parameters<typeof OccupancyPricingForm>[0]["roomType"]) => <OccupancyPricingForm key={t.id} roomType={t} />)}</div>
    </section>

    <section className="panel"><h2>GST slabs</h2><p className="admin-lead">Pre-filled with the rates in force from 22 Sep 2025 (rooms up to ₹7,500 per night: 5%; above: 18%). Confirm with your CA before going live and update here if rules change.</p>
      <GstSlabsForm initial={slabs || []} />
    </section>

    <section className="panel"><h2>Payments &amp; invoice details</h2><p className="admin-lead">Choose the payment options website guests can pick, and the hotel details printed on GST invoices.</p>
      {settings ? <HotelSettingsForm initial={settings} /> : <p className="note-panel">Apply migration 202611280002 to enable PMS settings.</p>}
    </section>
  </>;
}
