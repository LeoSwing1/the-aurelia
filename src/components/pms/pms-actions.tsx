"use client";
import { useRouter } from "next/navigation";
import { useState, type FormEvent, type ReactNode } from "react";
import { inr } from "@/lib/pms-format";

/** POST/PATCH JSON to a PMS API, then refresh the server-rendered page. */
function useAction() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  async function run(url: string, body: unknown, ok: string, method = "POST") {
    setBusy(true); setNotice(null);
    try {
      const response = await fetch(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(data.error || "Something went wrong.");
      setNotice({ ok: true, text: ok });
      router.refresh();
      return data;
    } catch (e) {
      setNotice({ ok: false, text: e instanceof Error ? e.message : "Something went wrong." });
      return null;
    } finally { setBusy(false); }
  }
  return { busy, notice, run, setNotice };
}

function Notice({ notice }: { notice: { ok: boolean; text: string } | null }) {
  if (!notice) return null;
  return <p role="status" className={notice.ok ? "pms-notice ok" : "pms-notice err"}>{notice.text}</p>;
}

const num = (v: FormDataEntryValue | null) => Number(v || 0);
const str = (v: FormDataEntryValue | null) => String(v || "").trim();

// ---------------------------------------------------------------------------
// Folio postings
// ---------------------------------------------------------------------------
export function FolioPostForm({ reservationId, canCredit, balance }: { reservationId: string; canCredit: boolean; balance: number }) {
  const { busy, notice, run } = useAction();
  const [kind, setKind] = useState<"CHARGE" | "PAYMENT" | "ADJUSTMENT" | "REFUND">("CHARGE");
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget); const form = e.currentTarget;
    const body = kind === "CHARGE" ? { kind, category: str(f.get("category")), description: str(f.get("description")), quantity: num(f.get("quantity")) || 1, unitAmount: num(f.get("unitAmount")), taxRate: num(f.get("taxRate")) }
      : kind === "PAYMENT" ? { kind, method: str(f.get("method")), amount: num(f.get("amount")), reference: str(f.get("reference")) || undefined }
      : kind === "ADJUSTMENT" ? { kind, description: str(f.get("description")), amount: num(f.get("amount")) }
      : { kind, method: str(f.get("method")), amount: num(f.get("amount")), reference: str(f.get("reference")) || undefined };
    const done = await run(`/api/admin/reservations/${reservationId}/folio`, body, kind === "CHARGE" ? "Charge posted." : kind === "PAYMENT" ? "Payment recorded." : kind === "ADJUSTMENT" ? "Credit posted." : "Refund recorded.");
    if (done) form.reset();
  }
  return <div className="pms-card">
    <div className="pms-tabs" role="tablist">
      {(["CHARGE", "PAYMENT", ...(canCredit ? ["ADJUSTMENT", "REFUND"] as const : [])] as const).map((k) => <button key={k} type="button" role="tab" aria-selected={kind === k} className={kind === k ? "active" : ""} onClick={() => setKind(k)}>{k === "CHARGE" ? "Add charge" : k === "PAYMENT" ? "Take payment" : k === "ADJUSTMENT" ? "Credit / discount" : "Refund"}</button>)}
    </div>
    <form className="pms-form" onSubmit={submit} key={kind}>
      {kind === "CHARGE" && <>
        <label>Category<select name="category" defaultValue="FOOD">{["FOOD", "BEVERAGE", "LAUNDRY", "SPA", "TRANSPORT", "MINIBAR", "EVENT", "SERVICE", "MISC"].map((c) => <option key={c} value={c}>{c.charAt(0) + c.slice(1).toLowerCase()}</option>)}</select></label>
        <label className="wide">Description<input name="description" required maxLength={160} placeholder="e.g. Dinner — restaurant bill #214" /></label>
        <label>Qty<input name="quantity" type="number" min="0.01" step="0.01" defaultValue="1" required /></label>
        <label>Unit price (₹, before GST)<input name="unitAmount" type="number" min="0.01" step="0.01" required /></label>
        <label>GST %<input name="taxRate" type="number" min="0" max="28" step="0.01" defaultValue="5" required /></label>
      </>}
      {(kind === "PAYMENT" || kind === "REFUND") && <>
        <label>Method<select name="method" defaultValue="UPI">{["CASH", "CARD", "UPI", "BANK_TRANSFER", "OTHER"].map((m) => <option key={m} value={m}>{m.replace("_", " ")}</option>)}</select></label>
        <label>Amount (₹)<input name="amount" type="number" min="0.01" step="0.01" required defaultValue={kind === "PAYMENT" && balance > 0 ? balance.toFixed(2) : undefined} /></label>
        <label className="wide">Reference<input name="reference" maxLength={120} placeholder="UPI ref / card slip / bank UTR" /></label>
      </>}
      {kind === "ADJUSTMENT" && <>
        <label className="wide">Reason<input name="description" required maxLength={160} placeholder="e.g. Manager goodwill discount" /></label>
        <label>Credit amount (₹)<input name="amount" type="number" min="0.01" step="0.01" required /></label>
      </>}
      <button type="submit" className="pms-btn" disabled={busy}>{busy ? "Saving…" : "Post to folio"}</button>
    </form>
    <Notice notice={notice} />
  </div>;
}

