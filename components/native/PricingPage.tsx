"use client";

import pricing from "@/content/pricing.json";
import { Section, Faq } from "@/components/Layout";
import { SiteHeader, SiteFooter } from "@/components/site/SiteChrome";
import { inline } from "@/components/Layout";
import { useEffect, useState } from "react";

type Item = { title?: string; body?: string };
type PricingSection = {
  id: string;
  title: string;
  body?: string;
  items?: Item[];
  table?: {
    caption: string;
    columns: string[];
    rows: { cells: string[] }[];
    lastCheckedAt?: string;
  };
};
type Cta = {
  label: string;
  href: string;
  primary?: boolean;
  action?: string;
  product?: string;
  provider?: string;
};

const sections = pricing.sections as PricingSection[];
const faqItems = (sections.find((s) => s.id === "faq")?.items ?? []) as Item[];
const comparison = sections.find((s) => s.id === "comparison");

/** The small truthful line under each price: refunds stated plainly, and a real
 * count of schedules created in the last 7 days from this site's own event
 * record. A true 0 is shown as 0 — never padded, never a growing counter. */
function TrustLine(): React.ReactElement {
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    fetch("/api/_site/stats")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => setCount(typeof d?.schedules_last_7_days === "number" ? d.schedules_last_7_days : 0))
      .catch(() => setCount(0));
  }, []);
  return (
    <p className="ss-plan-trust ss-small">
      {count === null
        ? "Schedules created in the last 7 days: counted from real usage on this site."
        : `${count} schedules created in the last 7 days — results shown here come from real usage.`}
    </p>
  );
}

function SyncCard({
  product,
  title,
  price,
  note,
  save,
  featured,
  label,
}: {
  product: string;
  title: string;
  price: string;
  note: string;
  save?: string;
  featured?: boolean;
  label: string;
}) {
  return (
    <article className={`ss-plan-card${featured ? " ss-plan-card-featured" : ""}`}>
      <h3 className="ss-plan-name">{title}</h3>
      <p className="ss-plan-price">
        {price}
        {save ? <span className="ss-plan-save"> {save}</span> : null}
      </p>
      <p className="ss-plan-note">{note}</p>
      <ul className="ss-plan-list">
        <li>Your week follows you to every device</li>
        <li>Automatic cloud backup of every schedule</li>
        <li>Up to 10 synced devices</li>
        <li>30 days of backup history</li>
      </ul>
      <p className="ss-plan-soon" aria-live="polite">
        {label} — not open for purchase yet
      </p>
      <p className="ss-plan-terms">{product === "sync-annual" ? "$36/year" : "$4/month"} — cancel anytime · <a href="/refund/">refund terms</a></p>
      <p className="ss-plan-trust ss-small">Sync is an upgrade, not a paywall — every schedule you build now stays free and saved on your own device.</p>
    </article>
  );
}

export default function PricingPage() {
  const [period, setPeriod] = useState<"month" | "year">("month");
  useEffect(() => {
    document.documentElement.dataset.billing = period;
  }, [period]);

  return (
    <>
      <SiteHeader />
      <main id="main">
        <div className="ss-page-head">
          <div className="ss-container">
            <h1 className="text-display">{pricing.h1}</h1>
            <p className="ss-body">{inline(pricing.heroText)}</p>
          </div>
        </div>

        <Section id="plans" title="Free or Sync" lead="Everything the editor does is free on every device you plan on. Sync adds the account, the cloud backup and the other screens.">
          <div className="ss-billing-toggle" role="group" aria-label="Billing period">
            <button
              type="button"
              className={`ss-toggle-option${period === "month" ? " ss-toggle-active" : ""}`}
              aria-pressed={period === "month"}
              onClick={() => setPeriod("month")}
            >
              Monthly
            </button>
            <button
              type="button"
              className={`ss-toggle-option${period === "year" ? " ss-toggle-active" : ""}`}
              aria-pressed={period === "year"}
              onClick={() => setPeriod("year")}
            >
              Yearly <span className="ss-toggle-hint">save 25%</span>
            </button>
          </div>
          <div className="ss-plan-grid" data-billing={period}>
            <article className="ss-plan-card">
              <h3 className="ss-plan-name">Free</h3>
              <p className="ss-plan-price">$0</p>
              <p className="ss-plan-note">For planning on one device</p>
              <ul className="ss-plan-list">
                <li>Full offline editor, no account</li>
                <li>Any number of local schedules</li>
                <li>No watermark</li>
                <li>Templates, undo, print, PNG and ICS export</li>
              </ul>
              <a className="ss-button ss-plan-button ss-button-block" href="/">
                Build my schedule free
              </a>
              <p className="ss-plan-terms">No sign-up, nothing to cancel · <a href="/refund/">refund terms</a></p>
              <TrustLine />
            </article>
            {period === "month" ? (
              <SyncCard
                product="sync"
                title="Sync — monthly"
                price="$4"
                note="per month"
                featured
                label="Sync my schedule"
              />
            ) : (
              <SyncCard
                product="sync-annual"
                title="Sync — yearly"
                price="$3"
                note="per month · billed $36 yearly"
                save="save 25%"
                featured
                label="Sync my schedule yearly"
              />
            )}
            <noscript>
              <div className="ss-plan-grid">
                <SyncCard product="sync" title="Sync — monthly" price="$4" note="per month" label="Sync my schedule" />
                <SyncCard
                  product="sync-annual"
                  title="Sync — yearly"
                  price="$3"
                  note="per month · billed $36 yearly"
                  save="save 25%"
                  label="Sync my schedule yearly"
                />
              </div>
            </noscript>
          </div>
            <p className="ss-cta-row">
              <a className="ss-button" href="/">
                {pricing.ctas.find((c) => !c.primary)?.label ?? "Build my schedule free"}
              </a>
            </p>

        </Section>

        {comparison && comparison.table ? (
          <Section id="comparison" title={comparison.title} lead={comparison.body}>
            <div className="ss-scroll">
              <table className="ss-table">
                <caption>{comparison.table.caption}</caption>
                <thead>
                  <tr>
                    {comparison.table.columns.map((c) => (
                      <th key={c} scope="col">
                        {c}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {comparison.table.rows.map((row, i) => (
                    <tr key={i}>
                      {row.cells.map((cell, j) => (
                        <td key={j} data-column={comparison.table?.columns[j]}>{cell}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {comparison.table.lastCheckedAt ? (
              <p className="ss-small">
                Checked <time dateTime={comparison.table.lastCheckedAt}>{comparison.table.lastCheckedAt}</time>
              </p>
            ) : null}
          </Section>
        ) : null}

        <Section id="faq" title="Billing and cancellation">
          <Faq items={faqItems.map((item) => ({ question: item.title ?? "", answer: item.body ?? "", key: item.title }))} />
        </Section>

        {sections
          .filter((s) => s.id === "trust")
          .map((s) => (
            <Section key={s.id} id={s.id} title={s.title}>
              <p className="ss-body">{s.body ? inline(s.body) : null}</p>
            </Section>
          ))}
      </main>
      <SiteFooter />
    </>
  );
}
