import guide from "@/content/guides-free-schedule-builder.json";
import ScheduleTool from "./ScheduleTool";
import { Section, Cards, Faq } from "@/components/Layout";
import { SiteHeader, SiteFooter } from "@/components/site/SiteChrome";
import { inlineRich, paragraphs } from "@/lib/prose";
import { uiStringsFor } from "@/lib/ui-strings";
import { siteConfig } from "@/lib/site-config";
import type { ReactNode } from "react";

type Item = { title?: string; body?: string };
type GuideStep = { title?: string; body?: string };
type GuideSection = {
  id: string;
  title: string;
  body?: string;
  steps?: GuideStep[];
  items?: Item[];
  table?: GuideTable;
};
type GuideTable = {
  caption?: string;
  columns?: string[];
  rows?: { cells?: string[] }[];
};
type FaqItem = { question: string; answer: string };
type Cta = { label: string; href: string; primary?: boolean };

const sections = guide.sections as GuideSection[];
const faq = (guide.faq ?? []) as FaqItem[];
const ctas = (guide.ctas ?? []) as Cta[];
const route = siteConfig.routes.find((r) => r.path === "/guides/free-schedule-builder/");

function stepsList(steps?: GuideStep[]): ReactNode {
  if (!steps?.length) return null;
  return (
    <ol className="ss-steps">
      {steps.map((step, i) => (
        <li key={step.title ?? i}>
          <h3>{step.title}</h3>
          {step.body ? inlineRich(step.body) : null}
        </li>
      ))}
    </ol>
  );
}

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

function sectionTable(table?: GuideTable): ReactNode {
  if (!table?.columns?.length) return null;
  return (
    <figure className="ss-figure">
      <div className="ss-scroll">
        <table className="ss-table">
          <thead>
            <tr>{table.columns.map((col) => <th key={col} scope="col">{col}</th>)}</tr>
          </thead>
          <tbody>
            {(table.rows ?? []).map((row, i) => (
              <tr key={i}>{(row.cells ?? []).map((cell, j) => <td key={j}>{inlineRich(cell)}</td>)}</tr>
            ))}
          </tbody>
        </table>
      </div>
      {table.caption ? <figcaption>{table.caption}</figcaption> : null}
    </figure>
  );
}

// The worked-week example, drawn in code from the schedule engine's own
// block kinds: five fixed blocks on a week grid, with the clash the steps
// describe marked in the warning colour.
const workedWeek = [
  { day: "Mon", label: "Retail shift", time: "16:00–21:00", kind: "shift", top: 62, height: 34 },
  { day: "Tue", label: "Lecture", time: "9:30–11:00", kind: "class", top: 17, height: 11 },
  { day: "Wed", label: "Lab", time: "13:00–15:00", kind: "class", top: 41, height: 13 },
  { day: "Thu", label: "Lecture", time: "9:30–11:00", kind: "class", top: 17, height: 11 },
  { day: "Fri", label: "Retail shift", time: "16:00–21:00", kind: "shift", top: 62, height: 34 },
  { day: "Wed", label: "Gym (clash)", time: "14:00–15:00", kind: "clash", top: 47, height: 7 },
];
const workedHours = ["7:00", "10:00", "13:00", "16:00", "19:00", "22:00"];

function workedWeekFigure(): ReactNode {
  const dayIndex: Record<string, number> = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4 };
  return (
    <figure className="ss-figure">
      <div className="ss-weekfig" role="img" aria-label="Example weekly grid with a flagged overlap">
        <div className="ss-weekfig-axis" aria-hidden="true">
          {workedHours.map((h) => <span key={h}>{h}</span>)}
        </div>
        <div className="ss-weekfig-grid" aria-hidden="true">
          {["Mon", "Tue", "Wed", "Thu", "Fri"].map((d) => (
            <div key={d} className="ss-weekfig-day" data-day={d}>
              <span className="ss-weekfig-dayname">{d}</span>
              {workedWeek.filter((b) => b.day === d).map((b, i) => (
                <div
                  key={b.label}
                  className={`ss-weekfig-block ss-weekfig-${b.kind}`}
                  style={{ top: `${b.top}%`, height: `${b.height}%` }}
                >
                  {i === 0 || b.kind === "clash" ? (
                    <>
                      <span className="ss-weekfig-label">{b.label}</span>
                      <span className="ss-weekfig-time">{b.time}</span>
                    </>
                  ) : null}
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
      <figcaption>
        The worked week from the steps below, drawn the way the builder draws it: fixed
        commitments placed first, and a flexible gym block flagged in the warning colour
        where it runs into the lab.
      </figcaption>
    </figure>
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

        <section id="tool" className="ss-tool-section" aria-label="Schedule builder">
          <div className="ss-container">
            <ScheduleTool strings={uiStringsFor(siteConfig.language).scheduleTool} />
          </div>
        </section>

        {sections.map((section) => (
          <Section key={section.id} id={section.id} title={section.title}>
            {section.body ? paragraphs(section.body) : null}
            {section.id === "worked-week-example" ? workedWeekFigure() : null}
            {stepsList(section.steps)}
            {sectionTable(section.table)}
            {itemCards(section)}
            {section.id === "back-to-tool" ? (
              <p className="ss-cta-row">
                <a className="ss-button ss-button-primary" href="#tool">
                  Build my weekly schedule
                </a>
              </p>
            ) : null}
          </Section>
        ))}

        {faq.length ? (
          <Section id="faq" title="Questions about building a schedule free">
            <Faq items={faq.map((item) => ({ question: item.question, answer: item.answer, key: item.question }))} />
          </Section>
        ) : null}
      </main>
      <SiteFooter />
    </>
  );
}
