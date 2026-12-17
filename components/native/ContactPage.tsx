"use client";

import { useState } from "react";
import contact from "@/content/contact.json";
import { Section, inline } from "@/components/Layout";
import { SiteHeader, SiteFooter } from "@/components/site/SiteChrome";

type Item = { title?: string; body?: string };
type ContactSection = { id: string; title: string; body?: string; items?: Item[] };

export default function ContactPage() {
  const c = contact as never as {
    h1: string;
    heroText?: string;
    ctas?: { label: string; href: string; primary?: boolean }[];
    sections: ContactSection[];
  };
  const cta = c.ctas?.find((x) => x.primary) ?? c.ctas?.[0];
  const [email, setEmail] = useState("");
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setStatus("Sending…");
    try {
      const res = await fetch("/api/_site/contact", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, message, path: "/contact/" }),
      });
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string };
      if (res.ok && data.ok) {
        setStatus("Your message was stored. The owner reads messages as time allows.");
        setMessage("");
      } else {
        setStatus(
          data.error === "rate_limited"
            ? "Too many messages from this address just now. Please try again in a minute."
            : "Your message could not be stored just now. Please try again shortly.",
        );
      }
    } catch {
      setStatus("The message could not be sent. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <SiteHeader />
      <main id="main">
        <div className="ss-page-head">
          <div className="ss-container">
            <h1>{c.h1}</h1>
            <p className="ss-body">{c.heroText ? inline(c.heroText) : null}</p>
            <p className="ss-body">Email: <a href="mailto:hello@schedule-maker.com">hello@schedule-maker.com</a></p>
            {cta ? (
              <p className="ss-cta-row">
                <a className="ss-button" href={cta.href}>
                  {cta.label}
                </a>
              </p>
            ) : null}
          </div>
        </div>

        <Section id="send-a-message" title="Send a message" lead="The form reaches the owner directly. Tell the page you were on and what went wrong, and leave a reply address if you want an answer.">
          <form className="ss-contact-form" data-shipsite-contact onSubmit={submit}>
            <div className="ss-field">
              <label htmlFor="contact-email">Your email (for the reply)</label>
              <input
                id="contact-email"
                type="email"
                name="email"
                autoComplete="email"
                placeholder="you@example.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
            </div>
            <div className="ss-field">
              <label htmlFor="contact-message">Message</label>
              <textarea
                id="contact-message"
                name="message"
                rows={7}
                required
                placeholder="What happened, what you expected, and the page you were on."
                value={message}
                onChange={(e) => setMessage(e.target.value)}
              />
            </div>
            <div className="ss-contact-actions">
              <button type="submit" className="ss-button ss-button-primary" aria-busy={busy} disabled={busy}>
                {busy ? "Sending…" : "Send the message"}
              </button>
            </div>
            <p className="ss-contact-status" data-shipsite-status role="status" aria-live="polite">
              {status}
            </p>
          </form>
        </Section>

        {c.sections.map((section) => (
          <Section key={section.id} id={section.id} title={section.title} lead={section.body} level={2} className="ss-legal-section">
            {section.items?.length ? (
              <dl className="ss-legal-list">
                {section.items.map((item, i) => (
                  <div key={item.title ?? i} className="ss-legal-item">
                    <dt>{item.title}</dt>
                    <dd>{item.body ? inline(item.body) : null}</dd>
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
