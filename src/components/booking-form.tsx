"use client";
import { useEffect, useMemo, useState } from "react";
import { ThankYouDialog } from "@/components/thank-you-dialog";
import { trackEvent } from "@/lib/analytics";
import { useTurnstile } from "@/components/turnstile";
import { PAYMENT_OPTION_LABEL, type Quote } from "@/lib/pms-format";

type FormState = "idle" | "sending" | "success" | "error";
type RoomOption = { code: string; name: string; base_rate: number | null; currency: string; max_adults?: number; max_children?: number };
const fallbackRooms: RoomOption[] = [
  { code: "deluxe", name: "Deluxe", base_rate: null, currency: "INR" },
  { code: "executive", name: "Executive", base_rate: null, currency: "INR" },
];
function dateToday() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}
function nightsBetween(start: string, end: string) {
  if (!start || !end) return 0;
  const a = new Date(`${start}T00:00:00`);
  const b = new Date(`${end}T00:00:00`);
  return Math.max(0, Math.round((b.getTime() - a.getTime()) / 86400000));
}
function money(amount: number, currency: string) {
  return new Intl.NumberFormat("en-IN", { style: "currency", currency: currency || "INR", maximumFractionDigits: 0 }).format(amount);
}

export function BookingForm() {
  const [state, setState] = useState<FormState>("idle");
  const [message, setMessage] = useState("");
  const [reference, setReference] = useState("");
  const [roomOptions, setRoomOptions] = useState<RoomOption[]>(fallbackRooms);
  const [roomType, setRoomType] = useState("deluxe");
  const [checkIn, setCheckIn] = useState("");
  const [checkOut, setCheckOut] = useState("");
  const [adults, setAdults] = useState(2);
  const [children, setChildren] = useState(0);
  const [rooms, setRooms] = useState(1);
  const [showThanks, setShowThanks] = useState(false);
  const [transactionalConsent, setTransactionalConsent] = useState(false);
  // Booking engine: live price + guest-chosen payment option
  const [quote, setQuote] = useState<Quote | null>(null);
  const [quoteLoading, setQuoteLoading] = useState(false);
  const [quoteError, setQuoteError] = useState("");
  const [paymentOption, setPaymentOption] = useState<"FULL" | "ADVANCE" | "PAY_AT_HOTEL">("FULL");
  const today = dateToday();
  const turnstile = useTurnstile("booking");

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const initialRoom = params.get("room")?.toLowerCase() || null;
    if (initialRoom === "executive" || initialRoom === "deluxe") setRoomType(initialRoom);
    setCheckIn(params.get("checkIn") || "");
    setCheckOut(params.get("checkOut") || "");
    const initialAdults = Number(params.get("adults"));
    if (Number.isInteger(initialAdults) && initialAdults >= 1 && initialAdults <= 12) setAdults(initialAdults);
    let active = true;
    fetch("/api/room-types", { cache: "no-store" })
      .then((r) => r.ok ? r.json() : Promise.reject(new Error("Room categories unavailable")))
      .then((data) => {
        if (!active || !Array.isArray(data.roomTypes) || !data.roomTypes.length) return;
        setRoomOptions(data.roomTypes);
        // Preserve the visitor's requested category. Never reset it to the first API result.
        const requested = initialRoom && data.roomTypes.some((x: RoomOption) => x.code === initialRoom) ? initialRoom : roomType;
        if (data.roomTypes.some((x: RoomOption) => x.code === requested)) setRoomType(requested);
        else setRoomType(data.roomTypes[0].code);
      })
      .catch(() => undefined);
    return () => { active = false; };
  // Initial category is taken from the URL; changing it is handled by the select.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const selectedRoom = roomOptions.find((x) => x.code === roomType);
  const nights = useMemo(() => nightsBetween(checkIn, checkOut), [checkIn, checkOut]);
  const totalGuests = adults + children;
  const dateError = Boolean(checkIn && checkOut && checkOut <= checkIn);
  const estimatedTotal = quote?.available && quote.total != null ? Number(quote.total) : null;
  const options = quote?.payment_options;
  const enabledOptions = (["FULL", "ADVANCE", "PAY_AT_HOTEL"] as const).filter((o) => !options || (o === "FULL" ? options.full : o === "ADVANCE" ? options.advance : options.pay_at_hotel));

  // Fetch a live quote whenever the stay changes (debounced).
  useEffect(() => {
    if (!checkIn || !checkOut || checkOut <= checkIn) { setQuote(null); setQuoteError(""); return; }
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setQuoteLoading(true); setQuoteError("");
      try {
        const qs = new URLSearchParams({ roomType, checkIn, checkOut, adults: String(adults), children: String(children), rooms: String(rooms) });
        const response = await fetch(`/api/quote?${qs}`, { signal: controller.signal, cache: "no-store" });
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "Price could not be calculated.");
        setQuote(data);
      } catch (err) {
        if ((err as Error).name === "AbortError") return;
        setQuote(null); setQuoteError(err instanceof Error ? err.message : "Price could not be calculated.");
      } finally { setQuoteLoading(false); }
    }, 350);
    return () => { controller.abort(); window.clearTimeout(timer); };
  }, [roomType, checkIn, checkOut, adults, children, rooms]);

  // Keep the chosen payment option valid for the hotel's settings.
  useEffect(() => {
    if (enabledOptions.length && !enabledOptions.includes(paymentOption)) setPaymentOption(enabledOptions[0]);
  }, [enabledOptions, paymentOption]);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (dateError || !nights) { setState("error"); setMessage("Please select a valid arrival and departure date. Departure must be after arrival."); return; }
    if (quote && !quote.available) { setState("error"); setMessage(quote.message || `Only ${quote.available_quantity ?? 0} ${selectedRoom?.name || "category"} room(s) are available for those dates.`); return; }
    const formElement = e.currentTarget;
    setState("sending"); setMessage("");
    const form = new FormData(formElement);
    const summary = [
      `Stay summary: ${selectedRoom?.name || roomType}; ${nights} night(s); ${rooms} room(s); ${adults} adult(s); ${children} child(ren); ${totalGuests} guest(s) total.`,
      estimatedTotal == null ? "Price: to be quoted by hotel management." : `Quoted total incl. GST: ${money(estimatedTotal, "INR")} (room ${money(Number(quote?.taxable || 0), "INR")} + GST ${money(Number(quote?.tax || 0), "INR")}); subject to hotel confirmation.`,
      `Payment preference: ${PAYMENT_OPTION_LABEL[paymentOption]}.`,
      `Additional requests: ${String(form.get("message") || "None")}`,
    ].join("\n");
    const payload = {
      name: String(form.get("name") || ""), email: String(form.get("email") || ""), phone: String(form.get("phone") || ""),
      roomType, checkIn, checkOut, adults, children, rooms, message: summary, paymentOption,
      transactionalConsent,
      // Promotional consent is not bundled into the terms checkbox; it needs a separate, explicit opt-in.
      emailMarketingConsent: false, whatsappMarketingConsent: false, smsMarketingConsent: false,
    };
    try {
      const availability = await fetch(`/api/availability?roomType=${encodeURIComponent(payload.roomType)}&checkIn=${payload.checkIn}&checkOut=${payload.checkOut}&rooms=${payload.rooms}`);
      const availabilityResult = await availability.json();
      if (!availability.ok) throw new Error(availabilityResult.error || "Availability could not be checked.");
      if (!availabilityResult.available) throw new Error(`Only ${availabilityResult.available_quantity} ${selectedRoom?.name || "category"} room(s) are currently available for those dates.`);
      const turnstileToken = await turnstile.getToken();
      if (turnstile.enabled && !turnstileToken) throw new Error(turnstile.failureMessage());
      const response = await fetch("/api/reservations", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...payload, turnstileToken }) });
      turnstile.reset();
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Unable to submit request.");
      trackEvent("generate_lead", { lead_type: "room_reservation", room_type: String(payload.roomType), rooms: Number(payload.rooms) });
      setReference(result.reference || ""); setState("success"); setMessage(result.message || "Request received."); setShowThanks(true);
      formElement.reset(); setCheckIn(""); setCheckOut(""); setAdults(2); setChildren(0); setRooms(1);
    } catch (err) { setState("error"); setMessage(err instanceof Error ? err.message : "Something went wrong."); }
  }

  return <form className="enquiry-form" onSubmit={submit}>
    <div className="form-grid">
      <label>YOUR NAME<input required name="name" autoComplete="name" placeholder="Full name" /></label>
      <label>EMAIL ADDRESS<input required type="email" name="email" autoComplete="email" placeholder="you@example.com" /></label>
      <label>PHONE NUMBER<input required type="tel" name="phone" autoComplete="tel" placeholder="+91" /></label>
      <label>ROOM CATEGORY<select name="roomType" value={roomType} onChange={(e) => setRoomType(e.target.value)}>{roomOptions.map((option) => <option key={option.code} value={option.code}>{option.name}{option.base_rate != null ? ` · ${money(Number(option.base_rate), option.currency)}/night` : " · Rate on request"}</option>)}</select></label>
      <label>ARRIVAL<input required type="date" name="checkIn" min={today} value={checkIn} onChange={(e) => { setCheckIn(e.target.value); if (checkOut && e.target.value >= checkOut) setCheckOut(""); }} /></label>
      <label>DEPARTURE<input required type="date" name="checkOut" min={checkIn || today} value={checkOut} onChange={(e) => setCheckOut(e.target.value)} /></label>
      <label>ADULTS<input required type="number" name="adults" min="1" max="12" value={adults} onChange={(e) => setAdults(Number(e.target.value))} /></label>
      <label>CHILDREN<input type="number" name="children" min="0" max="8" value={children} onChange={(e) => setChildren(Number(e.target.value))} /></label>
      <label>ROOMS<input required type="number" name="rooms" min="1" max="5" value={rooms} onChange={(e) => setRooms(Number(e.target.value))} /></label>
      <label className="full-field">ADDITIONAL REQUESTS<textarea name="message" rows={3} placeholder="Tell us about any preferences or additions you would like to request" /></label>
    </div>
    <section className="communication-consent full-field" aria-labelledby="communication-heading">
      <div className="eyebrow" id="communication-heading">TERMS &amp; CONDITIONS</div>
      <label className="consent-option"><input type="checkbox" name="acceptTerms" checked={transactionalConsent} onChange={(e) => setTransactionalConsent(e.target.checked)} required /> <span><strong>I agree to the <a href="/terms" target="_blank" rel="noopener">Terms &amp; Conditions and Privacy Policy</a></strong><small>Including being contacted by email, phone/SMS or WhatsApp about this reservation request, payment and stay arrangements.</small></span></label>
    </section>
    <section className="stay-summary" aria-live="polite">
      <div className="stay-summary-heading"><span className="eyebrow">YOUR STAY AT A GLANCE</span><strong>{nights ? `${nights} night${nights === 1 ? "" : "s"}` : "Choose your dates"}</strong></div>
      <div className="stay-summary-grid">
        <div><span>ROOM CATEGORY</span><b>{selectedRoom?.name || "—"}</b></div>
        <div><span>OCCUPANCY</span><b>{adults} adults · {children} children</b></div>
        <div><span>GUESTS</span><b>{totalGuests} total</b></div>
        <div><span>ROOMS</span><b>{rooms}</b></div>
        <div><span>ARRIVAL</span><b>{checkIn || "Not selected"}</b></div>
        <div><span>DEPARTURE</span><b>{checkOut || "Not selected"}</b></div>
      </div>
      {quote?.available && quote.nights && <div className="price-breakdown" aria-label="Price breakdown">
        {quote.nights.length <= 7 ? quote.nights.map((n) => <div key={n.date}><span>{new Date(`${n.date}T00:00:00`).toLocaleDateString("en-IN", { weekday: "short", day: "numeric", month: "short" })}{n.rooms > 1 ? ` · ${n.rooms} rooms` : ""}</span><b>{money(Number(n.taxable), "INR")}</b></div>)
          : <div><span>{quote.night_count} nights · {rooms} room(s)</span><b>{money(Number(quote.taxable), "INR")}</b></div>}
        <div><span>GST</span><b>{money(Number(quote.tax), "INR")}</b></div>
      </div>}
      <div className="stay-total"><span>{quoteLoading ? "CHECKING PRICE…" : estimatedTotal == null ? "ROOM AMOUNT" : "TOTAL INCL. GST"}</span><strong>{estimatedTotal == null ? (quote && !quote.available ? "Not available" : "To be quoted") : money(estimatedTotal, "INR")}</strong></div>
      <p>{quoteError ? quoteError : quote && !quote.available ? (quote.message || `Only ${quote.available_quantity ?? 0} room(s) left in this category for these dates. Try other dates or another category.`) : estimatedTotal == null ? "Choose your dates to see live availability and the price for your stay." : "Live price for your dates, including GST. The hotel confirms availability and the final amount before any payment."}</p>
      {estimatedTotal != null && enabledOptions.length > 0 && <fieldset className="payment-choice" aria-label="How would you like to pay?">
        <legend className="eyebrow">HOW WOULD YOU LIKE TO PAY?</legend>
        {enabledOptions.map((o) => <label key={o} className="consent-option"><input type="radio" name="paymentOption" value={o} checked={paymentOption === o} onChange={() => setPaymentOption(o)} /> <span><strong>{o === "FULL" ? `Pay in full online · ${money(estimatedTotal, "INR")}` : o === "ADVANCE" ? `Pay ${options?.advance_percent ?? 30}% advance online · ${money(Number(options?.advance_amount || 0), "INR")}` : "Pay at the hotel"}</strong><small>{o === "FULL" ? "Secure online payment after the hotel approves your request." : o === "ADVANCE" ? `Secure your stay with an advance; the balance of ${money(estimatedTotal - Number(options?.advance_amount || 0), "INR")} is paid at the hotel.` : "No online payment. Settle your bill at check-in or check-out."}</small></span></label>)}
      </fieldset>}
    </section>
    {dateError && <p className="form-note form-error" role="alert">Departure must be after arrival.</p>}
    {turnstile.widget}
    <button className="dark-cta" type="submit" disabled={state === "sending" || dateError || !transactionalConsent}>{state === "sending" ? "SENDING…" : "SEND STAY ENQUIRY"} <span>↗</span></button>
    {message && state === "error" && <p className="form-note form-error" role="alert">{message}</p>}
    {showThanks && <ThankYouDialog title="Thank you for your request." message={`Your stay request has reached our team. This is not a confirmed booking yet: the hotel will review availability and confirm by email${paymentOption === "PAY_AT_HOTEL" ? "." : ", with a secure payment link."}`} reference={reference} onClose={() => setShowThanks(false)} />}
    <p className="form-note">Your enquiry includes the selected room category, dates, nights, occupancy and indicative room amount. A manager must approve the request before payment and confirmation.</p>
  </form>;
}
