"use client";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { inr, PAYMENT_OPTION_LABEL, type QuoteNight } from "@/lib/pms-format";

type Props = { id: string; checkIn: string; checkOut: string; roomQuantity: number; roomName: string; adults: number; childCount: number; guestName: string; defaultRate: number | null; paymentOption?: string | null; quotedTotal?: number | null };
type Preview = { price: { nights: QuoteNight[]; room_total: number; discount: number; taxable: number; tax: number; total: number }; settings: { advance_percent: number; allow_full_payment: boolean; allow_advance_payment: boolean; allow_pay_at_hotel: boolean } | null };

/** Front-desk approval: server-priced (rate plans + GST slabs), with overrides and the guest's payment option. */
export function ApproveReservation({ id, checkIn, checkOut, roomQuantity, roomName, adults, childCount, guestName, paymentOption, quotedTotal }: Props) {
  const router = useRouter();
  const nights = Math.max(1, Math.round((new Date(`${checkOut}T00:00:00`).getTime() - new Date(`${checkIn}T00:00:00`).getTime()) / 86400000));
  const [rate, setRate] = useState("");
  const [discount, setDiscount] = useState("0");
  const [addOns, setAddOns] = useState("0");
  const [addOnTax, setAddOnTax] = useState("18");
  const [addOnLabel, setAddOnLabel] = useState("");
  const [option, setOption] = useState(paymentOption || "FULL");
  const [notes, setNotes] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const t = window.setTimeout(async () => {
      try {
        const response = await fetch(`/api/admin/reservations/${id}/price-preview`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rateOverride: rate ? Number(rate) : null, discount: Number(discount || 0) }) });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Price could not be calculated.");
        setPreview(data); setMessage("");
      } catch (e) { setPreview(null); setMessage(e instanceof Error ? e.message : "Price could not be calculated."); }
    }, 300);
    return () => window.clearTimeout(t);
  }, [open, id, rate, discount]);

  const addOnAmount = Math.max(0, Number(addOns || 0));
  const addOnTaxAmount = Math.round(addOnAmount * Math.max(0, Number(addOnTax || 0))) / 100;
  const total = preview ? Number(preview.price.total) + addOnAmount + addOnTaxAmount : 0;
  const advancePct = preview?.settings?.advance_percent ?? 30;
  const due = option === "FULL" ? total : option === "ADVANCE" ? Math.round(total * advancePct) / 100 : 0;
  const allowed = (o: string) => !preview?.settings || (o === "FULL" ? preview.settings.allow_full_payment : o === "ADVANCE" ? preview.settings.allow_advance_payment : preview.settings.allow_pay_at_hotel);

  async function approve() {
    if (!preview || total <= 0) { setMessage("The price must be calculated before approval."); return; }
    setBusy(true); setMessage("");
    try {
      const response = await fetch(`/api/admin/reservations/${id}/approve`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({
        paymentOption: option, rateOverride: rate ? Number(rate) : null, discount: Number(discount || 0), addOns: addOnAmount,
        addOnTaxPercent: Number(addOnTax || 0), addOnLabel: addOnLabel || undefined, frontDeskNotes: notes || undefined }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Approval failed.");
      setMessage(data.status === "CONFIRMED" ? "Approved and confirmed (pay at hotel). Confirmation email sent." : `Approved. ${inr(data.amount_due_now)} is due online within 24 hours.`);
      router.refresh();
    } catch (e) { setMessage(e instanceof Error ? e.message : "Approval failed."); } finally { setBusy(false); }
  }

  return <details className="frontdesk-approve" onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
    <summary>Review, price &amp; approve</summary>
    <div className="frontdesk-editor">
      <div className="frontdesk-context"><b>{guestName}</b><span>{roomName} · {roomQuantity} room(s) · {nights} night(s)</span><span>{adults} adults · {childCount} children</span>{quotedTotal != null && <span>Website quote: {inr(quotedTotal)} · Guest prefers: {PAYMENT_OPTION_LABEL[paymentOption || "FULL"]}</span>}</div>
      <div className="frontdesk-fields">
        <label>Nightly rate override per room (₹)<input type="number" min="0" step="0.01" value={rate} onChange={(e) => setRate(e.target.value)} placeholder="Blank = rate plans" /></label>
        <label>Discount on room (₹, before GST)<input type="number" min="0" step="0.01" value={discount} onChange={(e) => setDiscount(e.target.value)} /></label>
        <label>Add-ons (₹, one-time)<input type="number" min="0" step="0.01" value={addOns} onChange={(e) => setAddOns(e.target.value)} /></label>
        <label>Add-on GST (%)<input type="number" min="0" max="28" step="0.01" value={addOnTax} onChange={(e) => setAddOnTax(e.target.value)} /></label>
        <label>Add-on description<input value={addOnLabel} maxLength={120} onChange={(e) => setAddOnLabel(e.target.value)} placeholder="e.g. Airport pickup, extra bed" /></label>
        <label>Payment option<select value={option} onChange={(e) => setOption(e.target.value)}>{(["FULL", "ADVANCE", "PAY_AT_HOTEL"] as const).map((o) => <option key={o} value={o} disabled={!allowed(o)}>{PAYMENT_OPTION_LABEL[o]}{!allowed(o) ? " (off)" : ""}</option>)}</select></label>
      </div>
      <div className="frontdesk-breakdown">
        <div><span>Room charges ({nights} night{nights === 1 ? "" : "s"})</span><b>{inr(preview?.price.room_total)}</b></div>
        <div><span>Discount</span><b>− {inr(preview?.price.discount)}</b></div>
        <div><span>Room GST (by slab)</span><b>{inr(preview?.price.tax)}</b></div>
        <div><span>Add-ons + GST</span><b>{inr(addOnAmount + addOnTaxAmount)}</b></div>
        <div className="frontdesk-grand"><span>Total stay amount</span><strong>{inr(total)}</strong></div>
        <div><span>{option === "ADVANCE" ? `Advance due online (${advancePct}%)` : option === "FULL" ? "Due online now" : "Due online"}</span><b>{inr(due)}</b></div>
      </div>
      <label className="frontdesk-notes">Internal front-desk notes<textarea value={notes} onChange={(e) => setNotes(e.target.value)} rows={2} maxLength={2000} placeholder="Guest preferences, arrival notes, agreed inclusions…" /></label>
      <button type="button" className="admin-action" disabled={busy || !preview || total <= 0} onClick={approve}>{busy ? "Processing…" : option === "PAY_AT_HOTEL" ? "Approve & confirm (pay at hotel)" : "Approve & open 24-hour payment window"}</button>
      {message && <small role="status" className="frontdesk-message">{message}</small>}
      <p className="frontdesk-disclaimer">Prices come from Rates &amp; Taxes (rate plans and GST slabs). An override applies to every night. GST is recalculated per room-night after discount. Payment is complete only when the gateway confirms it.</p>
    </div>
  </details>;
}