export function FolioVoidButton({ reservationId, entryId }: { reservationId: string; entryId: string }) {
  const { busy, notice, run } = useAction();
  async function voidEntry() {
    const reason = window.prompt("Reason for voiding this entry (kept in the audit trail):");
    if (!reason || reason.trim().length < 3) return;
    await run(`/api/admin/reservations/${reservationId}/folio`, { entryId, reason }, "Entry voided.", "PATCH");
  }
  return <><button type="button" className="pms-link" disabled={busy} onClick={voidEntry}>Void</button>{notice && !notice.ok && <small className="pms-notice err">{notice.text}</small>}</>;
}

/** Refund a Razorpay payment back to the guest's card/UPI through the Razorpay Refund API. */
export function RazorpayRefundButton({ reservationId, providerPaymentId, refundable }: { reservationId: string; providerPaymentId: string; refundable: number }) {
  const { busy, notice, run } = useAction();
  async function refund() {
    const amountText = window.prompt(`Refund amount in ₹ (up to ${inr(refundable)} on this payment):`, refundable.toFixed(2));
    if (!amountText) return;
    const amount = Number(amountText);
    if (!(amount > 0) || amount > refundable + 0.001) { window.alert(`Enter an amount between ₹0.01 and ${inr(refundable)}.`); return; }
    const reason = window.prompt("Reason for the refund (kept in the audit trail and sent to Razorpay):");
    if (!reason || reason.trim().length < 3) return;
    if (!window.confirm(`Refund ${inr(amount)} to the guest through Razorpay? This sends real money back and cannot be undone.`)) return;
    const data = await run(`/api/admin/reservations/${reservationId}/refund`, { providerPaymentId, amount: Math.round(amount * 100) / 100, reason: reason.trim() }, "Refund sent to Razorpay.");
    if (data?.message) window.alert(data.message);
  }
  if (refundable <= 0) return <small>fully refunded</small>;
  return <><button type="button" className="pms-link" disabled={busy} onClick={refund}>{busy ? "Refunding…" : "Refund"}</button>{notice && !notice.ok && <small className="pms-notice err">{notice.text}</small>}</>;
}

