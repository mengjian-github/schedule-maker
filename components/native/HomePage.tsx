import home from "@/content/home.json";
import { HeroTool, Section, Points, Faq, Closing } from "@/components/Layout";
import { SiteHeader, SiteFooter } from "@/components/site/SiteChrome";
import { uiStringsFor } from "@/lib/ui-strings";
import { siteConfig } from "@/lib/site-config";
import ScheduleTool from "./ScheduleTool";
import type { ReactNode } from "react";

type Step = { title?: string; body?: string };
type HomeSection = { id: string; title: string; body?: string; steps?: Step[]; items?: Step[] };
type FaqItem = { question: string; answer: string };

const sections = home.sections as HomeSection[];
const sample = sections.find((section) => section.id === "start");
const faq = home.faq as FaqItem[];

function sectionChildren(section: HomeSection): ReactNode {
  const list = section.steps ?? section.items;
  if (!list) return null;
  return (
    <Points
      items={list.map((step) => ({ title: step.title, text: step.body, key: step.title }))}
      ordered={Boolean(section.steps)}
    />
  );
}

export default function HomePage() {
  const strings = uiStringsFor(siteConfig.language).scheduleTool;
  return (
    <>
      <SiteHeader />
      <main id="main">
        <HeroTool title={home.h1}>
          <ScheduleTool strings={strings} />
        </HeroTool>

        <p className="ss-updated ss-container">
          Last updated <time dateTime={home.lastUpdated}>17 December 2026</time>
        </p>

        {sections.filter((section) => section !== sample).map((section, index) => (
          <Section
            key={section.id}
            id={section.id}
            title={section.title}
            lead={section.body}
            level={2}
            className={index === 0 ? "ss-home-lede" : undefined}
          >
            {sectionChildren(section)}
          </Section>
        ))}

        <Section id="questions" title="Questions about Schedule Maker">
          {sample && (
            <div id={sample.id}>
              <Faq items={[{
                question: sample.title,
                answer: <>{sample.body}{" "}<a className="ss-quiet" href="#tool">Open the schedule builder</a></>,
              }]} />
            </div>
          )}
          <Faq items={faq.map((item) => ({ question: item.question, answer: item.answer, key: item.question }))} />
        </Section>

        <Closing
          id="start-now"
          title="Lay out this week in minutes"
          line={home.heroText}
          action={
            <>
              <a className="ss-button ss-button-primary" href="#tool">
                {home.ctas.find((c) => c.primary)?.label ?? "Build my weekly schedule"}
              </a>
              <a className="ss-quiet" href="/pricing/">
                {home.ctas.find((c) => !c.primary)?.label ?? "See what Sync adds"}
              </a>
            </>
          }
        />
      </main>
      <SiteFooter />
    </>
  );
}
