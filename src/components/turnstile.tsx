"use client";
import { useCallback, useEffect, useRef } from "react";

type TurnstileApi = {
  render: (el: HTMLElement, options: Record<string, unknown>) => string;
  reset: (id?: string) => void;
  remove: (id?: string) => void;
};
declare global { interface Window { turnstile?: TurnstileApi } }

const SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY || "";
const SCRIPT_SRC = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
let scriptPromise: Promise<void> | null = null;

function loadScript(): Promise<void> {
  if (window.turnstile) return Promise.resolve();
  if (!scriptPromise) {
    scriptPromise = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = SCRIPT_SRC; s.async = true; s.defer = true;
      s.onload = () => resolve();
      s.onerror = () => { scriptPromise = null; reject(new Error("Security check could not load.")); };
      document.head.appendChild(s);
    });
  }
  return scriptPromise;
}

/**
 * Invisible Cloudflare Turnstile ("interaction-only": shown only if Cloudflare needs the visitor to click).
 * The script is loaded only after the visitor starts using the form, so page speed is unaffected.
 * Without NEXT_PUBLIC_TURNSTILE_SITE_KEY it renders nothing and getToken() resolves to null.
 */
export function useTurnstile(action: "booking" | "enquiry") {
  const container = useRef<HTMLDivElement | null>(null);
  const widgetId = useRef<string | null>(null);
  const token = useRef<string | null>(null);
  const waiters = useRef<((t: string | null) => void)[]>([]);
  const started = useRef(false);
  const loadFailed = useRef(false);

  const settle = (t: string | null) => { token.current = t; const w = waiters.current; waiters.current = []; w.forEach((fn) => fn(t)); };

  const start = useCallback(() => {
    if (!SITE_KEY || started.current || !container.current) return;
    started.current = true;
    loadScript().then(() => {
      if (!container.current || !window.turnstile || widgetId.current) return;
      widgetId.current = window.turnstile.render(container.current, {
        sitekey: SITE_KEY, action, appearance: "interaction-only", "refresh-expired": "auto",
        callback: (t: string) => settle(t),
        "expired-callback": () => { token.current = null; },
        "error-callback": () => { settle(null); return true; },
      });
    }).catch(() => { loadFailed.current = true; started.current = false; settle(null); });
  }, [action]);

  useEffect(() => {
    const form = container.current?.closest("form");
    if (!SITE_KEY || !form) return;
    const onIntent = () => start();
    form.addEventListener("focusin", onIntent, { once: true });
    form.addEventListener("pointerdown", onIntent, { once: true });
    return () => {
      form.removeEventListener("focusin", onIntent);
      form.removeEventListener("pointerdown", onIntent);
      if (widgetId.current && window.turnstile) window.turnstile.remove(widgetId.current);
      widgetId.current = null; started.current = false;
    };
  }, [start]);

  /** Resolves with a fresh token, or null when Turnstile is not configured. Waits up to 20 s for a challenge. */
  const getToken = useCallback(async (): Promise<string | null> => {
    if (!SITE_KEY) return null;
    if (token.current) return token.current;
    start();
    return new Promise((resolve) => {
      const timer = setTimeout(() => resolve(null), 20000);
      waiters.current.push((t) => { clearTimeout(timer); resolve(t); });
    });
  }, [start]);

  /** Tokens are single use: reset after every submission. */
  const reset = useCallback(() => {
    token.current = null;
    if (widgetId.current && window.turnstile) window.turnstile.reset(widgetId.current);
  }, []);

  /** Message to show when no token could be obtained. */
  const failureMessage = () => loadFailed.current
    ? "The security check could not load. Please turn off ad-blockers for this site or try another browser, or call the hotel to book."
    : "Please complete the security check below and try again.";

  const widget = SITE_KEY ? <div ref={container} className="turnstile-slot" /> : null;
  return { widget, getToken, reset, failureMessage, enabled: Boolean(SITE_KEY) };
}