// ---------------------------------------------------------------------------
// Registration (guest ID & billing details)
// ---------------------------------------------------------------------------
export function RegistrationForm({ reservationId, initial }: { reservationId: string; initial: { idType: string | null; idLast4: string | null; nationality: string | null; address: string | null; billingCompany: string | null; billingGstin: string | null } }) {
  const { busy, notice, run } = useAction();
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    await run(`/api/admin/reservations/${reservationId}/registration`, {
      idType: str(f.get("idType")) || null, idLast4: str(f.get("idLast4")), nationality: str(f.get("nationality")), address: str(f.get("address")),
      billingCompany: str(f.get("billingCompany")), billingGstin: str(f.get("billingGstin")),
    }, "Registration details saved.");
  }
  return <form className="pms-form" onSubmit={submit}>
    <label>ID type<select name="idType" defaultValue={initial.idType || ""}><option value="">Not recorded</option>{["AADHAAR", "PASSPORT", "DRIVING_LICENCE", "VOTER_ID", "PAN", "OTHER"].map((t) => <option key={t} value={t}>{t.replace("_", " ")}</option>)}</select></label>
    <label>ID last 4 characters<input name="idLast4" maxLength={4} defaultValue={initial.idLast4 || ""} placeholder="e.g. 4821" /></label>
    <label>Nationality<input name="nationality" maxLength={60} defaultValue={initial.nationality || "Indian"} /></label>
    <label className="wide">Address<input name="address" maxLength={300} defaultValue={initial.address || ""} /></label>
    <label>Company (for GST invoice)<input name="billingCompany" maxLength={160} defaultValue={initial.billingCompany || ""} /></label>
    <label>Company GSTIN<input name="billingGstin" maxLength={15} defaultValue={initial.billingGstin || ""} placeholder="15-character GSTIN" /></label>
    <button type="submit" className="pms-btn secondary" disabled={busy}>{busy ? "Saving…" : "Save registration"}</button>
    <Notice notice={notice} />
    <small className="pms-hint">For privacy, only the ID type and its last 4 characters are stored. Keep physical/scanned ID copies as per your local police registration process.</small>
  </form>;
}

// ---------------------------------------------------------------------------
// Stay actions: check-in/out, dates, room moves, invoice
// ---------------------------------------------------------------------------
type RoomOpt = { id: string; number: string; status: string };
export function StayActions({ reservationId, status, checkIn, checkOut, assigned, roomQuantity, sameTypeRooms, balance }: {
  reservationId: string; status: string; checkIn: string; checkOut: string; assigned: RoomOpt[]; roomQuantity: number; sameTypeRooms: RoomOpt[]; balance: number;
}) {
  const router = useRouter();
  const { busy, notice, run } = useAction();
  const [newOut, setNewOut] = useState(checkOut);
  const [assignId, setAssignId] = useState("");
  const [moveFrom, setMoveFrom] = useState(assigned[0]?.id || "");
  const [moveTo, setMoveTo] = useState("");
  const free = sameTypeRooms.filter((r) => !assigned.some((a) => a.id === r.id));
  const live = status === "CONFIRMED" || status === "CHECKED_IN";
  return <div className="pms-stack">
    {live && <div className="pms-row">
      {status === "CONFIRMED" && <button type="button" className="pms-btn" disabled={busy || assigned.length < roomQuantity} title={assigned.length < roomQuantity ? "Assign all rooms first" : ""} onClick={() => run(`/api/admin/reservations/${reservationId}/status`, { status: "CHECKED_IN" }, "Guest checked in.", "PATCH")}>Check in</button>}
      {status === "CHECKED_IN" && <button type="button" className="pms-btn" disabled={busy} onClick={() => { if (balance > 0.009 && !window.confirm(`Folio balance ${inr(balance)} is outstanding; check-out will be blocked until it is settled. Try anyway?`)) return; run(`/api/admin/reservations/${reservationId}/status`, { status: "CHECKED_OUT" }, "Guest checked out. Rooms marked for cleaning.", "PATCH"); }}>Check out</button>}
      {status === "CONFIRMED" && <button type="button" className="pms-btn secondary" disabled={busy} onClick={() => { if (window.confirm("Mark this reservation as a no-show?")) run(`/api/admin/reservations/${reservationId}/status`, { status: "NO_SHOW" }, "Marked as no-show.", "PATCH"); }}>No-show</button>}
      {status === "CONFIRMED" && <button type="button" className="pms-btn danger" disabled={busy} onClick={() => { if (window.confirm("Cancel this reservation? Assigned rooms will be released.")) run(`/api/admin/reservations/${reservationId}/status`, { status: "CANCELLED" }, "Reservation cancelled.", "PATCH"); }}>Cancel</button>}
    </div>}
    {(status === "CHECKED_IN" || status === "CHECKED_OUT") && <div className="pms-row">
      <button type="button" className="pms-btn secondary" disabled={busy} onClick={async () => { const d = await run(`/api/admin/reservations/${reservationId}/invoice`, {}, "Invoice ready."); if (d?.invoiceId) router.push(`/admin/invoices/${d.invoiceId}`); }}>{status === "CHECKED_IN" ? "Interim GST invoice" : "GST invoice"}</button>
    </div>}
    {live && <div className="pms-inline">
      <label>Departure<input type="date" value={newOut} min={checkIn} onChange={(e) => setNewOut(e.target.value)} /></label>
      <button type="button" className="pms-btn secondary" disabled={busy || newOut === checkOut} onClick={() => run(`/api/admin/reservations/${reservationId}/dates`, { checkOut: newOut }, newOut > checkOut ? "Stay extended." : "Stay shortened.")}>{newOut > checkOut ? "Extend stay" : newOut < checkOut ? "Shorten stay" : "Change departure"}</button>
    </div>}
    {live && assigned.length < roomQuantity && <div className="pms-inline">
      <label>Assign room<select value={assignId} onChange={(e) => setAssignId(e.target.value)}><option value="">Choose…</option>{free.map((r) => <option key={r.id} value={r.id}>{r.number} · {r.status.toLowerCase()}</option>)}</select></label>
      <button type="button" className="pms-btn secondary" disabled={busy || !assignId} onClick={() => run(`/api/admin/reservations/${reservationId}/assign-room`, { roomId: assignId }, "Room assigned.")}>Assign</button>
    </div>}
    {live && assigned.length > 0 && <div className="pms-inline">
      <label>Move from<select value={moveFrom} onChange={(e) => setMoveFrom(e.target.value)}>{assigned.map((r) => <option key={r.id} value={r.id}>{r.number}</option>)}</select></label>
      <label>to<select value={moveTo} onChange={(e) => setMoveTo(e.target.value)}><option value="">Choose…</option>{free.map((r) => <option key={r.id} value={r.id}>{r.number} · {r.status.toLowerCase()}</option>)}</select></label>
      <button type="button" className="pms-btn secondary" disabled={busy || !moveFrom || !moveTo} onClick={() => run(`/api/admin/reservations/${reservationId}/move`, { fromRoomId: moveFrom, toRoomId: moveTo }, "Room moved.")}>Move room</button>
    </div>}
    <Notice notice={notice} />
  </div>;
}

