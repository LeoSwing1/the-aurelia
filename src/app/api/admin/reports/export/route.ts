import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { apiError, ROLES, staffApi } from "@/lib/pms-server";

type Day = { date: string; inventory: number; rooms_sold: number; occupancy_percent: number; room_revenue: number; room_tax: number; other_revenue: number; adr: number; revpar: number; arrivals: number; departures: number; in_house: number; no_shows: number; collections: Record<string, number> };

/** Daily PMS report as CSV (opens in Excel / Google Sheets). */
export async function GET(request: NextRequest) {
  const auth = await staffApi(ROLES.reports);
  if (!auth.ok) return auth.response;
  try {
    const q = z.object({ from: z.iso.date(), to: z.iso.date() }).parse(Object.fromEntries(request.nextUrl.searchParams));
    const { data, error } = await auth.db.rpc("pms_report", { p_from: q.from, p_to: q.to });
    if (error) throw error;
    const methods = ["CASH", "CARD", "UPI", "BANK_TRANSFER", "RAZORPAY", "OTHER"];
    const head = ["Date", "Rooms available", "Rooms sold", "Occupancy %", "Room revenue", "Room GST", "Other revenue", "ADR", "RevPAR", "Arrivals", "Departures", "In-house", "No-shows", ...methods.map((m) => `Collected ${m}`)];
    const lines = (data.days as Day[]).map((d) => [d.date, d.inventory, d.rooms_sold, d.occupancy_percent, d.room_revenue, d.room_tax, d.other_revenue, d.adr, d.revpar, d.arrivals, d.departures, d.in_house, d.no_shows, ...methods.map((m) => d.collections?.[m] ?? 0)].join(","));
    const csv = [head.join(","), ...lines].join("\n");
    return new NextResponse(csv, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="aurelia-report-${q.from}-to-${q.to}.csv"` } });
  } catch (e) { return apiError(e, "Report could not be exported."); }
}
