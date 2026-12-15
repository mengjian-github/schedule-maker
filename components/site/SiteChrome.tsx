import { Header, Footer } from "@/components/Layout";
import { siteConfig } from "@/lib/site-config";
import { AccountArea } from "@/components/AccountArea";
import { SiteNavLink } from "./SiteNav";

/** The brand mark: three time strips of the week grid, drawn in code, in the design's colours. */
function BrandMark() {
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

export function SiteHeader() {
  return (
    <Header
      brand={
        <a className="ss-brand" href="/" aria-label={`${siteConfig.brandName} home`}>
          <BrandMark />
          <span className="ss-brand-name">{siteConfig.brandName}</span>
        </a>
      }
      links={siteConfig.nav.map((item) => (
        <SiteNavLink key={item.href} href={item.href} label={item.label} />
      ))}
      actions={<AccountArea pricingHref="/pricing/" />}
    />
  );
}

export function SiteFooter() {
  return (
    <Footer
      smallprint={
        <>
          <p>© {new Date().getFullYear()} {siteConfig.brandName}. Free weekly schedules, built in your browser.</p>
          {siteConfig.footerNote ? <p>{siteConfig.footerNote}</p> : null}
        </>
      }
    >
      {siteConfig.footerGroups?.map((group) => (
        <div key={group.title}>
          <h2 className="ss-footer-title">{group.title}</h2>
          <ul className="ss-footer-links">
            {group.links.map((link) => (
              <li key={link.href}>
                <SiteNavLink href={link.href} label={link.label} />
              </li>
            ))}
          </ul>
        </div>
      ))}
    </Footer>
  );
}