// ---------------------------------------------------------------------------
// Front-desk booking (walk-in / phone / manual OTA)
// ---------------------------------------------------------------------------
export function WalkInForm({ roomTypes, today }: { roomTypes: { code: string; name: string }[]; today: string }) {
  const router = useRouter();
  const { busy, notice, run } = useAction();
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const data = await run("/api/admin/front-desk/bookings", {
      name: str(f.get("name")), email: str(f.get("email")), phone: str(f.get("phone")), roomType: str(f.get("roomType")),
      checkIn: str(f.get("checkIn")), checkOut: str(f.get("checkOut")), adults: num(f.get("adults")), children: num(f.get("children")), rooms: num(f.get("rooms")),
      source: str(f.get("source")), paymentOption: str(f.get("paymentOption")), rateOverride: num(f.get("rateOverride")) > 0 ? num(f.get("rateOverride")) : null,
      discount: num(f.get("discount")), notes: str(f.get("notes")) || undefined,
    }, "Booking created and confirmed.");
    if (data?.id) router.push(`/admin/reservations/${data.id}`);
  }
  return <form className="pms-form" onSubmit={submit}>
    <label>Guest name<input name="name" required maxLength={120} /></label>
    <label>Phone<input name="phone" required maxLength={24} placeholder="+91" /></label>
    <label>Email (optional)<input name="email" type="email" maxLength={254} /></label>
    <label>Source<select name="source" defaultValue="WALK_IN"><option value="WALK_IN">Walk-in</option><option value="PHONE">Phone</option><option value="EMAIL">Email</option><option value="OTA">OTA (manual entry)</option><option value="CORPORATE">Corporate</option><option value="TRAVEL_AGENT">Travel agent</option></select></label>
    <label>Room category<select name="roomType">{roomTypes.map((r) => <option key={r.code} value={r.code}>{r.name}</option>)}</select></label>
    <label>Arrival<input name="checkIn" type="date" required min={today} defaultValue={today} /></label>
    <label>Departure<input name="checkOut" type="date" required min={today} /></label>
    <label>Rooms<input name="rooms" type="number" min="1" max="10" defaultValue="1" required /></label>
    <label>Adults<input name="adults" type="number" min="1" max="20" defaultValue="2" required /></label>
    <label>Children<input name="children" type="number" min="0" max="10" defaultValue="0" /></label>
    <label>Rate override /room/night (₹)<input name="rateOverride" type="number" min="0" step="0.01" placeholder="Blank = rate plans" /></label>
    <label>Discount (₹)<input name="discount" type="number" min="0" step="0.01" defaultValue="0" /></label>
    <label>Payment<select name="paymentOption" defaultValue="PAY_AT_HOTEL"><option value="PAY_AT_HOTEL">Pay at hotel</option><option value="ADVANCE">Advance taken / due</option><option value="FULL">Paid in full</option></select></label>
    <label className="wide">Notes<input name="notes" maxLength={2000} placeholder="OTA booking ID, company, preferences…" /></label>
    <button type="submit" className="pms-btn" disabled={busy}>{busy ? "Creating…" : "Create confirmed booking"}</button>
    <Notice notice={notice} />
  </form>;
}

