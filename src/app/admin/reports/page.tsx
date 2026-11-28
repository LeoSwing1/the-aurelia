import Link from "next/link";
import { requireStaffRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";
import { addDays, istToday } from "@/lib/pms-server";
import { fmtDate, inr, SOURCE_LABEL } from "@/lib/pms-format";

export const dynamic = "force-dynamic";
type Day = { date: string; inventory: number; rooms_sold: number; occupancy_percent: number; room_revenue: number; room_tax: number; other_revenue: number; adr: number; revpar: number; arrivals: number; departures: number; in_house: number; no_shows: number };
type Totals = { rooms_sold: number; room_revenue: number; room_tax: number; other_revenue: number; occupancy_percent: number; adr: number; revpar: number; collections: Record<string, number>; sources: Record<string, number>; outstanding: number };

export default async function Reports({ searchParams }: { searchParams: Promise<{ from?: string; to?: string }> }) {
  await requireStaffRole(["SUPER_ADMIN", "GENERAL_MANAGER", "FINANCE"]);
  const today = istToday();
  const sp = await searchParams;
  const valid = (d?: string) => (d && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : null);
  const to = valid(sp.to) || today;
  const from = valid(sp.from) || addDays(to, -29);
  const db = createAdminClient();
  const [{ data, error }, { data: inHouse }, { data: outstanding }] = await Promise.all([
    db.rpc("pms_report", { p_from: from, p_to: to }),
    db.from("reservations").select("id,booking_reference,check_in,check_out,room_quantity,guests(full_name),room_types(name)").eq("status", "CHECKED_IN").order("check_out"),
    db.from("reservations").select("id,booking_reference,status,total_amount,amount_paid,guests(full_name)").in("status", ["CHECKED_IN", "CHECKED_OUT", "CONFIRMED"]).neq("payment_status", "PAID").order("check_in", { ascending: false }).limit(25),
  ]);
  const days = (data?.days || []) as Day[];
  const t = (data?.totals || {}) as Totals;
  const maxOcc = Math.max(1, ...days.map((d) => Number(d.occupancy_percent)));
  const presets = [["Last 7 days", addDays(today, -6), today], ["Last 30 days", addDays(today, -29), today], ["This month", `${today.slice(0, 8)}01`, today], ["Next 30 days (on the books)", today, addDays(today, 29)]] as const;
  const one = <T,>(v: T | T[] | null): T | null => (Array.isArray(v) ? v[0] ?? null : v);

  return <>
    <div className="admin-top"><div><div className="eyebrow">PROPERTY MANAGEMENT · REPORTS</div><h1>Reports</h1><p className="admin-lead">Occupancy, ADR, RevPAR, revenue, collections and booking sources from posted folio entries.</p></div>
      <a className="pms-btn secondary" href={`/api/admin/reports/export?from=${from}&to=${to}`}>Download CSV</a></div>
    <form className="pms-inline panel" method="get">
      <label>From<input type="date" name="from" defaultValue={from} /></label><label>To<input type="date" name="to" defaultValue={to} /></label>
      <button className="pms-btn" type="submit">Show</button>
      <span className="pms-row">{presets.map(([l, f, tt]) => <Link key={l} className="pms-link" href={`/admin/reports?from=${f}&to=${tt}`}>{l}</Link>)}</span>
    </form>
    {error && <div className="note-panel">Report unavailable: {error.message}. Apply migration 202611280002.</div>}
    <div className="metric-grid">
      <div className="metric"><span>Occupancy</span><strong>{t.occupancy_percent ?? 0}%</strong><small>{t.rooms_sold ?? 0} room nights sold</small></div>
      <div className="metric"><span>ADR</span><strong>{inr(t.adr, 0)}</strong><small>Average daily rate (excl. GST)</small></div>
      <div className="metric"><span>RevPAR</span><strong>{inr(t.revpar, 0)}</strong><small>Revenue per available room</small></div>
      <div className="metric"><span>Room revenue</span><strong>{inr(t.room_revenue, 0)}</strong><small>+ {inr(t.other_revenue, 0)} other · GST {inr(t.room_tax, 0)}</small></div>
    </div>
    <section className="panel"><h2>Daily occupancy</h2>
      <div className="occ-chart" role="img" aria-label="Daily occupancy bar chart">{days.map((d) => <div key={d.date} className="occ-col" title={`${d.date}: ${d.occupancy_percent}% · ${inr(d.room_revenue, 0)}`}><span className="occ-bar" style={{ height: `${(Number(d.occupancy_percent) / maxOcc) * 100}%` }} /><small>{d.date.slice(8)}</small></div>)}</div>
      <div className="admin-table-wrap"><table className="table"><thead><tr><th>Date</th><th className="num">Sold</th><th className="num">Occ.</th><th className="num">Room revenue</th><th className="num">ADR</th><th className="num">RevPAR</th><th className="num">Other</th><th className="num">Arr.</th><th className="num">Dep.</th><th className="num">No-show</th></tr></thead><tbody>
        {[...days].reverse().map((d) => <tr key={d.date}><td>{fmtDate(d.date, { weekday: "short", day: "numeric", month: "short" })}</td><td className="num">{d.rooms_sold}/{d.inventory}</td><td className="num">{d.occupancy_percent}%</td><td className="num">{inr(d.room_revenue, 0)}</td><td className="num">{inr(d.adr, 0)}</td><td className="num">{inr(d.revpar, 0)}</td><td className="num">{inr(d.other_revenue, 0)}</td><td className="num">{d.arrivals}</td><td className="num">{d.departures}</td><td className="num">{d.no_shows}</td></tr>)}
      </tbody></table></div>
    </section>
    <div className="pms-two">
      <section className="panel"><h2>Collections</h2><table className="table"><tbody>{Object.entries(t.collections || {}).map(([m, v]) => <tr key={m}><td>{m.replace("_", " ")}</td><td className="num">{inr(v)}</td></tr>)}{!Object.keys(t.collections || {}).length && <tr><td>No payments in this period.</td></tr>}</tbody></table>
        <h2 style={{ marginTop: 24 }}>Booking sources</h2><table className="table"><tbody>{Object.entries(t.sources || {}).map(([s, n]) => <tr key={s}><td>{SOURCE_LABEL[s] || s}</td><td className="num">{n}</td></tr>)}{!Object.keys(t.sources || {}).length && <tr><td>No bookings created in this period.</td></tr>}</tbody></table></section>
      <section className="panel"><h2>In-house now</h2><table className="table"><tbody>{(inHouse || []).map((r: { id: string; booking_reference: string; check_out: string; room_quantity: number; guests: { full_name: string } | { full_name: string }[] | null; room_types: { name: string } | { name: string }[] | null }) => <tr key={r.id}><td><Link className="admin-link" href={`/admin/reservations/${r.id}`}>{one(r.guests)?.full_name || r.booking_reference}</Link></td><td>{one(r.room_types)?.name} × {r.room_quantity}</td><td>out {fmtDate(r.check_out, { day: "numeric", month: "short" })}</td></tr>)}{!(inHouse || []).length && <tr><td>No guests in-house.</td></tr>}</tbody></table>
        <h2 style={{ marginTop: 24 }}>Unpaid balances</h2><table className="table"><tbody>{(outstanding || []).map((r: { id: string; booking_reference: string; status: string; total_amount: number; amount_paid: number; guests: { full_name: string } | { full_name: string }[] | null }) => <tr key={r.id}><td><Link className="admin-link" href={`/admin/reservations/${r.id}`}>{r.booking_reference}</Link><br /><small>{one(r.guests)?.full_name}</small></td><td><span className="pill">{r.status.replaceAll("_", " ")}</span></td><td className="num">{inr(Math.max(0, Number(r.total_amount || 0) - Number(r.amount_paid || 0)), 0)}</td></tr>)}{!(outstanding || []).length && <tr><td>Nothing outstanding.</td></tr>}</tbody></table></section>
    </div>
  </>;
}
