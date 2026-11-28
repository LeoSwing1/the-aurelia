import Link from "next/link";
import { notFound } from "next/navigation";
import { requireStaffRole } from "@/lib/auth/require-role";
import { createAdminClient } from "@/lib/supabase/admin";
import { fmtDate, inr } from "@/lib/pms-format";
import { PrintButton } from "@/components/pms/pms-actions";

export const dynamic = "force-dynamic";
type Item = { id: string; description: string; quantity: number; unit_price: number; tax_rate: number; line_total: number; tax_amount: number; sac_code: string | null; service_date: string | null; category: string | null };

/** Indian amount in words (rupees and paise). */
function inWords(amount: number): string {
  const ones = ["", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine", "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen", "Seventeen", "Eighteen", "Nineteen"];
  const tens = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];
  const two = (n: number) => (n < 20 ? ones[n] : `${tens[Math.floor(n / 10)]}${n % 10 ? ` ${ones[n % 10]}` : ""}`);
  const three = (n: number) => `${n >= 100 ? `${ones[Math.floor(n / 100)]} Hundred${n % 100 ? " " : ""}` : ""}${n % 100 ? two(n % 100) : ""}`;
  const words = (n: number): string => {
    if (n === 0) return "Zero";
    const parts: string[] = []; const cr = Math.floor(n / 10000000); n %= 10000000; const la = Math.floor(n / 100000); n %= 100000; const th = Math.floor(n / 1000); n %= 1000;
    if (cr) parts.push(`${words(cr)} Crore`); if (la) parts.push(`${two(la)} Lakh`); if (th) parts.push(`${two(th)} Thousand`); if (n) parts.push(three(n));
    return parts.join(" ");
  };
  const rupees = Math.floor(Math.abs(amount)); const paise = Math.round((Math.abs(amount) - rupees) * 100);
  return `Rupees ${words(rupees)}${paise ? ` and ${two(paise)} Paise` : ""} Only`;
}

