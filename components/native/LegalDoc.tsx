import type { ReactNode } from "react";
import { Section } from "@/components/Layout";
import { SiteHeader, SiteFooter } from "@/components/site/SiteChrome";

type Item = { title?: string; body?: string };
type LegalSection = { id: string; title: string; body?: string; items?: Item[] };
export type LegalContent = {
  h1: string;
  heroText?: string;
  ctas?: { label: string; href: string; primary?: boolean }[];
  sections: LegalSection[];
};

/** Render the approved copy's inline `[text](href)` links as anchors. */
export function richText(text: string, keyBase: string): ReactNode[] {
  const parts: ReactNode[] = [];
  const re = /\[([^\]]+)\]\(([^)]+)\)/g;
  let last = 0;
  let m: RegExpExecArray | null;
  let i = 0;
  while ((m = re.exec(text))) {
    if (m.index > last) parts.push(text.slice(last, m.index));
    parts.push(
      <a key={`${keyBase}-l${i}`} href={m[2]}>
        {m[1]}
      </a>,
    );
    last = m.index + m[0].length;
    i += 1;
  }
  if (last < text.length) parts.push(text.slice(last));
  return parts;
}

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
            {content.heroText ? <p className="ss-body">{richText(content.heroText, "hero")}</p> : null}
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
                    <dd>{item.body ? richText(item.body, `${section.id}-${i}`) : null}</dd>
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
