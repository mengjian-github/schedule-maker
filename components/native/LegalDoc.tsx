import type { ReactNode } from "react";
import { Section, inline } from "@/components/Layout";
import { SiteHeader, SiteFooter } from "@/components/site/SiteChrome";

type Item = { title?: string; body?: string };
type LegalSection = { id: string; title: string; body?: string; items?: Item[] };
export type LegalContent = {
  h1: string;
  heroText?: string;
  ctas?: { label: string; href: string; primary?: boolean }[];
  sections: LegalSection[];
};

export default function LegalDoc({
  content,
  h2,
}: {
  content: LegalContent;
  h2?: string;
}) {
  const cta = content.ctas?.find((c) => c.primary) ?? content.ctas?.[0];
  return (
    <>
      <SiteHeader />
      <main id="main">
        <div className="ss-page-head">
          <div className="ss-container">
            <h1>{content.h1}</h1>
            {content.heroText ? <p className="ss-body">{inline(content.heroText)}</p> : null}
            <p className="ss-body">Email: <a href="mailto:hello@schedule-maker.com">hello@schedule-maker.com</a></p>
            {cta ? (
              <p className="ss-cta-row">
                <a className={cta.primary ? "ss-button ss-button-primary" : "ss-button"} href={cta.href}>
                  {cta.label}
                </a>
              </p>
            ) : null}
          </div>
        </div>
        {content.sections.map((section) => (
          <Section key={section.id} id={section.id} title={section.title} lead={section.body} level={2} className="ss-legal-section">
            {section.items?.length ? (
              <dl className="ss-legal-list">
                {section.items.map((item, i) => (
                  <div key={item.title ?? i} className="ss-legal-item">
                    <dt>{item.title}</dt>
                    <dd>{item.body ? inline(item.body) : null}</dd>
                  </div>
                ))}
              </dl>
            ) : null}
          </Section>
        ))}
      </main>
      <SiteFooter />
    </>
  );
}
