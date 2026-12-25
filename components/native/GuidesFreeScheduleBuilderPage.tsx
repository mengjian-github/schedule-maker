import guide from "@/content/guides-free-schedule-builder.json";
import { Section, Cards, Faq } from "@/components/Layout";
import { SiteHeader, SiteFooter } from "@/components/site/SiteChrome";
import { inlineRich, paragraphs } from "@/lib/prose";
import { siteConfig } from "@/lib/site-config";
import type { ReactNode } from "react";

type Item = { title?: string; body?: string };
type GuideSection = { id: string; title: string; body?: string; items?: Item[] };
type FaqItem = { question: string; answer: string };
type Cta = { label: string; href: string; primary?: boolean };

const sections = guide.sections as GuideSection[];
const faq = (guide.faq ?? []) as FaqItem[];
const ctas = (guide.ctas ?? []) as Cta[];
const route = siteConfig.routes.find((r) => r.path === "/guides/free-schedule-builder/");

function itemCards(section: GuideSection): ReactNode {
  const items = section.items ?? [];
  if (!items.length) return null;
  return (
    <Cards>
      {items.map((item) => (
        <article key={item.title} className="ss-plan">
          <h3>{item.title}</h3>
          {item.body ? paragraphs(item.body) : null}
        </article>
      ))}
    </Cards>
  );
}

export default function GuidesFreeScheduleBuilderPage() {
  const primary = ctas.find((c) => c.primary) ?? ctas[0];
  return (
    <>
      <SiteHeader />
      <main id="main">
        <div className="ss-page-head">
          <div className="ss-container">
            <h1 className="text-display">{guide.h1}</h1>
            <p className="ss-body">{inlineRich(guide.heroText)}</p>
            {primary ? (
              <p className="ss-cta-row">
                <a className="ss-button ss-button-primary" href={primary.href}>
                  {primary.label}
                </a>
              </p>
            ) : null}
            {route?.lastModified ? (
              <p className="ss-small">
                Last updated <time dateTime={route.lastModified}>{route.lastModified}</time>
              </p>
            ) : null}
          </div>
        </div>

        {sections.map((section) => (
          <Section key={section.id} id={section.id} title={section.title}>
            {section.body ? paragraphs(section.body) : null}
            {itemCards(section)}
          </Section>
        ))}

        {faq.length ? (
          <Section id="faq" title="Questions about building a schedule free">
            <Faq items={faq.map((item) => ({ question: item.question, answer: paragraphs(item.answer), key: item.question }))} />
          </Section>
        ) : null}
      </main>
      <SiteFooter />
    </>
  );
}
