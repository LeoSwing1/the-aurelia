import Link from "next/link";
import { requireStaffRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";
import { istToday } from "@/lib/pms-server";
import { fmtDate, inr } from "@/lib/pms-format";
import { formatHotelDateTime } from "@/lib/time";
import { NightAuditRunner } from "@/components/pms/pms-actions";

export const dynamic = "force-dynamic";
type Summary = { rooms_sold: number; inventory: number; occupancy_percent: number; room_revenue: number; room_tax: number; other_revenue: number; adr: number; revpar: number; arrivals: number; departures: number; in_house: number; no_shows: number; room_nights_posted: number; outstanding_in_house: number; collections: Record<string, number>; pending_arrivals: { id: string; booking_reference: string }[] };

export default async function NightAudit() {
  await requireStaffRole(["SUPER_ADMIN", "GENERAL_MANAGER", "RECEPTION", "FINANCE"]);
  const today = istToday();
  const db = createAdminClient();
  const { data: audits, error } = await db.from("night_audits").select("business_date,run_at,automatic,summary").order("business_date", { ascending: false }).limit(31);
  const latest = audits?.[0] as { business_date: string; run_at: string; automatic: boolean; summary: Summary } | undefined;
  const ranToday = latest?.business_date === today;
  return <>
    <div className="admin-top"><div><div className="eyebrow">PROPERTY MANAGEMENT · CLOSE OF DAY</div><h1>Night audit</h1><p className="admin-lead">Posts tonight&apos;s room charges to every in-house folio and freezes the day&apos;s figures. It runs automatically at 11:50 pm IST; run it earlier if you close the day sooner. Re-running is safe.</p></div><span className="pill">{ranToday ? "TODAY: DONE" : "TODAY: PENDING"}</span></div>
    <section className="panel"><h2>Run audit</h2><NightAuditRunner today={today} />
      {latest?.summary?.pending_arrivals?.length ? <div className="note-panel"><strong>Arrivals not checked in</strong><p>{latest.summary.pending_arrivals.map((p) => <Link key={p.id} className="admin-link" href={`/admin/reservations/${p.id}`} style={{ marginRight: 12 }}>{p.booking_reference}</Link>)}</p><p>Check them in, change their dates, or mark them as no-show from the folio.</p></div> : null}
    </section>
    {error && <div className="note-panel">Night audit history unavailable: {error.message}. Apply migration 202611280002.</div>}
    {latest && <div className="metric-grid">
      <div className="metric"><span>{fmtDate(latest.business_date)} occupancy</span><strong>{latest.summary.occupancy_percent}%</strong><small>{latest.summary.rooms_sold}/{latest.summary.inventory} rooms</small></div>
      <div className="metric"><span>Room revenue</span><strong>{inr(latest.summary.room_revenue, 0)}</strong><small>ADR {inr(latest.summary.adr, 0)} · RevPAR {inr(latest.summary.revpar, 0)}</small></div>
      <div className="metric"><span>Collected</span><strong>{inr(Object.values(latest.summary.collections || {}).reduce((s, v) => s + Number(v), 0), 0)}</strong><small>{Object.entries(latest.summary.collections || {}).map(([k, v]) => `${k} ${inr(v, 0)}`).join(" · ") || "No payments"}</small></div>
      <div className="metric"><span>Outstanding in-house</span><strong>{inr(latest.summary.outstanding_in_house, 0)}</strong><small>{latest.summary.room_nights_posted} room nights posted</small></div>
    </div>}
    <section className="panel"><h2>Audit history</h2><div className="admin-table-wrap"><table className="table"><thead><tr><th>Business date</th><th>Run</th><th className="num">Occ.</th><th className="num">Sold</th><th className="num">Room revenue</th><th className="num">ADR</th><th className="num">Arr.</th><th className="num">Dep.</th><th className="num">No-show</th></tr></thead><tbody>
      {(audits || []).map((a: { business_date: string; run_at: string; automatic: boolean; summary: Summary }) => <tr key={a.business_date}><td><b>{fmtDate(a.business_date, { weekday: "short", day: "numeric", month: "short", year: "numeric" })}</b></td><td>{formatHotelDateTime(a.run_at)}<br /><small>{a.automatic ? "Automatic" : "Manual"}</small></td><td className="num">{a.summary.occupancy_percent}%</td><td className="num">{a.summary.rooms_sold}</td><td className="num">{inr(a.summary.room_revenue, 0)}</td><td className="num">{inr(a.summary.adr, 0)}</td><td className="num">{a.summary.arrivals}</td><td className="num">{a.summary.departures}</td><td className="num">{a.summary.no_shows}</td></tr>)}
      {!(audits || []).length && <tr><td colSpan={9}>No audits yet.</td></tr>}
    </tbody></table></div></section>
  </>;
}
