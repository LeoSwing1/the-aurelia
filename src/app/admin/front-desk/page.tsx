import Link from "next/link";
import { requireStaffRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";
import { addDays, istToday } from "@/lib/pms-server";
import { WalkInForm } from "@/components/pms/pms-actions";

export const dynamic = "force-dynamic";
const DAYS = 14;

type Rel<T> = T | T[] | null;
const one = <T,>(v: Rel<T>): T | null => (Array.isArray(v) ? v[0] ?? null : v);
type Room = { id: string; room_number: string; floor: string | null; status: string; room_type_id: string; room_types: Rel<{ name: string }> };
type Assignment = { id: string; room_id: string; stay_period: string; released_at: string | null; reservations: Rel<{ id: string; booking_reference: string; status: string; check_in: string; check_out: string; guests: Rel<{ full_name: string }> }> };
type AssignedRes = NonNullable<ReturnType<typeof one<{ id: string; booking_reference: string; status: string; check_in: string; check_out: string; guests: Rel<{ full_name: string }> }>>>;
type Bar = { a: Assignment; r: AssignedRes; from: number; to: number; clippedLeft: boolean };
type Res = { id: string; booking_reference: string; status: string; check_in: string; check_out: string; room_quantity: number; room_type_id: string; payment_expires_at: string | null; guests: Rel<{ full_name: string }>; room_types: Rel<{ name: string }> };

/** "[2026-11-28,2026-11-30)" -> [start, endExclusive] */
function parseRange(r: string): [string, string] {
  const m = r.match(/^[[(]([^,]*),([^\])]*)[\])]$/);
  return m ? [m[1], m[2]] : [r, r];
}
const dayIndex = (start: string, d: string) => Math.round((new Date(`${d}T00:00:00Z`).getTime() - new Date(`${start}T00:00:00Z`).getTime()) / 86400000);