// ---------------------------------------------------------------------------
// Night audit
// ---------------------------------------------------------------------------
export function NightAuditRunner({ today }: { today: string }) {
  const { busy, notice, run } = useAction();
  const [date, setDate] = useState(today);
  return <div className="pms-inline">
    <label>Business date<input type="date" value={date} max={today} onChange={(e) => setDate(e.target.value)} /></label>
    <button type="button" className="pms-btn" disabled={busy} onClick={() => run("/api/admin/night-audit", { date }, `Night audit for ${date} completed.`)}>{busy ? "Running…" : "Run night audit"}</button>
    <Notice notice={notice} />
  </div>;
}

// ---------------------------------------------------------------------------
// Rates & taxes
// ---------------------------------------------------------------------------
type RoomTypeRow = { id: string; code: string; name: string; base_rate: number | null; base_occupancy: number; extra_adult_rate: number; extra_child_rate: number; max_adults: number };
type SlabRow = { category: "ROOM" | "FOOD" | "SERVICE"; min_amount: number; max_amount: number | null; rate_percent: number; note: string | null };
type Settings = { legal_name: string | null; gstin: string | null; address: string | null; state_name: string | null; state_code: string | null; phone: string | null; email: string | null; invoice_prefix: string; sac_code: string; allow_full_payment: boolean; allow_advance_payment: boolean; allow_pay_at_hotel: boolean; advance_percent: number; check_in_time: string; check_out_time: string };
const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

export function RatePlanForm({ roomTypes }: { roomTypes: RoomTypeRow[] }) {
  const { busy, notice, run } = useAction();
  const [days, setDays] = useState<number[]>([]);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget); const form = e.currentTarget;
    const done = await run("/api/admin/rates", {
      roomTypeId: str(f.get("roomTypeId")), name: str(f.get("name")), nightlyRate: num(f.get("nightlyRate")),
      validFrom: str(f.get("validFrom")) || null, validTo: str(f.get("validTo")) || null, daysOfWeek: days.length ? days : null,
      priority: num(f.get("priority")) || 10, minNights: num(f.get("minNights")) || 1,
    }, "Rate plan added.");
    if (done) { form.reset(); setDays([]); }
  }
  return <form className="pms-form" onSubmit={submit}>
    <label>Room category<select name="roomTypeId">{roomTypes.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</select></label>
    <label>Plan name<input name="name" required maxLength={80} placeholder="e.g. Weekend, Wedding season, Diwali" /></label>
    <label>Nightly rate per room (₹)<input name="nightlyRate" type="number" min="1" step="0.01" required /></label>
    <label>From (optional)<input name="validFrom" type="date" /></label>
    <label>To (optional)<input name="validTo" type="date" /></label>
    <label>Priority<input name="priority" type="number" min="0" max="100" defaultValue="10" /></label>
    <label>Min nights<input name="minNights" type="number" min="1" max="30" defaultValue="1" /></label>
    <fieldset className="wide pms-days"><legend>Days (none = every day)</legend>{DOW.map((d, i) => <label key={d}><input type="checkbox" checked={days.includes(i)} onChange={(e) => setDays((old) => e.target.checked ? [...old, i] : old.filter((x) => x !== i))} /> {d}</label>)}</fieldset>
    <button type="submit" className="pms-btn" disabled={busy}>{busy ? "Saving…" : "Add rate plan"}</button>
    <Notice notice={notice} />
  </form>;
}

