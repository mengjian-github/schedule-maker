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

const WEEKLY_EXAMPLE: { day: string; rows: { time: string; label: string }[] }[] = [
  { day: "Mon", rows: [{ time: "09:00–10:30", label: "Writing" }, { time: "10:30–11:00", label: "Break" }, { time: "16:00–17:00", label: "Gym" }] },
  { day: "Tue", rows: [{ time: "09:00–09:50", label: "Economics" }, { time: "13:00–14:30", label: "Reading" }, { time: "19:00–20:00", label: "Team meeting" }] },
  { day: "Wed", rows: [{ time: "09:00–09:50", label: "Economics" }, { time: "13:00–15:50", label: "Chemistry lab" }, { time: "16:00–21:00", label: "Shift" }] },
  { day: "Thu", rows: [{ time: "10:00–11:30", label: "Study block" }, { time: "14:00–15:00", label: "Office hours" }] },
  { day: "Fri", rows: [{ time: "09:00–09:50", label: "Economics" }, { time: "11:00–12:00", label: "Review" }] },
];

function WeeklyExampleGrid() {
  return (
    <div className="ss-weekly-example">
      <p className="ss-example-note">
        <strong>Example, not a button.</strong> This is a sample week, laid out Monday to Friday the way
        Schedule Maker draws your own. To place these blocks — or your own classes, meetings and shifts —
        use the schedule tool at the top of the page: <a href="#tool">open the weekly schedule builder</a>.
      </p>
      <table>
        <caption className="ss-small">A sample week: fixed classes and meetings, plus repeating routines.</caption>
        <thead>
          <tr>
            <th scope="col">Day</th>
            <th scope="col">Scheduled blocks</th>
          </tr>
        </thead>
        <tbody>
          {WEEKLY_EXAMPLE.map((day) => (
            <tr key={day.day}>
              <th scope="row">{day.day}</th>
              <td>
                <ul>
                  {day.rows.map((row) => (
                    <li key={row.label}>
                      <strong>{row.label}</strong> · {row.time}
                    </li>
                  ))}
                </ul>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <p>
        Economics appears on Monday, Wednesday and Friday as a fixed, weekly block; Break and the gym are
        routines that repeat every week; the Thursday study block is a one-off. Mixing them on one grid is
        what makes a calendar-style schedule easy to read at a glance.
      </p>
    </div>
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
            {section.id === "how-it-works" ? (
              <p className="ss-example-note">
                <strong>Example, not a button.</strong> Sentences above such as “Add Break on Monday from 10:30 to
                11:00” describe sample entries. To add that break for real, use the “Add Break on Monday,
                10:30–11:00” button in the schedule tool at the top of this page.
              </p>
            ) : null}
            {section.id === "export" ? (
              <a className="ss-quiet" href="#your-data">How your schedule data is handled</a>
            ) : null}
            {section.id === "weekly-example" ? <WeeklyExampleGrid /> : null}
          </Section>
        ))}

        <Section id="questions" title="Common questions about Schedule Maker">
          <Faq items={faq.map((item) => ({ question: item.question, answer: item.answer, key: item.question }))} />
        </Section>

        <p className="ss-small ss-home-updated">
          Last updated <time dateTime={home.lastUpdated}>{home.lastUpdated}</time>
        </p>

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
