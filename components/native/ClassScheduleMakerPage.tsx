import content from "@/content/class-schedule-maker.json";
import { HeroTool, Section, Points, Faq, Closing, inline } from "@/components/Layout";
import { SiteHeader, SiteFooter } from "@/components/site/SiteChrome";
import { uiStringsFor } from "@/lib/ui-strings";
import { siteConfig } from "@/lib/site-config";
import ScheduleTool from "./ScheduleTool";
import type { ReactNode } from "react";

type Step = { title?: string; body?: string };
type Cta = { label?: string; href?: string; primary?: boolean };
type PageSection = { id: string; title: string; body?: string; steps?: Step[]; items?: Step[] };
type FaqItem = { question: string; answer: string };

const sections = content.sections as PageSection[];
const faq = content.faq as FaqItem[];
const ctas = content.ctas as Cta[];

function sectionChildren(section: PageSection): ReactNode {
  const list = section.steps ?? section.items;
  if (!list) return null;
  return (
    <Points
      items={list.map((step) => ({ title: step.title, text: step.body, key: step.title }))}
      ordered={Boolean(section.steps)}
    />
  );
}

export default function ClassScheduleMakerPage() {
  const strings = uiStringsFor(siteConfig.language).scheduleTool;
  return (
    <>
      <SiteHeader />
      <main id="main">
        <HeroTool id="tool" title={content.h1} intro={content.heroText}>
          <ScheduleTool strings={strings} />
        </HeroTool>

        {sections
          .filter((section) => section.id !== "back-to-tool")
          .map((section) => (
            <Section key={section.id} id={section.id} title={section.title} lead={section.body} level={2}>
              {sectionChildren(section)}
            </Section>
          ))}

        <Section id="questions" title="Questions about the class schedule maker">
          <Faq items={faq.map((item) => ({ question: item.question, answer: item.answer, key: item.question }))} />
        </Section>

        <Closing
          id="start-now"
          title={content.sections.find((s) => s.id === "back-to-tool")?.title ?? "Make yours now"}
          line={content.sections.find((s) => s.id === "back-to-tool")?.body ?? ""}
          action={
            <>
              <a className="ss-button ss-button-primary" href="#tool">
                {ctas.find((c) => c.primary)?.label ?? "Make my class schedule"}
              </a>
              <a className="ss-quiet" href="/pricing/">
                See what the optional Sync plan adds
              </a>
            </>
          }
        />
      </main>
      <SiteFooter />
    </>
  );
}
