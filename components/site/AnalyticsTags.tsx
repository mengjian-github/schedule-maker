"use client";

import { useEffect } from "react";
import { siteConfig } from "../../lib/site-config";

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
    clarity?: ((...args: unknown[]) => void) & { q?: unknown[] };
  }
}

/**
 * Renders nothing. On a production build only, appends the owner's analytics
 * tags from lib/site-config.json (key analyticsTags) to <head>: GA4, Google
 * Tag Manager, Microsoft Clarity, Cloudflare Web Analytics and Plausible.
 * Vendor bootstraps are ordinary code in this effect, never script text.
 */
export default function AnalyticsTags() {
  useEffect(() => {
    if (process.env.NEXT_PUBLIC_BUILD_ENV !== "production") return;
    const tags = siteConfig.analyticsTags;
    if (!tags) return;

    const addScript = (src: string, attrs: [string, string][], priority: "high" | "auto" = "auto") => {
      const script = document.createElement("script");
      script.src = src;
      script.async = true;
      script.fetchPriority = priority;
      for (const [name, value] of attrs) script.setAttribute(name, value);
      document.head.appendChild(script);
    };

    // Google Tag Manager
    if (tags.gtm) {
      window.dataLayer = window.dataLayer || [];
      window.dataLayer.push({ "gtm.start": Date.now(), event: "gtm.js" });
      addScript(
        `https://www.googletagmanager.com/gtm.js?id=${encodeURIComponent(tags.gtm)}`,
        [], "high"
      );
    }

    // Google Analytics 4
    if (tags.ga4) {
      window.dataLayer = window.dataLayer || [];
      window.gtag = function (this: unknown) {
        window.dataLayer!.push(arguments);
      };
      window.gtag("js", new Date());
      window.gtag("config", tags.ga4);
      addScript(
        `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(tags.ga4)}`,
        []
      );
    }

    // Microsoft Clarity
    if (tags.clarity) {
      window.clarity =
        window.clarity ||
        function (this: unknown) {
          (window.clarity!.q = window.clarity!.q || []).push(arguments);
        };
      addScript(
        `https://www.clarity.ms/tag/${encodeURIComponent(tags.clarity)}`,
        []
      );
    }

    // Cloudflare Web Analytics
    if (tags.cloudflare) {
      addScript("https://static.cloudflareinsights.com/beacon.min.js", [
        ["data-cf-beacon", JSON.stringify({ token: tags.cloudflare })],
      ]);
    }

    // Plausible (the src comes from the config, never written here)
    if (tags.plausible?.src && tags.plausible.domain) {
      // Only an https address ships: an http or unparseable src would be a
      // broken (or worse) beacon, so it is skipped rather than injected.
      try {
        if (new URL(tags.plausible.src).protocol !== "https:") return;
      } catch {
        return;
      }
      addScript(tags.plausible.src, [["data-domain", tags.plausible.domain]]);
    }
  }, []);

  return null;
}
