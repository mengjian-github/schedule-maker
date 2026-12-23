"use client";

import { usePathname } from "next/navigation";
import { Header, Footer } from "@/components/Layout";
import { AccountArea } from "@/components/AccountArea";
import { siteConfig, type SiteConfig } from "@/lib/site-config";

type HeaderProps = {
  config?: SiteConfig;
  currentPath?: string;
};

function BrandLogo({ config }: { config: SiteConfig }) {
  if (config.brandLogo) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img className="brand-logo" src={config.brandLogo} alt="" />;
  }
  return (
    <svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true" focusable="false">
      <rect x="1" y="1" width="26" height="26" rx="6" fill="var(--accent)" />
      <rect x="5" y="6" width="5" height="4" rx="1" fill="var(--paper, #fff)" />
      <rect x="11.5" y="6" width="5" height="10" rx="1" fill="var(--paper, #fff)" opacity="0.9" />
      <rect x="18" y="6" width="5" height="7" rx="1" fill="var(--paper, #fff)" opacity="0.75" />
      <rect x="5" y="12" width="5" height="7" rx="1" fill="var(--paper, #fff)" opacity="0.75" />
      <rect x="18" y="15" width="5" height="7" rx="1" fill="var(--paper, #fff)" opacity="0.9" />
      <rect x="5" y="21" width="18" height="2.5" rx="1" fill="var(--paper, #fff)" opacity="0.5" />
    </svg>
  );
}

export function SiteHeader({ config = siteConfig, currentPath }: HeaderProps) {
  const pathname = usePathname();
  const path = currentPath ?? pathname;
  const isActive = (href: string) =>
    href === "/" ? path === "/" : path === href || path.startsWith(href.replace(/\/$/, "") + "/");

  return (
    <>
      <a className="ss-skip" href="#main">Skip to main content</a>
      <Header
        brand={
          <a className="ss-brand" href="/" aria-label={`${config.brandName} home`}>
            <BrandLogo config={config} />
            <span className="ss-brand-name">{config.brandName}</span>
          </a>
        }
      links={config.nav.map((item) => (
        <a
          key={item.href}
          className="ss-nav-link"
          href={item.href}
          aria-current={isActive(item.href) ? "page" : undefined}
        >
          {item.label}
        </a>
      ))}
      actions={<AccountArea />}
      />
    </>
  );
}

type FooterProps = {
  config?: SiteConfig;
};

export function SiteFooter({ config = siteConfig }: FooterProps) {
  return (
    <Footer
      smallprint={
        <>
          <p>
            © {new Date().getFullYear()} {config.brandName}. Free weekly schedules, built in your
            browser.
          </p>
          {config.footerNote ? <p>{config.footerNote}</p> : null}
        </>
      }
    >
      {config.footerGroups?.map((group) => (
        <div key={group.title}>
          <h2 className="ss-footer-title">{group.title}</h2>
          <ul className="ss-footer-links">
            {group.links.map((link) => (
              <li key={link.href}>
              <a className="ss-footer-link" href={link.href}>{link.label}</a>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </Footer>
  );
}