export function RatePlanRowActions({ id, active }: { id: string; active: boolean }) {
  const router = useRouter();
  const { busy, run } = useAction();
  return <span className="pms-row">
    <button type="button" className="pms-link" disabled={busy} onClick={() => run("/api/admin/rates", { id, active: !active }, "Updated.", "PATCH")}>{active ? "Switch off" : "Switch on"}</button>
    <button type="button" className="pms-link danger" disabled={busy} onClick={async () => { if (!window.confirm("Delete this rate plan?")) return; const r = await fetch(`/api/admin/rates?id=${id}`, { method: "DELETE" }); if (r.ok) router.refresh(); }}>Delete</button>
  </span>;
}

export function OccupancyPricingForm({ roomType }: { roomType: RoomTypeRow }) {
  const { busy, notice, run } = useAction();
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    await run("/api/admin/pms-settings", { roomPricing: { id: roomType.id, base_occupancy: num(f.get("base_occupancy")), extra_adult_rate: num(f.get("extra_adult_rate")), extra_child_rate: num(f.get("extra_child_rate")) } }, `${roomType.name} occupancy pricing saved.`, "PUT");
  }
  return <form className="pms-form compact" onSubmit={submit}>
    <strong className="wide">{roomType.name} · base {roomType.base_rate != null ? inr(roomType.base_rate, 0) : "not set"} / night · max {roomType.max_adults} adults per room</strong>
    <label>Adults included per room<input name="base_occupancy" type="number" min="1" max="10" defaultValue={roomType.base_occupancy} /></label>
    <label>Extra adult / night (₹)<input name="extra_adult_rate" type="number" min="0" step="0.01" defaultValue={roomType.extra_adult_rate} /></label>
    <label>Each child / night (₹)<input name="extra_child_rate" type="number" min="0" step="0.01" defaultValue={roomType.extra_child_rate} /></label>
    <button type="submit" className="pms-btn secondary" disabled={busy}>Save</button>
    <Notice notice={notice} />
  </form>;
}

export function GstSlabsForm({ initial }: { initial: SlabRow[] }) {
  const { busy, notice, run } = useAction();
  const [rows, setRows] = useState<SlabRow[]>(initial);
  const set = (i: number, k: keyof SlabRow, v: string) => setRows((old) => old.map((r, j) => j !== i ? r : { ...r, [k]: k === "category" || k === "note" ? v : k === "max_amount" ? (v === "" ? null : Number(v)) : Number(v) }));
  return <div className="pms-stack">
    <div className="admin-table-wrap"><table className="table"><thead><tr><th>Applies to</th><th>Above (₹)</th><th>Up to (₹)</th><th>GST %</th><th>Note</th><th></th></tr></thead><tbody>
      {rows.map((r, i) => <tr key={i}>
        <td><select value={r.category} onChange={(e) => set(i, "category", e.target.value)}><option value="ROOM">Room (per room-night)</option><option value="FOOD">Food</option><option value="SERVICE">Services</option></select></td>
        <td><input type="number" min="0" step="0.01" value={r.min_amount} onChange={(e) => set(i, "min_amount", e.target.value)} /></td>
        <td><input type="number" min="0" step="0.01" value={r.max_amount ?? ""} placeholder="No limit" onChange={(e) => set(i, "max_amount", e.target.value)} /></td>
        <td><input type="number" min="0" max="28" step="0.01" value={r.rate_percent} onChange={(e) => set(i, "rate_percent", e.target.value)} /></td>
        <td><input value={r.note ?? ""} maxLength={300} onChange={(e) => set(i, "note", e.target.value)} /></td>
        <td><button type="button" className="pms-link danger" onClick={() => setRows((old) => old.filter((_, j) => j !== i))}>Remove</button></td>
      </tr>)}
    </tbody></table></div>
    <div className="pms-row">
      <button type="button" className="pms-btn secondary" onClick={() => setRows((old) => [...old, { category: "ROOM", min_amount: 0, max_amount: null, rate_percent: 0, note: "" }])}>Add slab</button>
      <button type="button" className="pms-btn" disabled={busy} onClick={() => run("/api/admin/pms-settings", { slabs: rows }, "GST slabs saved.", "PUT")}>{busy ? "Saving…" : "Save GST slabs"}</button>
    </div>
    <Notice notice={notice} />
  </div>;
}

