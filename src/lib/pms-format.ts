/** Shared, client-safe PMS formatting helpers. */
export const inr = (n: number | string | null | undefined, digits = 2) =>
  new Intl.NumberFormat("en-IN", { style: "currency", currency: "INR", maximumFractionDigits: digits, minimumFractionDigits: digits === 0 ? 0 : 2 }).format(Number(n || 0));

export const PAYMENT_OPTION_LABEL: Record<string, string> = {
  FULL: "Full payment online",
  ADVANCE: "Advance online, balance at hotel",
  PAY_AT_HOTEL: "Pay at hotel",
};

export const SOURCE_LABEL: Record<string, string> = {
  WEBSITE: "Website", WALK_IN: "Walk-in", PHONE: "Phone", EMAIL: "Email", OTA: "OTA (manual)", CORPORATE: "Corporate", TRAVEL_AGENT: "Travel agent",
};

export type QuoteNight = { date: string; rate: number; rooms: number; extra: number; discount: number; taxable: number; tax_rate: number; tax: number };
export type Quote = {
  available: boolean; available_quantity?: number; reason?: string | null; message?: string;
  room_type?: string; night_count?: number; nights?: QuoteNight[];
  room_total?: number; discount?: number; taxable?: number; tax?: number; total?: number;
  payment_options?: { full: boolean; advance: boolean; pay_at_hotel: boolean; advance_percent: number; advance_amount: number };
};

export const fmtDate = (d: string, opts: Intl.DateTimeFormatOptions = { day: "numeric", month: "short", year: "numeric" }) =>
  new Date(`${d}T00:00:00`).toLocaleDateString("en-IN", opts);