export default async function FrontDesk({ searchParams }: { searchParams: Promise<{ start?: string }> }) {
  await requireStaffRole(["SUPER_ADMIN", "GENERAL_MANAGER", "RECEPTION"]);
  const today = istToday();
  const sp = await searchParams;
  const start = /^\d{4}-\d{2}-\d{2}$/.test(sp.start || "") ? sp.start! : addDays(today, -1);
  const end = addDays(start, DAYS);
  const days = Array.from({ length: DAYS }, (_, i) => addDays(start, i));
  const db = createAdminClient();

  const [{ data: rooms }, { data: assignments }, { data: reservations }, { data: types }] = await Promise.all([
    db.from("rooms").select("id,room_number,floor,status,room_type_id,room_types(name)").eq("active", true).order("room_number"),
    db.from("reservation_room_assignments").select("id,room_id,stay_period,released_at,reservations(id,booking_reference,status,check_in,check_out,guests(full_name))").filter("stay_period", "ov", `[${start},${end})`),
    db.from("reservations").select("id,booking_reference,status,check_in,check_out,room_quantity,room_type_id,payment_expires_at,guests(full_name),room_types(name)")
      .lt("check_in", end).gt("check_out", start).in("status", ["CONFIRMED", "CHECKED_IN", "CHECKED_OUT", "AWAITING_PAYMENT"]),
    db.from("room_types").select("id,code,name,total_inventory").eq("active", true).order("name"),
  ]);
  const roomList = (rooms || []) as Room[];
  const assignmentList = ((assignments || []) as Assignment[]).filter((a) => {
    const r = one(a.reservations);
    return r && (a.released_at === null || r.status === "CHECKED_OUT");
  });
  const resList = (reservations || []) as Res[];
  const assignedCount = new Map<string, number>();
  for (const a of assignmentList) if (a.released_at === null) { const r = one(a.reservations); if (r) assignedCount.set(r.id, (assignedCount.get(r.id) || 0) + 1); }
  const unassigned = resList.filter((r) => (r.status === "CONFIRMED" || r.status === "CHECKED_IN") && (assignedCount.get(r.id) || 0) < r.room_quantity && r.check_out > today);
  const holdsActive = (r: Res) => r.status !== "AWAITING_PAYMENT" || (r.payment_expires_at && new Date(r.payment_expires_at).getTime() > Date.now());
  const sold = (typeId: string, d: string) => resList.filter((r) => r.room_type_id === typeId && r.status !== "CHECKED_OUT" && holdsActive(r) && r.check_in <= d && r.check_out > d).reduce((s, r) => s + r.room_quantity, 0);
  const arrivals = resList.filter((r) => r.check_in === today && r.status === "CONFIRMED");
  const departures = resList.filter((r) => r.check_out === today && r.status === "CHECKED_IN");
  const inHouse = resList.filter((r) => r.status === "CHECKED_IN").reduce((s, r) => s + r.room_quantity, 0);

  const cols = { gridTemplateColumns: `110px repeat(${DAYS}, minmax(54px, 1fr))` };
  return <>
    <div className="admin-top"><div><div className="eyebrow">PROPERTY MANAGEMENT · FRONT DESK</div><h1>Front desk</h1><p className="admin-lead">Tape chart of every room for the next two weeks, today&apos;s movements and walk-in bookings.</p></div><span className="pill">{today}</span></div>
    <div className="metric-grid">
      <div className="metric"><span>Arrivals today</span><strong>{arrivals.length}</strong><small>Confirmed, not yet checked in</small></div>
      <div className="metric"><span>Departures today</span><strong>{departures.length}</strong><small>In-house, due out</small></div>
      <div className="metric"><span>Rooms in-house</span><strong>{inHouse}</strong><small>Occupied now</small></div>
      <div className="metric"><span>Need a room</span><strong>{unassigned.length}</strong><small>Confirmed without full assignment</small></div>
    </div>

    <section className="panel">
      <div className="panel-heading"><div><h2>Tape chart</h2><p className="admin-lead">Click a booking to open its folio. Colours: blue = confirmed, green = in-house, grey = departed.</p></div>
        <div className="pms-row"><Link className="pms-btn secondary" href={`/admin/front-desk?start=${addDays(start, -7)}`}>← 7 days</Link><Link className="pms-btn secondary" href="/admin/front-desk">Today</Link><Link className="pms-btn secondary" href={`/admin/front-desk?start=${addDays(start, 7)}`}>7 days →</Link></div></div>
      <div className="tape-wrap"><div className="tape">
        <div className="tape-row" style={cols}><div className="tape-head tape-corner">Room</div>
        {days.map((d) => <div key={d} className={`tape-head${d === today ? " is-today" : ""}`}>{new Date(`${d}T00:00:00`).toLocaleDateString("en-IN", { weekday: "short" })}<b>{d.slice(8)}</b></div>)}</div>
        {(types || []).map((t: { id: string; name: string; total_inventory: number }) => <div key={`avail-${t.id}`} className="tape-row" style={cols}>
          <div className="tape-label tape-avail-label">{t.name}<small>rooms left</small></div>
          {days.map((d) => { const left = t.total_inventory - sold(t.id, d); return <div key={d} className={`tape-avail${left <= 0 ? " full" : left <= 2 ? " low" : ""}`}>{left}</div>; })}
        </div>)}
        {roomList.map((room) => {
          const bars = assignmentList.filter((a) => a.room_id === room.id).map((a) => {
            const [s, e] = parseRange(a.stay_period); const r = one(a.reservations)!;
            const from = Math.max(0, dayIndex(start, s)); const to = Math.min(DAYS, dayIndex(start, e));
            return to > from ? { a, r, from, to, clippedLeft: dayIndex(start, s) < 0 } : null;
          }).filter(Boolean) as Bar[];
          return <div key={room.id} className="tape-row" style={cols}>
            <div className="tape-label" style={{ gridRow: 1, gridColumn: 1 }}><b>{room.room_number}</b><small>{one(room.room_types)?.name} · <span className={`room-dot ${room.status.toLowerCase()}`}>{room.status.toLowerCase()}</span></small></div>
            {days.map((d, i) => <div key={d} className={`tape-cell${d === today ? " is-today" : ""}`} style={{ gridRow: 1, gridColumn: i + 2 }} />)}
            {bars.map(({ a, r, from, to, clippedLeft }) => <Link key={a.id} href={`/admin/reservations/${r.id}`} className={`tape-bar ${r.status.toLowerCase()}${clippedLeft ? " clipped" : ""}`} style={{ gridRow: 1, gridColumn: `${from + 2} / ${to + 2}` }} title={`${r.booking_reference} · ${one(r.guests)?.full_name || "Guest"} · ${r.check_in} → ${r.check_out}`}>
              {one(r.guests)?.full_name || r.booking_reference}
            </Link>)}
          </div>;
        })}
      </div></div>
      {!roomList.length && <p className="admin-lead">No physical rooms yet. Add rooms in <Link href="/admin/rooms" className="admin-link">Rooms</Link> to use the tape chart.</p>}
    </section>

    <div className="pms-two">
      <section className="panel"><h2>Needs room assignment</h2>
        {unassigned.length ? <table className="table"><tbody>{unassigned.map((r) => <tr key={r.id}><td><Link className="admin-link" href={`/admin/reservations/${r.id}`}>{r.booking_reference}</Link><br /><small>{one(r.guests)?.full_name}</small></td><td>{one(r.room_types)?.name} × {r.room_quantity}<br /><small>{r.check_in} → {r.check_out}</small></td><td><span className="pill">{(assignedCount.get(r.id) || 0)}/{r.room_quantity} assigned</span></td></tr>)}</tbody></table>
          : <p className="admin-lead">Every confirmed stay has its rooms.</p>}
        <h2 style={{ marginTop: 26 }}>Today</h2>
        <table className="table"><tbody>
          {arrivals.map((r) => <tr key={`a-${r.id}`}><td><span className="pill">ARRIVAL</span></td><td><Link className="admin-link" href={`/admin/reservations/${r.id}`}>{one(r.guests)?.full_name || r.booking_reference}</Link></td><td>{one(r.room_types)?.name} × {r.room_quantity}</td></tr>)}
          {departures.map((r) => <tr key={`d-${r.id}`}><td><span className="pill">DEPARTURE</span></td><td><Link className="admin-link" href={`/admin/reservations/${r.id}`}>{one(r.guests)?.full_name || r.booking_reference}</Link></td><td>{one(r.room_types)?.name} × {r.room_quantity}</td></tr>)}
          {!arrivals.length && !departures.length && <tr><td>No arrivals or departures left for today.</td></tr>}
        </tbody></table>
      </section>
      <section className="panel"><h2>New front-desk booking</h2><p className="admin-lead">Walk-ins, phone and email bookings, and OTA reservations entered manually. Confirmed immediately; priced from rate plans and GST slabs.</p>
        <WalkInForm roomTypes={(types || []).map((t: { code: string; name: string }) => ({ code: t.code, name: t.name }))} today={today} />
      </section>
    </div>
  </>;
}
