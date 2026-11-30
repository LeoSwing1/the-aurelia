import Link from "next/link";
import { createAdminClient } from "@/lib/supabase/admin";
import { addDays } from "@/lib/pms-server";
import { inr } from "@/lib/pms-format";
import { DeskClock } from "@/components/pms/desk-clock";

type Rel<T> = T | T[] | null;
const one = <T,>(v: Rel<T>): T | null => (Array.isArray(v) ? v[0] ?? null : v);

type Stay = {
  id: string; booking_reference: string; status: string; check_in: string; check_out: string; room_quantity: number;
  adults: number | null; children: number | null; payment_status: string | null; total_amount: number | null;
  guests: Rel<{ full_name: string; phone: string | null }>; room_types: Rel<{ name: string }>;
  reservation_room_assignments: { released_at: string | null; rooms: Rel<{ room_number: string }> }[] | null;
};
type FolioRow = { reservation_id: string; entry_type: string; total: number; voided_at: string | null };
type PaymentRow = { id: string; entry_type: string; total: number; payment_method: string | null; reference: string | null; created_at: string; reservations: Rel<{ id: string; booking_reference: string; guests: Rel<{ full_name: string }> }> };
type Schedule = { id: string; title: string; category: string; starts_at: string; ends_at: string | null; assigned_to: string | null; status: string };
type EventRow = { id: string; guest_name: string; event_type: string; guest_count: number; preferred_venue: string | null; status: string };
type Hold = { id: string; booking_reference: string; payment_expires_at: string; amount_due_now: number | null; guests: Rel<{ full_name: string }> };

const IST = "+05:30";
const dayStart = (d: string) => `${d}T00:00:00${IST}`;
const timeIST = (iso: string) => new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", hour: "numeric", minute: "2-digit", hour12: true }).format(new Date(iso)).toUpperCase();
const METHOD: Record<string, string> = { CASH: "Cash", CARD: "Card", UPI: "UPI", BANK_TRANSFER: "Bank", RAZORPAY: "Razorpay", OTHER: "Other" };
const CATEGORY: Record<string, string> = { RESERVATION: "Reservation", GUEST: "Guest", HOUSEKEEPING: "Housekeeping", EVENT: "Event", STAFF: "Staff", PAYMENT: "Payment", OTHER: "Other" };

function balanceFor(id: string, rows: FolioRow[]) {
  return Math.round(rows.filter((r) => r.reservation_id === id && !r.voided_at).reduce((s, r) =>
    s + (r.entry_type === "CHARGE" ? Number(r.total) : r.entry_type === "REFUND" ? Number(r.total) : -Number(r.total)), 0) * 100) / 100;
}
const roomsOf = (s: Stay) => (s.reservation_room_assignments || []).filter((a) => !a.released_at || s.status === "CHECKED_OUT").map((a) => one(a.rooms)?.room_number).filter(Boolean).join(", ");

/** Builds front-desk links while keeping the other query parameters. */
export type DeskQuery = { day: string; month: string; start?: string };
export const deskHref = (q: DeskQuery, patch: Partial<DeskQuery>) => {
  const merged = { ...q, ...patch };
  const p = new URLSearchParams();
  if (merged.day) p.set("day", merged.day);
  if (merged.month && merged.month !== merged.day.slice(0, 7)) p.set("month", merged.month);
  if (merged.start) p.set("start", merged.start);
  return `/admin/front-desk${p.toString() ? `?${p}` : ""}`;
};

function monthGrid(month: string) {
  const first = `${month}-01`;
  const lead = (new Date(`${first}T00:00:00Z`).getUTCDay() + 6) % 7; // Monday-first
  const nextMonth = new Date(`${first}T00:00:00Z`); nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
  const last = addDays(nextMonth.toISOString().slice(0, 10), -1);
  const cells: (string | null)[] = Array.from({ length: lead }, () => null);
  for (let d = first; d <= last; d = addDays(d, 1)) cells.push(d);
  while (cells.length % 7) cells.push(null);
  return { cells, first, last, next: nextMonth.toISOString().slice(0, 7), prev: addDays(first, -1).slice(0, 7) };
}