export function HotelSettingsForm({ initial }: { initial: Settings }) {
  const { busy, notice, run } = useAction();
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    await run("/api/admin/pms-settings", { settings: {
      legal_name: str(f.get("legal_name")) || null, gstin: str(f.get("gstin")), address: str(f.get("address")) || null, state_name: str(f.get("state_name")) || null,
      state_code: str(f.get("state_code")) || null, phone: str(f.get("phone")) || null, email: str(f.get("email")), invoice_prefix: str(f.get("invoice_prefix")).toUpperCase(),
      sac_code: str(f.get("sac_code")), allow_full_payment: f.get("allow_full_payment") === "on", allow_advance_payment: f.get("allow_advance_payment") === "on",
      allow_pay_at_hotel: f.get("allow_pay_at_hotel") === "on", advance_percent: num(f.get("advance_percent")), check_in_time: str(f.get("check_in_time")), check_out_time: str(f.get("check_out_time")),
    } }, "Hotel settings saved.", "PUT");
  }
  const Check = ({ name, label, on }: { name: string; label: ReactNode; on: boolean }) => <label className="pms-check"><input type="checkbox" name={name} defaultChecked={on} /> {label}</label>;
  return <form className="pms-form" onSubmit={submit}>
    <label className="wide">Legal business name<input name="legal_name" maxLength={160} defaultValue={initial.legal_name || ""} /></label>
    <label>GSTIN<input name="gstin" maxLength={15} defaultValue={initial.gstin || ""} /></label>
    <label>State<input name="state_name" maxLength={60} defaultValue={initial.state_name || ""} placeholder="Uttar Pradesh" /></label>
    <label>State code<input name="state_code" maxLength={4} defaultValue={initial.state_code || ""} placeholder="09" /></label>
    <label className="wide">Address on invoice<input name="address" maxLength={400} defaultValue={initial.address || ""} /></label>
    <label>Phone<input name="phone" maxLength={30} defaultValue={initial.phone || ""} /></label>
    <label>Email<input name="email" type="email" defaultValue={initial.email || ""} /></label>
    <label>Invoice prefix<input name="invoice_prefix" maxLength={10} defaultValue={initial.invoice_prefix} /></label>
    <label>SAC (accommodation)<input name="sac_code" maxLength={8} defaultValue={initial.sac_code} /></label>
    <label>Check-in time<input name="check_in_time" type="time" defaultValue={initial.check_in_time} /></label>
    <label>Check-out time<input name="check_out_time" type="time" defaultValue={initial.check_out_time} /></label>
    <fieldset className="wide pms-days"><legend>Payment options offered to website guests</legend>
      <Check name="allow_full_payment" label="Full payment online" on={initial.allow_full_payment} />
      <Check name="allow_advance_payment" label="Advance online + balance at hotel" on={initial.allow_advance_payment} />
      <Check name="allow_pay_at_hotel" label="Pay at hotel" on={initial.allow_pay_at_hotel} />
      <label>Advance %<input name="advance_percent" type="number" min="1" max="99" step="0.01" defaultValue={initial.advance_percent} /></label>
    </fieldset>
    <button type="submit" className="pms-btn" disabled={busy}>{busy ? "Saving…" : "Save settings"}</button>
    <Notice notice={notice} />
  </form>;
}

export function PrintButton() {
  return <button type="button" className="pms-btn no-print" onClick={() => window.print()}>Print / Save as PDF</button>;
}
