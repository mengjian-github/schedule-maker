"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

/** One nav link; the client side is only here so the current page gets aria-current. */
export function SiteNavLink({ href, label, className }: { href: string; label: string; className?: string }) {
  const pathname = usePathname() || "/";
  const current = pathname === href || (href !== "/" && pathname.startsWith(href));
  return (
    <Link href={href} className={className} aria-current={current ? "page" : undefined}>
      {label}
    </Link>
  );
}