/** "Today at the desk": clock and timings, date sheet, check-outs, check-ins, payments, schedule and appointments. */
export async function FrontDeskToday({ today, query }: { today: string; query: DeskQuery }) {
  const day = query.day;
  const isToday = day === today;
  const grid = monthGrid(query.month);
  const db = createAdminClient();
  const next = addDays(day, 1);

  const [settings, departures, arrivals, payments, schedules, events, holds, monthRes, monthSchedules, monthEvents] = await Promise.all([
    db.from("hotel_settings").select("check_in_time,check_out_time").limit(1).maybeSingle(),
    db.from("reservations").select("id,booking_reference,status,check_in,check_out,room_quantity,adults,children,payment_status,total_amount,guests(full_name,phone),room_types(name),reservation_room_assignments(released_at,rooms(room_number))")
      .eq("check_out", day).in("status", ["CHECKED_IN", "CHECKED_OUT"]).order("status").limit(100),
    db.from("reservations").select("id,booking_reference,status,check_in,check_out,room_quantity,adults,children,payment_status,total_amount,guests(full_name,phone),room_types(name),reservation_room_assignments(released_at,rooms(room_number))")
      .eq("check_in", day).in("status", ["CONFIRMED", "CHECKED_IN", "NO_SHOW"]).order("status").limit(100),
    db.from("folio_entries").select("id,entry_type,total,payment_method,reference,created_at,reservations(id,booking_reference,guests(full_name))")
      .in("entry_type", ["PAYMENT", "REFUND"]).is("voided_at", null).gte("created_at", dayStart(day)).lt("created_at", dayStart(next)).order("created_at", { ascending: false }).limit(200),
    db.from("hotel_schedules").select("id,title,category,starts_at,ends_at,assigned_to,status")
      .gte("starts_at", dayStart(day)).lt("starts_at", dayStart(next)).neq("status", "CANCELLED").order("starts_at").limit(100),
    db.from("event_enquiries").select("id,guest_name,event_type,guest_count,preferred_venue,status")
      .eq("event_date", day).not("status", "in", "(DECLINED,CANCELLED)").limit(50),
    db.from("reservations").select("id,booking_reference,payment_expires_at,amount_due_now,guests(full_name)")
      .eq("status", "AWAITING_PAYMENT").gte("payment_expires_at", dayStart(day)).lt("payment_expires_at", dayStart(next)).order("payment_expires_at").limit(50),
    db.from("reservations").select("check_in,check_out,status")
      .in("status", ["CONFIRMED", "CHECKED_IN", "CHECKED_OUT"]).or(`and(check_in.gte.${grid.first},check_in.lte.${grid.last}),and(check_out.gte.${grid.first},check_out.lte.${grid.last})`).limit(2000),
    db.from("hotel_schedules").select("starts_at").neq("status", "CANCELLED").gte("starts_at", dayStart(grid.first)).lt("starts_at", dayStart(addDays(grid.last, 1))).limit(2000),
    db.from("event_enquiries").select("event_date").gte("event_date", grid.first).lte("event_date", grid.last).not("status", "in", "(DECLINED,CANCELLED)").limit(2000),
  ]);

  const outs = (departures.data || []) as Stay[];
  const ins = (arrivals.data || []) as Stay[];
  const ids = [...outs, ...ins].map((s) => s.id);
  const { data: folio } = ids.length
    ? await db.from("folio_entries").select("reservation_id,entry_type,total,voided_at").in("reservation_id", ids)
    : { data: [] as FolioRow[] };
  const folioRows = (folio || []) as FolioRow[];

  const pay = (payments.data || []) as PaymentRow[];
  const received = pay.filter((p) => p.entry_type === "PAYMENT").reduce((s, p) => s + Number(p.total), 0);
  const refunded = pay.filter((p) => p.entry_type === "REFUND").reduce((s, p) => s + Number(p.total), 0);
  const byMethod = new Map<string, number>();
  for (const p of pay) byMethod.set(p.payment_method || "OTHER", (byMethod.get(p.payment_method || "OTHER") || 0) + (p.entry_type === "REFUND" ? -1 : 1) * Number(p.total));
  const dueAtCheckout = outs.filter((s) => s.status === "CHECKED_IN").reduce((sum, s) => sum + Math.max(0, balanceFor(s.id, folioRows)), 0);

  const sched = (schedules.data || []) as Schedule[];
  const evs = (events.data || []) as EventRow[];
  const holdRows = (holds.data || []) as Hold[];

  // Markers for the date sheet.
  const marks = new Map<string, { a: number; d: number; s: number }>();
  const bump = (d: string, k: "a" | "d" | "s") => { const m = marks.get(d) || { a: 0, d: 0, s: 0 }; m[k] += 1; marks.set(d, m); };
  for (const r of (monthRes.data || []) as { check_in: string; check_out: string }[]) {
    if (r.check_in >= grid.first && r.check_in <= grid.last) bump(r.check_in, "a");
    if (r.check_out >= grid.first && r.check_out <= grid.last) bump(r.check_out, "d");
  }
  const istDate = (iso: string) => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date(iso));
  for (const s of (monthSchedules.data || []) as { starts_at: string }[]) bump(istDate(s.starts_at), "s");
  for (const e of (monthEvents.data || []) as { event_date: string }[]) bump(e.event_date, "s");

  const checkIn = settings.data?.check_in_time || "12:00";
  const checkOut = settings.data?.check_out_time || "11:00";
  const timings = [
    { label: "Check-out", time: checkOut },
    { label: "Check-in", time: checkIn },
    { label: "Night audit", time: "23:50" },
  ];
  const dayLabel = new Date(`${day}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", weekday: "long", day: "numeric", month: "long" });
  const monthLabel = new Date(`${grid.first}T00:00:00Z`).toLocaleDateString("en-IN", { timeZone: "UTC", month: "long", year: "numeric" });

  const agenda = [
    ...sched.map((s) => ({ key: `s-${s.id}`, sort: s.starts_at, time: timeIST(s.starts_at) + (s.ends_at ? ` – ${timeIST(s.ends_at)}` : ""), title: s.title, tag: CATEGORY[s.category] || s.category, meta: s.assigned_to || "", done: s.status === "COMPLETED", href: "/admin/schedule" })),
    ...holdRows.map((h) => ({ key: `h-${h.id}`, sort: h.payment_expires_at, time: timeIST(h.payment_expires_at), title: `Payment hold expires · ${one(h.guests)?.full_name || h.booking_reference}`, tag: "Payment", meta: h.amount_due_now ? `${inr(h.amount_due_now)} due` : "", done: false, href: `/admin/reservations/${h.id}` })),
  ].sort((a, b) => a.sort.localeCompare(b.sort));

  return <section className="desk-today" aria-label="Today at the front desk">
    <div className="desk-top">
      <div className="panel desk-card"><DeskClock initial={new Date().toISOString()} timings={timings} /></div>

      <div className="panel desk-card">
        <div className="desk-cal-head">
          <Link className="desk-cal-nav" href={deskHref(query, { month: grid.prev })} aria-label="Previous month">‹</Link>
          <h2>{monthLabel}</h2>
          <Link className="desk-cal-nav" href={deskHref(query, { month: grid.next })} aria-label="Next month">›</Link>
        </div>
        <div className="desk-cal">
          {["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"].map((w) => <span key={w} className="desk-cal-w">{w}</span>)}
          {grid.cells.map((d, i) => {
            if (!d) return <span key={`x${i}`} />;
            const m = marks.get(d);
            const cls = ["desk-cal-d", d === today ? "is-today" : "", d === day ? "is-selected" : "", d < today ? "is-past" : ""].filter(Boolean).join(" ");
            return <Link key={d} href={deskHref(query, { day: d, month: d.slice(0, 7) })} className={cls}
              title={m ? `${m.a} arrival(s), ${m.d} departure(s), ${m.s} scheduled` : undefined}>
              {Number(d.slice(8))}
              {m && <i>{m.a > 0 && <em className="a" />}{m.d > 0 && <em className="d" />}{m.s > 0 && <em className="s" />}</i>}
            </Link>;
          })}
        </div>
        <div className="desk-legend"><span><em className="a" />Arrivals</span><span><em className="d" />Departures</span><span><em className="s" />Schedule / events</span>
          {!isToday && <Link className="admin-link" href={deskHref(query, { day: today, month: today.slice(0, 7) })}>Back to today</Link>}</div>
      </div>

      <div className="panel desk-card">
        <h2>Payments {isToday ? "today" : dayLabel}</h2>
        <div className="desk-money"><div><span>Received</span><strong>{inr(received)}</strong></div><div><span>Refunded</span><strong>{inr(refunded)}</strong></div><div><span>Due at check-out</span><strong className={dueAtCheckout > 0 ? "warn" : ""}>{inr(dueAtCheckout)}</strong></div></div>
        {byMethod.size > 0 && <div className="desk-methods">{[...byMethod].map(([m, v]) => <span key={m} className="pill">{METHOD[m] || m} {inr(v)}</span>)}</div>}
        <div className="desk-scroll"><table className="table"><tbody>
          {pay.map((p) => { const r = one(p.reservations); return <tr key={p.id}>
            <td>{timeIST(p.created_at)}</td>
            <td>{r ? <Link className="admin-link" href={`/admin/reservations/${r.id}`}>{one(r.guests)?.full_name || r.booking_reference}</Link> : "—"}<br /><small>{METHOD[p.payment_method || ""] || p.payment_method}{p.reference ? ` · ${p.reference}` : ""}</small></td>
            <td className="num">{p.entry_type === "REFUND" ? <span className="neg">−{inr(p.total)}</span> : inr(p.total)}</td>
          </tr>; })}
          {!pay.length && <tr><td>No payments recorded {isToday ? "yet today" : "on this day"}.</td></tr>}
        </tbody></table></div>
      </div>
    </div>

    <div className="desk-lists">
      <div className="panel">
        <div className="desk-list-head"><h2>Check-outs</h2><span className="pill">{outs.filter((s) => s.status === "CHECKED_IN").length} due · {outs.filter((s) => s.status === "CHECKED_OUT").length} done</span></div>
        <p className="admin-lead">Check-out time {checkOut}. Collect the balance before closing the folio.</p>
        <table className="table"><thead><tr><th>Guest</th><th>Room</th><th className="num">Balance</th><th /></tr></thead><tbody>
          {outs.map((s) => { const bal = balanceFor(s.id, folioRows); return <tr key={s.id}>
            <td><Link className="admin-link" href={`/admin/reservations/${s.id}`}>{one(s.guests)?.full_name || s.booking_reference}</Link><br /><small>{s.booking_reference}{one(s.guests)?.phone ? ` · ${one(s.guests)?.phone}` : ""}</small></td>
            <td>{roomsOf(s) || "—"}<br /><small>{one(s.room_types)?.name} × {s.room_quantity}</small></td>
            <td className="num">{bal > 0.009 ? <b className="warn">{inr(bal)}</b> : bal < -0.009 ? <span className="neg">credit {inr(-bal)}</span> : <span className="ok">settled</span>}</td>
            <td>{s.status === "CHECKED_OUT" ? <span className="pill ok">OUT</span> : <Link className="pms-btn secondary" href={`/admin/reservations/${s.id}`}>Check out</Link>}</td>
          </tr>; })}
          {!outs.length && <tr><td colSpan={4}>No check-outs on this day.</td></tr>}
        </tbody></table>
      </div>

      <div className="panel">
        <div className="desk-list-head"><h2>Check-ins</h2><span className="pill">{ins.filter((s) => s.status === "CONFIRMED").length} expected · {ins.filter((s) => s.status === "CHECKED_IN").length} arrived</span></div>
        <p className="admin-lead">Check-in from {checkIn}. Assign rooms before the guest arrives.</p>
        <table className="table"><thead><tr><th>Guest</th><th>Room</th><th>Payment</th><th /></tr></thead><tbody>
          {ins.map((s) => <tr key={s.id}>
            <td><Link className="admin-link" href={`/admin/reservations/${s.id}`}>{one(s.guests)?.full_name || s.booking_reference}</Link><br /><small>{s.booking_reference} · {s.adults ?? 0}A{s.children ? ` ${s.children}C` : ""} · {s.check_in} → {s.check_out}</small></td>
            <td>{roomsOf(s) || <span className="warn">not assigned</span>}<br /><small>{one(s.room_types)?.name} × {s.room_quantity}</small></td>
            <td><small>{(s.payment_status || "PENDING").replace("_", " ").toLowerCase()}</small><br /><small>{inr(Math.max(0, balanceFor(s.id, folioRows)))} on folio</small></td>
            <td>{s.status === "CHECKED_IN" ? <span className="pill ok">IN</span> : s.status === "NO_SHOW" ? <span className="pill err">NO-SHOW</span> : <Link className="pms-btn secondary" href={`/admin/reservations/${s.id}`}>Check in</Link>}</td>
          </tr>)}
          {!ins.length && <tr><td colSpan={4}>No check-ins on this day.</td></tr>}
        </tbody></table>
      </div>
    </div>

    <div className="panel">
      <div className="desk-list-head"><h2>Schedule &amp; appointments · {isToday ? "today" : dayLabel}</h2><Link className="pms-btn secondary" href="/admin/schedule">+ Add to schedule</Link></div>
      <div className="desk-agenda">
        {agenda.map((a) => <Link key={a.key} href={a.href} className={`desk-agenda-item${a.done ? " done" : ""}`}>
          <span className="desk-agenda-time">{a.time}</span><span className="desk-agenda-body"><b>{a.title}</b>{a.meta && <small>{a.meta}</small>}</span><span className="pill">{a.done ? "Done" : a.tag}</span>
        </Link>)}
        {evs.map((e) => <Link key={`e-${e.id}`} href="/admin/events" className="desk-agenda-item">
          <span className="desk-agenda-time">All day</span><span className="desk-agenda-body"><b>{e.event_type} · {e.guest_name}</b><small>{e.guest_count} guests{e.preferred_venue ? ` · ${e.preferred_venue}` : ""}</small></span><span className="pill">Event · {e.status.replace("_", " ").toLowerCase()}</span>
        </Link>)}
        {!agenda.length && !evs.length && <p className="admin-lead">Nothing scheduled. Use “Add to schedule” for wake-up calls, airport pick-ups, maintenance, staff meetings or payment follow-ups.</p>}
      </div>
    </div>
  </section>;
}
