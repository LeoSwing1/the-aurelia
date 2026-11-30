"use client";
import { useEffect, useState } from "react";

const TZ = "Asia/Kolkata";
const timeFmt = new Intl.DateTimeFormat("en-IN", { timeZone: TZ, hour: "2-digit", minute: "2-digit", second: "2-digit", hour12: true });
const dateFmt = new Intl.DateTimeFormat("en-IN", { timeZone: TZ, weekday: "long", day: "numeric", month: "long", year: "numeric" });
const hmFmt = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hour12: false });

/** Minutes since IST midnight for a Date. */
function istMinutes(d: Date) {
  const [h, m] = hmFmt.format(d).split(":").map(Number);
  return h * 60 + m;
}
function toMinutes(hhmm: string) {
  const [h, m] = hhmm.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
}
function label(hhmm: string) {
  const mins = toMinutes(hhmm);
  const h = Math.floor(mins / 60), m = mins % 60;
  return `${((h + 11) % 12) + 1}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
}
function countdown(target: number, now: number) {
  const diff = target - now;
  if (diff <= 0) return "passed";
  const h = Math.floor(diff / 60), m = diff % 60;
  return `in ${h ? `${h}h ` : ""}${m}m`;
}

export type DeskTiming = { label: string; time: string };

/** Live IST clock with today's hotel timings and how long until each one. */
export function DeskClock({ initial, timings }: { initial: string; timings: DeskTiming[] }) {
  const [now, setNow] = useState<Date | null>(null);
  useEffect(() => {
    setNow(new Date());
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);
  const current = now ?? new Date(initial);
  const minutes = istMinutes(current);
  return <div className="desk-clock">
    <div className="desk-clock-time" suppressHydrationWarning>{timeFmt.format(current).toUpperCase()}</div>
    <div className="desk-clock-date" suppressHydrationWarning>{dateFmt.format(current)} · IST</div>
    <ul className="desk-timings">
      {timings.map((t) => {
        const left = countdown(toMinutes(t.time), minutes);
        return <li key={t.label} className={left === "passed" ? "is-past" : ""}>
          <span>{t.label}</span><b>{label(t.time)}</b><small suppressHydrationWarning>{now ? left : ""}</small>
        </li>;
      })}
    </ul>
  </div>;
}