export default async function InvoicePage({ params }: { params: Promise<{ id: string }> }) {
  await requireStaffRole(["SUPER_ADMIN", "GENERAL_MANAGER", "RECEPTION", "FINANCE"]);
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const db = createAdminClient();
  const { data: inv } = await db.from("invoices").select("*,reservations(id,booking_reference,check_in,check_out,room_quantity,adults,children,guest_address,guests(full_name,email,phone),room_types(name))").eq("id", id).maybeSingle();
  if (!inv) notFound();
  const { data: items } = await db.from("invoice_items").select("*").eq("invoice_id", id).order("service_date").order("id");
  const res = Array.isArray(inv.reservations) ? inv.reservations[0] : inv.reservations;
  const guest = res ? (Array.isArray(res.guests) ? res.guests[0] : res.guests) : null;
  const room = res ? (Array.isArray(res.room_types) ? res.room_types[0] : res.room_types) : null;
  const h = (inv.hotel_snapshot || {}) as { legal_name?: string; gstin?: string; address?: string; state_name?: string; state_code?: string; phone?: string; email?: string };
  const rows = (items || []) as Item[];
  // Group tax by rate for the GST summary (CGST/SGST split for intra-state hotel accommodation).
  const byRate = new Map<number, { taxable: number; tax: number }>();
  for (const it of rows) if (Number(it.tax_amount) > 0) { const k = Number(it.tax_rate); const v = byRate.get(k) || { taxable: 0, tax: 0 }; v.taxable += Number(it.line_total); v.tax += Number(it.tax_amount); byRate.set(k, v); }

  return <div className="invoice-page">
    <div className="pms-row no-print" style={{ marginBottom: 18 }}><PrintButton />{res && <Link className="pms-btn secondary" href={`/admin/reservations/${res.id}`}>Back to folio</Link>}</div>
    <article className="invoice-sheet">
      <header className="inv-head">
        <div><div className="inv-brand">THE AURELIA<span>HOTEL &amp; RESORT</span></div>
          <p>{h.legal_name || "Legal business name: set in Rates & Taxes"}<br />{h.address || "Address: set in Rates & Taxes"}<br />{[h.phone, h.email].filter(Boolean).join(" · ")}</p>
          <p><b>GSTIN:</b> {h.gstin || "Not set"}{h.state_name ? ` · State: ${h.state_name}${h.state_code ? ` (${h.state_code})` : ""}` : ""}</p></div>
        <div className="inv-meta"><h1>Tax Invoice</h1>
          <table><tbody><tr><td>Invoice no.</td><td><b>{inv.invoice_number}</b></td></tr><tr><td>Date</td><td>{new Date(inv.issued_at).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" })}</td></tr><tr><td>Reservation</td><td>{res?.booking_reference}</td></tr><tr><td>Place of supply</td><td>{inv.place_of_supply || h.state_name || "—"}</td></tr></tbody></table></div>
      </header>
      <section className="inv-parties">
        <div><span>BILLED TO</span><b>{inv.billing_company || inv.guest_name}</b>{inv.billing_company && <>Guest: {inv.guest_name}<br /></>}{inv.billing_gstin && <>GSTIN: {inv.billing_gstin}<br /></>}{res?.guest_address && <>{res.guest_address}<br /></>}{guest?.phone}</div>
        <div><span>STAY</span><b>{room?.name} × {res?.room_quantity}</b>{res && <>{fmtDate(res.check_in)} → {fmtDate(res.check_out)}<br />{res.adults} adults · {res.children} children</>}</div>
      </section>
      <table className="inv-items"><thead><tr><th>#</th><th>Description</th><th>SAC</th><th className="num">Qty</th><th className="num">Rate</th><th className="num">Taxable value</th><th className="num">GST</th><th className="num">Amount</th></tr></thead><tbody>
        {rows.map((it, i) => <tr key={it.id}><td>{i + 1}</td><td>{it.description}{it.service_date && <small> · {fmtDate(it.service_date, { day: "numeric", month: "short" })}</small>}</td><td>{it.line_total < 0 ? "" : it.sac_code}</td><td className="num">{Number(it.quantity)}</td><td className="num">{inr(it.unit_price)}</td><td className="num">{inr(it.line_total)}</td><td className="num">{Number(it.tax_amount) ? `${inr(it.tax_amount)} (${Number(it.tax_rate)}%)` : "—"}</td><td className="num">{inr(Number(it.line_total) + Number(it.tax_amount))}</td></tr>)}
      </tbody></table>
      <div className="inv-bottom">
        <div><span className="inv-label">GST SUMMARY</span><table className="inv-gst"><thead><tr><th>Rate</th><th className="num">Taxable</th><th className="num">CGST</th><th className="num">SGST</th></tr></thead><tbody>
          {[...byRate.entries()].map(([rate, v]) => <tr key={rate}><td>{rate}%</td><td className="num">{inr(v.taxable)}</td><td className="num">{inr(v.tax / 2)} ({rate / 2}%)</td><td className="num">{inr(v.tax / 2)} ({rate / 2}%)</td></tr>)}
          {!byRate.size && <tr><td colSpan={4}>No GST charged.</td></tr>}
        </tbody></table><p className="inv-words">{inWords(Number(inv.total_amount))}</p></div>
        <table className="inv-totals"><tbody>
          <tr><td>Taxable value</td><td className="num">{inr(inv.subtotal)}</td></tr>
          <tr><td>CGST</td><td className="num">{inr(inv.cgst_amount)}</td></tr>
          <tr><td>SGST</td><td className="num">{inr(inv.sgst_amount)}</td></tr>
          <tr className="grand"><td>Invoice total</td><td className="num">{inr(inv.total_amount)}</td></tr>
          <tr><td>Paid</td><td className="num">{inr(inv.amount_paid)}</td></tr>
          <tr><td>Balance due</td><td className="num">{inr(inv.balance_due)}</td></tr>
        </tbody></table>
      </div>
      <footer className="inv-foot"><p>Hotel accommodation is an intra-state supply: GST is shown as CGST + SGST. This is a computer-generated invoice.</p><p className="inv-sign">For {h.legal_name || "The Aurelia Hotel & Resort"}<br /><br />Authorised signatory</p></footer>
    </article>
  </div>;
}
