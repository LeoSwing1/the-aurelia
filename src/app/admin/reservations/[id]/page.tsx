import Link from "next/link";
import { notFound } from "next/navigation";
import { requireStaffRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";
import { env } from "@/lib/env";
import { formatHotelDateTime } from "@/lib/time";
import { fmtDate, inr, PAYMENT_OPTION_LABEL, SOURCE_LABEL } from "@/lib/pms-format";
import { FolioPostForm, FolioVoidButton, RazorpayRefundButton, RegistrationForm, StayActions } from "@/components/pms/pms-actions";
import { ApproveReservation } from "@/components/approve-reservation";

export const dynamic = "force-dynamic";
type Rel<T> = T | T[] | null;
const one = <T,>(v: Rel<T>): T | null => (Array.isArray(v) ? v[0] ?? null : v);
type Entry = { id: string; entry_type: string; category: string; description: string; service_date: string; quantity: number; amount: number; tax_rate: number; tax_amount: number; total: number; payment_method: string | null; reference: string | null; provider_payment_id: string | null; invoice_id: string | null; created_at: string; voided_at: string | null; void_reason: string | null };

export default async function ReservationFolio({ params }: { params: Promise<{ id: string }> }) {
  const { profile } = await requireStaffRole(["SUPER_ADMIN", "GENERAL_MANAGER", "RECEPTION", "FINANCE"]);
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const db = createAdminClient();
  const { data: r } = await db.from("reservations").select("*,guests(full_name,email,phone),room_types(id,name,base_rate)").eq("id", id).maybeSingle();
  if (!r) notFound();
  const [{ data: entries }, { data: assignments }, { data: typeRooms }, { data: invoices }, { data: history }, { data: gatewayRefunds }] = await Promise.all([
    db.from("folio_entries").select("*").eq("reservation_id", id).order("service_date").order("created_at"),
    db.from("reservation_room_assignments").select("room_id,stay_period,released_at,rooms(room_number,status)").eq("reservation_id", id).is("released_at", null),
    db.from("rooms").select("id,room_number,status").eq("room_type_id", r.room_type_id).eq("active", true).order("room_number"),
    db.from("invoices").select("id,invoice_number,total_amount,status,issued_at").eq("reservation_id", id).order("issued_at", { ascending: false }),
    db.from("reservation_status_history").select("old_status,new_status,note,created_at").eq("reservation_id", id).order("created_at", { ascending: false }).limit(20),
    db.from("payment_refunds").select("id,provider_payment_id,provider_refund_id,amount,status,reason,source,error,created_at").eq("reservation_id", id).order("created_at", { ascending: false }),
  ]);
  type GatewayRefund = { id: string; provider_payment_id: string; provider_refund_id: string | null; amount: number; status: string; reason: string; source: string; error: string | null; created_at: string };
  const refundRows = (gatewayRefunds || []) as GatewayRefund[];
  const refundableFor = (paymentId: string, paid: number) => Math.max(0, Math.round((paid - refundRows.filter((x) => x.provider_payment_id === paymentId && x.status !== "FAILED").reduce((s, x) => s + Number(x.amount), 0)) * 100) / 100);
  const guest = one(r.guests) as { full_name: string; email: string; phone: string } | null;
  const type = one(r.room_types) as { id: string; name: string; base_rate: number | null } | null;
  const list = (entries || []) as Entry[];
  const live = list.filter((e) => !e.voided_at);
  const sum = (t: string) => live.filter((e) => e.entry_type === t).reduce((s, e) => s + Number(e.total), 0);
  const charges = sum("CHARGE"), payments = sum("PAYMENT"), credits = sum("ADJUSTMENT"), refunds = sum("REFUND");
  const balance = Math.round((charges - payments - credits + refunds) * 100) / 100;
  const expected = Math.max(Number(r.total_amount || 0), charges - credits);
  const outstandingVsStay = Math.round((expected - (payments - refunds)) * 100) / 100;
  const nights = Math.round((new Date(`${r.check_out}T00:00:00`).getTime() - new Date(`${r.check_in}T00:00:00`).getTime()) / 86400000);
  const roomNights = live.filter((e) => e.entry_type === "CHARGE" && e.category === "ROOM").length;
  const assigned = ((assignments || []) as { room_id: string; rooms: Rel<{ room_number: string; status: string }> }[]).map((a) => ({ id: a.room_id, number: one(a.rooms)?.room_number || "?", status: one(a.rooms)?.status || "" }));
  const canCredit = ["SUPER_ADMIN", "GENERAL_MANAGER", "FINANCE"].includes(profile.role);
  const payLink = guest?.email && !guest.email.endsWith("@no-email.invalid") ? `${env.siteUrl}/pay?reference=${encodeURIComponent(r.booking_reference)}&email=${encodeURIComponent(guest.email)}` : null;

  return <>
    <div className="admin-top"><div><div className="eyebrow"><Link href="/admin/reservations" className="admin-link">← Reservations</Link> · <Link href="/admin/front-desk" className="admin-link">Front desk</Link></div>
      <h1>{r.booking_reference}</h1><p className="admin-lead">{guest?.full_name} · {type?.name} × {r.room_quantity} · {fmtDate(r.check_in)} → {fmtDate(r.check_out)} ({nights} night{nights === 1 ? "" : "s"})</p></div>
      <div className="pms-row"><span className="pill">{String(r.status).replaceAll("_", " ")}</span><span className="pill">{String(r.payment_status).replaceAll("_", " ")}</span></div></div>

    <div className="metric-grid">
      <div className="metric"><span>Stay total</span><strong>{inr(expected, 0)}</strong><small>{PAYMENT_OPTION_LABEL[r.payment_option] || r.payment_option}</small></div>
      <div className="metric"><span>Paid</span><strong>{inr(payments - refunds, 0)}</strong><small>Online + desk, net of refunds</small></div>
      <div className="metric"><span>Folio balance</span><strong className={balance > 0.009 ? "pms-due" : ""}>{inr(balance, 0)}</strong><small>{balance < -0.009 ? "Credit: refund or carry forward" : "Charges posted so far − paid"}</small></div>
      <div className="metric"><span>Due for the full stay</span><strong>{inr(Math.max(outstandingVsStay, 0), 0)}</strong><small>{roomNights}/{nights} room nights posted</small></div>
    </div>

    <div className="pms-two">
      <section className="panel"><h2>Stay</h2>
        <dl className="pms-dl">
          <dt>Guest</dt><dd>{guest?.full_name}<br /><small>{guest?.phone}{guest?.email && !guest.email.endsWith("@no-email.invalid") ? ` · ${guest.email}` : ""}</small></dd>
          <dt>Source</dt><dd>{SOURCE_LABEL[r.source] || r.source}</dd>
          <dt>Guests</dt><dd>{r.adults} adults · {r.children} children</dd>
          <dt>Rooms</dt><dd>{assigned.length ? assigned.map((a) => a.number).join(", ") : "Not assigned"} <small>({assigned.length}/{r.room_quantity})</small></dd>
          {r.actual_check_in && <><dt>Checked in</dt><dd>{formatHotelDateTime(r.actual_check_in)}</dd></>}
          {r.actual_check_out && <><dt>Checked out</dt><dd>{formatHotelDateTime(r.actual_check_out)}</dd></>}
          {r.special_requests && <><dt>Guest request</dt><dd className="pms-pre">{r.special_requests}</dd></>}
          {r.front_desk_notes && <><dt>Desk notes</dt><dd className="pms-pre">{r.front_desk_notes}</dd></>}
          {payLink && r.status !== "CHECKED_OUT" && outstandingVsStay > 0 && <><dt>Guest pay link</dt><dd><a className="admin-link" href={payLink} target="_blank" rel="noopener">Open payment page</a></dd></>}
        </dl>
        {r.status === "PENDING_APPROVAL" ? <ApproveReservation id={r.id} checkIn={r.check_in} checkOut={r.check_out} roomQuantity={r.room_quantity} roomName={type?.name || "Room"} adults={r.adults} childCount={r.children} guestName={guest?.full_name || "Guest"} defaultRate={type?.base_rate == null ? null : Number(type.base_rate)} paymentOption={r.payment_option} quotedTotal={r.quoted_total == null ? null : Number(r.quoted_total)} />
          : <StayActions reservationId={r.id} status={r.status} checkIn={r.check_in} checkOut={r.check_out} assigned={assigned} roomQuantity={r.room_quantity} sameTypeRooms={(typeRooms || []).map((x: { id: string; room_number: string; status: string }) => ({ id: x.id, number: x.room_number, status: x.status }))} balance={balance} />}
      </section>
      <section className="panel"><h2>Registration &amp; billing</h2>
        <RegistrationForm reservationId={r.id} initial={{ idType: r.id_type, idLast4: r.id_last4, nationality: r.nationality, address: r.guest_address, billingCompany: r.billing_company, billingGstin: r.billing_gstin }} />
      </section>
    </div>

    <section className="panel"><div className="panel-heading"><div><h2>Guest folio</h2><p className="admin-lead">Room nights are posted by the night audit (and at check-out). Voided lines stay visible for audit.</p></div>
      {(invoices || []).length > 0 && <div className="pms-row">{(invoices || []).map((i: { id: string; invoice_number: string; status: string }) => <Link key={i.id} className="pms-btn secondary" href={`/admin/invoices/${i.id}`}>{i.invoice_number}</Link>)}</div>}</div>
      <div className="admin-table-wrap"><table className="table pms-folio"><thead><tr><th>Date</th><th>Description</th><th>Type</th><th className="num">Amount</th><th className="num">GST</th><th className="num">Debit</th><th className="num">Credit</th><th></th></tr></thead><tbody>
        {list.map((e) => { const debit = e.entry_type === "CHARGE" || e.entry_type === "REFUND"; return <tr key={e.id} className={e.voided_at ? "voided" : ""}>
          <td>{fmtDate(e.service_date, { day: "numeric", month: "short" })}</td>
          <td>{e.description}{e.reference && <small> · {e.reference}</small>}{e.voided_at && <small className="pms-void-reason"> · void: {e.void_reason}</small>}</td>
          <td><span className="pill">{e.entry_type === "CHARGE" ? e.category : e.entry_type === "PAYMENT" ? e.payment_method : e.entry_type}</span></td>
          <td className="num">{inr(e.amount)}</td><td className="num">{Number(e.tax_amount) ? `${inr(e.tax_amount)} (${Number(e.tax_rate)}%)` : "—"}</td>
          <td className="num">{debit ? inr(e.total) : ""}</td><td className="num">{!debit ? inr(e.total) : ""}</td>
          <td>{canCredit && !e.voided_at && !e.invoice_id && e.payment_method !== "RAZORPAY" && <FolioVoidButton reservationId={r.id} entryId={e.id} />}{canCredit && !e.voided_at && e.entry_type === "PAYMENT" && e.payment_method === "RAZORPAY" && e.provider_payment_id && <RazorpayRefundButton reservationId={r.id} providerPaymentId={e.provider_payment_id} refundable={refundableFor(e.provider_payment_id, Number(e.total))} />}{e.invoice_id && <small>invoiced</small>}</td>
        </tr>; })}
        {!list.length && <tr><td colSpan={8}>No folio entries yet.</td></tr>}
      </tbody><tfoot><tr><td colSpan={5}><b>Balance</b></td><td className="num"><b>{inr(charges + refunds)}</b></td><td className="num"><b>{inr(payments + credits)}</b></td><td className={balance > 0.009 ? "pms-due" : ""}><b>{inr(balance)}</b></td></tr></tfoot></table></div>
      {refundRows.length > 0 && <div className="pms-card"><h3>Razorpay refunds</h3><table className="table"><thead><tr><th>Requested</th><th>Refund</th><th className="num">Amount</th><th>Status</th><th>Reason</th></tr></thead><tbody>
        {refundRows.map((x) => <tr key={x.id}><td>{formatHotelDateTime(x.created_at)}</td><td>{x.provider_refund_id || "awaiting Razorpay"}<small> · {x.provider_payment_id}</small></td><td className="num">{inr(x.amount)}</td>
          <td><span className={`pill ${x.status === "PROCESSED" ? "ok" : x.status === "FAILED" ? "err" : "wait"}`}>{x.status}</span></td><td>{x.reason}{x.error && <small className="pms-void-reason"> · {x.error}</small>}</td></tr>)}
      </tbody></table></div>}
      {["AWAITING_PAYMENT", "CONFIRMED", "CHECKED_IN", "CHECKED_OUT"].includes(r.status) && <FolioPostForm reservationId={r.id} canCredit={canCredit} balance={Math.max(balance, 0)} />}
    </section>

    <section className="panel"><h2>History</h2><table className="table"><tbody>{(history || []).map((h: { old_status: string | null; new_status: string; note: string | null; created_at: string }, i: number) => <tr key={i}><td>{formatHotelDateTime(h.created_at)}</td><td>{h.old_status ? `${h.old_status.replaceAll("_", " ")} → ` : ""}{h.new_status.replaceAll("_", " ")}</td><td>{h.note}</td></tr>)}</tbody></table></section>
  </>;
}
