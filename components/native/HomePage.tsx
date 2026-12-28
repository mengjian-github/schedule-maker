import home from "@/content/home.json";
import { HeroTool, Section, Points, Faq, Closing } from "@/components/Layout";
import { SiteHeader, SiteFooter } from "@/components/site/SiteChrome";
import { uiStringsFor } from "@/lib/ui-strings";
import { siteConfig } from "@/lib/site-config";
import ScheduleTool from "./ScheduleTool";
import type { ReactNode } from "react";

type Step = { title?: string; body?: string };
type TableCellRow = { cells?: string[] };
type Table = { caption?: string; columns?: string[]; rows?: TableCellRow[] };
type FigBlock = { day: string; label: string; time: string; kind: string; top: number; height: number };
type Figure = { ariaLabel: string; caption?: string; blocks: FigBlock[] };
type HomeSection = { id: string; title: string; body?: string; steps?: Step[]; items?: Step[]; table?: Table; midfigure?: Figure; midtable?: Table };
type FaqItem = { question: string; answer: string };

const FIG_DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri"];
const FIG_HOURS = ["7:00", "10:00", "13:00", "16:00", "19:00", "22:00"];

// Same kit table the guide and pricing pages use, so the measure and the
// rules come from the shared stylesheet.
function sectionTable(table?: Table): ReactNode {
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
              <tr key={i}>{(row.cells ?? []).map((cell, j) => <td key={j}>{cell}</td>)}</tr>
            ))}
          </tbody>
        </table>
      </div>
      {table.caption ? <figcaption>{table.caption}</figcaption> : null}
    </figure>
  );
}

// A week drawn in code, the way the tool draws its grid: fixed blocks first,
// a flagged overlap in the warning colour. Data comes from the section JSON.
function sectionFigure(figure?: Figure): ReactNode {
  if (!figure?.blocks?.length) return null;
  const dayIndex: Record<string, number> = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4 };
  return (
    <figure className="ss-figure">
      <div className="ss-weekfig" role="img" aria-label={figure.ariaLabel}>
        <div className="ss-weekfig-axis" aria-hidden="true">
          {FIG_HOURS.map((h) => <span key={h}>{h}</span>)}
        </div>
        <div className="ss-weekfig-grid" aria-hidden="true">
          {FIG_DAYS.map((d) => (
            <div key={d} className="ss-weekfig-day" data-day={d}>
              <span className="ss-weekfig-dayname">{d}</span>
              {figure.blocks.filter((b) => b.day === d).map((b, i) => (
                <div
                  key={b.label}
                  className={`ss-weekfig-block ss-weekfig-${b.kind}`}
                  style={{ top: `${b.top}%`, height: `${b.height}%` }}
                >
                  <>
                    <span className="ss-weekfig-label">{b.label}</span>
                    <span className="ss-weekfig-time">{b.time}</span>
                  </>
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
      {figure.caption ? <figcaption>{figure.caption}</figcaption> : null}
    </figure>
  );
}

const sections = home.sections as HomeSection[];
const sample = sections.find((section) => section.id === "start");
const faq = home.faq as FaqItem[];

function sectionChildren(section: HomeSection): ReactNode {
  const list = section.steps ?? section.items;
  if (!list) return sectionFigure(section.midfigure) ?? sectionTable(section.table);
  const mid = Math.min(2, list.length - 1);
  const points = (items: Step[]) => (
    <Points
      items={items.map((step) => ({ title: step.title, text: step.body, key: step.title }))}
      ordered={Boolean(section.steps)}
    />
  );
  return (
    <>
      {sectionTable(section.table)}
      {points(list.slice(0, mid))}
      {sectionFigure(section.midfigure)}
      {sectionTable(section.midtable)}
      {points(list.slice(mid))}
    </>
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
            {section.id === "export" ? (
              <a className="ss-quiet" href="#your-data">How your schedule data is handled</a>
            ) : null}
          </Section>
        ))}

        <Section id="questions" title="Common questions about Schedule Maker">
          <Faq items={faq.map((item) => ({ question: item.question, answer: item.answer, key: item.question }))} />
        </Section>

        <Closing
          id="start-now"
          title="Lay out this week in minutes"
          line={sample?.body}
          action={
            <>
              <a className="ss-button ss-button-primary" href="#tool">
                {home.ctas.find((c) => c.primary)?.label ?? "Build my weekly schedule"}
              </a>
              <a className="ss-quiet" href="/pricing/">
                {home.ctas.find((c) => !c.primary)?.label ?? "See what Sync adds"}
              </a>
              <a className="ss-quiet" href="/guides/free-schedule-builder/">
                How to build a weekly schedule free, step by step
              </a>
            </>
          }
        />
      </main>
      <SiteFooter />
    </>
  );
}
