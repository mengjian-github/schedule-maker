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

const sections = pricing.sections as PricingSection[];
const faqItems = (pricing.faq ?? []) as { question: string; answer: string }[];
const comparison = sections.find((s) => s.id === "compare");

const SYNC_FEATURES = [
  "Your week on every device, updating in real time",
  "Read-only share links for family, classmates and managers",
  "A calendar link that keeps your phone up to date",
  "Cloud backup with 30 days of saved history",
  "Up to 50 synced schedules on 5 devices",
];

function SyncCard({
  card,
  tierId,
  billing,
  priceBig,
  priceUnit,
  priceNote,
  save,
  regular,
  button,
  featured,
}: {
  card: "month" | "year";
  tierId: string;
  billing: "monthly" | "yearly";
  priceBig: string;
  priceUnit: string;
  priceNote: string;
  save?: string;
  regular?: string;
  button: string;
  featured?: boolean;
}) {
  return (
    <article
      data-card={card}
      className={`ss-plan-card${featured ? " ss-plan-card-featured" : ""}`}
    >
      <h3 className="ss-plan-name">Sync — {card === "month" ? "monthly billing" : "yearly billing"}</h3>
      <p className="ss-plan-price">
        {priceBig}
        <span className="ss-plan-unit"> {priceUnit}</span>
        {regular ? <s className="ss-plan-was"> {regular}</s> : null}
        {save ? <span className="ss-plan-save"> {save}</span> : null}
      </p>
      <p className="ss-plan-note">{priceNote}</p>
      <ul className="ss-plan-list">
        {SYNC_FEATURES.map((f) => (
          <li key={f}>{f}</li>
        ))}
      </ul>
      <a
        className="ss-plan-cta ss-plan-cta-primary"
        href={`/api/pay/checkout?plan=${tierId}&billing=${billing}`}
        data-shipsite-checkout=""
        data-product={tierId}
        data-shipsite-cta=""
        data-shipsite-moment="page"
        data-shipsite-offer={tierId}
      >
        {button}
      </a>
      <p className="ss-plan-terms">
        {card === "month"
          ? "$1.99 for your first month, then $3.99/month. Cancel anytime."
          : "$29.99 billed yearly, equivalent to $2.50/month. Cancel anytime."}{" "}
        <a href="/refund/">Cancellation and refund terms</a>
      </p>
    </article>
  );
}

export default function PricingPage() {
  const [period, setPeriod] = useState<"month" | "year">("month");
  useEffect(() => {
    document.documentElement.dataset.billing = period;
  }, [period]);

  const trust = sections.find((s) => s.id === "checkout-trust");

  return (
    <>
      <SiteHeader />
      <main id="main">
        <div className="ss-page-head">
          <div className="ss-container">
            <h1 className="text-display">{pricing.h1}</h1>
            <p className="ss-body">{inlineRich(pricing.heroText)}</p>
          </div>
        </div>

        <Section
          id="plans"
          title="Free or Sync"
          lead="Free saves schedules on this device. Sync adds automatic cloud backup and access across devices."
        >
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
              Yearly <span className="ss-toggle-hint">save 37%</span>
            </button>
          </div>
          <div className="ss-plan-grid" data-billing={period}>
            <article className="ss-plan-card">
              <h3 className="ss-plan-name">Free</h3>
              <p className="ss-plan-price">$0</p>
              <p className="ss-plan-note">For planning on one device</p>
        <p className="ss-plan-terms">
          Already paying for Sync?{" "}
          <a href="/api/pay/portal" data-shipsite-billing-portal="true">Manage or cancel your subscription</a> in the billing portal.
        </p>
              <ul className="ss-plan-list">
                <li>Full offline editor, no account</li>
                <li>Any number of local schedules</li>
                <li>No watermark</li>
                <li>Templates, undo, print, PNG and ICS export</li>
              </ul>
              <a className="ss-button ss-plan-button ss-button-block" href="/">
                Build my schedule free
              </a>
              <p className="ss-plan-terms">No sign-up, nothing to cancel · <a href="/refund/">Cancellation and refund terms</a></p>
            </article>
            <SyncCard
              card="month"
              tierId="sync"
              billing="monthly"
              priceBig="$1.99"
              priceUnit="first month"
              regular="$3.99"
              priceNote="then $3.99/month"
              button="Turn on Sync — $1.99 for your first month"
              featured
            />
            <SyncCard
              card="year"
              tierId="sync-annual"
              billing="yearly"
              priceBig="$2.50"
              priceUnit="/month"
              priceNote="billed $29.99 yearly"
              save="save 37%"
              button="Turn on Sync — yearly"
            />
          </div>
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

        {trust ? (
          <Section id="checkout-trust" title={trust.title}>
            <p className="ss-body">{trust.body ? inlineRich(trust.body) : null}</p>
          </Section>
        ) : null}

        <Section id="faq" title="Billing and cancellation">
          <Faq
            items={faqItems.map((item) => ({
              question: item.question,
              answer: paragraphs(item.answer),
              key: item.question,
            }))}
          />
        </Section>
      </main>
      <SiteFooter />
    </>
  );
}
