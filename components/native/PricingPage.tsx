"use client";

import pricing from "@/content/pricing.json";
import { Section, Faq } from "@/components/Layout";
import { SiteHeader, SiteFooter } from "@/components/site/SiteChrome";
import { inlineRich, paragraphs } from "@/lib/prose";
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
  href: string;
  primary?: boolean;
  action?: string;
  product?: string;
  provider?: string;
};

const sections = pricing.sections as PricingSection[];
const faqItems = (sections.find((s) => s.id === "faq")?.items ?? []) as Item[];
const comparison = sections.find((s) => s.id === "comparison");

type ScheduleCount = number | "loading" | "unavailable";

function useScheduleCount(): ScheduleCount {
  // Static HTML must not promise a pending request when scripts are disabled.
  const [count, setCount] = useState<ScheduleCount>("unavailable");
  useEffect(() => {
    setCount("loading");
    const controller = new AbortController();
    let active = true;
    const timeout = window.setTimeout(() => controller.abort(), 10000);
    fetch("/api/_site/stats", { signal: controller.signal, cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) return "unavailable";
        const data = await response.json();
        const value = data?.schedules_last_7_days;
        return !data?.error && Number.isSafeInteger(value) && value >= 0 ? value : "unavailable";
      })
      .then((value) => { if (active) setCount(value); })
      .catch(() => { if (active) setCount("unavailable"); })
      .finally(() => window.clearTimeout(timeout));
    return () => {
      active = false;
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, []);
  return count;
}

function TrustLine({ count }: { count: ScheduleCount }) {
  return (
    <p className="ss-plan-trust ss-small">
      {typeof count === "number"
        ? `${count} ${count === 1 ? "schedule" : "schedules"} created on this site in the last 7 days.`
        : `Schedules created in the last 7 days: ${count === "loading" ? "loading…" : "count unavailable."}`}
    </p>
  );
}

function SyncCard({
  product,
  tierId,
  title,
  price,
  note,
  save,
  featured,
  count,
}: {
  product: string;
  tierId: string;
  title: string;
  price: string;
  note: string;
  save?: string;
  featured?: boolean;
  count: ScheduleCount;
}) {
  return (
    <article className={`ss-plan-card${featured ? " ss-plan-card-featured" : ""}`}>
      <h3 className="ss-plan-name">{title}</h3>
      <p className="ss-plan-price">
        {price}
        {save ? <span className="ss-plan-save"> {save}</span> : null}
      </p>
      <TrustLine count={count} />
      <p className="ss-plan-note">{note} · auto-renews</p>
      <p className="ss-plan-terms">{product === "sync-annual" ? "$36/year" : "$4/month"} — cancel anytime · <a href="/refund/">Cancellation and refund terms</a></p>
      <ul className="ss-plan-list">
        <li>Access your week across synced devices</li>
        <li>Automatic cloud backup of every schedule</li>
        <li>Up to 10 synced devices</li>
        <li>30 days of backup history</li>
      </ul>
      {product ? (
        <a
          className="ss-plan-cta ss-plan-cta-primary"
          href={`/api/pay/checkout?plan=${tierId}&billing=${product === "sync-annual" ? "yearly" : "monthly"}`}
          data-shipsite-checkout=""
          data-product={tierId}
        >
          Start {title}
        </a>
      ) : (
        <p className="ss-plan-soon" aria-live="polite">
          Planned subscription
        </p>
      )}
      <p className="ss-plan-trust ss-small">Cancel before the next renewal through the billing portal in your account. Your local schedules stay free.</p>
    </article>
  );
}

export default function PricingPage() {
  const count = useScheduleCount();
  const [period, setPeriod] = useState<"month" | "year">("month");
  useEffect(() => {
    document.documentElement.dataset.billing = period;
  }, [period]);

  const yearlyCard = (
    <SyncCard
      product="sync-annual"
      tierId="sync-annual"
      title="Sync — yearly"
      price="$36"
      note="per year · equivalent to $3/month"
      save="save 25%"
      featured
      count={count}
    />
  );

  return (
    <>
      <SiteHeader />
      <main id="main">
        <div className="ss-page-head">
          <div className="ss-container">
            <h1 className="text-display">{pricing.h1}</h1>
            <p className="ss-body">{inlineRich(pricing.heroText)}</p>
            <p className="ss-small">
              Last updated <time dateTime={pricing.lastUpdated}>{pricing.lastUpdated}</time>
            </p>
          </div>
        </div>

        <Section id="plans" title="Free or Sync" lead="Free saves schedules on this device. Sync adds automatic cloud backup and access across devices.">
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
              <TrustLine count={count} />
              <p className="ss-plan-note">For planning on one device</p>
              <p className="ss-plan-terms">No sign-up, nothing to cancel · <a href="/refund/">Cancellation and refund terms</a></p>
              <ul className="ss-plan-list">
                <li>Full offline editor, no account</li>
                <li>Any number of local schedules</li>
                <li>No watermark</li>
                <li>Templates, undo, print, PNG and ICS export</li>
              </ul>
              <a className="ss-button ss-plan-button ss-button-block" href="/">
                Build my schedule free
              </a>
            </article>
            {period === "month" ? (
              <>
                <SyncCard
                  product="sync"
                  tierId="sync"
                  title="Sync — monthly"
                  price="$4"
                  note="per month"
                  featured
                  count={count}
                />
                <noscript>{yearlyCard}</noscript>
              </>
            ) : yearlyCard}
          </div>
            <p className="ss-cta-row">
              <a className="ss-button" href="/">
                {pricing.ctas.find((c) => !c.primary)?.label ?? "Build my schedule free"}
              </a>
            </p>
            <TrustLine count={count} />

        </Section>

        {comparison && comparison.table ? (
          <Section id="comparison" title={comparison.title} lead={comparison.body}>
            <div id="compare" className="ss-scroll">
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
                        <td key={j} data-column={comparison.table?.columns[j]}>{inlineRich(cell)}</td>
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
          <Faq items={faqItems.map((item) => ({ question: item.title ?? "", answer: paragraphs(item.body ?? ""), key: item.title }))} />
        </Section>

        {sections
          .filter((s) => s.id === "trust")
          .map((s) => (
            <Section key={s.id} id={s.id} title={s.title}>
              <p className="ss-body">{s.body ? inlineRich(s.body) : null}</p>
            </Section>
          ))}
      </main>
      <SiteFooter />
    </>
  );
}
