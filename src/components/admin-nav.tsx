"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

/** Sidebar links with the current section highlighted. */
export function AdminNav({ links }: { links: { label: string; href: string }[] }) {
  const path = usePathname() || "";
  const active = (href: string) => (href === "/admin" ? path === "/admin" : path === href || path.startsWith(`${href}/`));
  return <nav className="admin-nav">
    {links.map((l) => <Link key={l.href} href={l.href} className={active(l.href) ? "active" : undefined} aria-current={active(l.href) ? "page" : undefined}>{l.label}</Link>)}
  </nav>;
}
