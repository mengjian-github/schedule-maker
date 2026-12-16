"use client";

import { useEffect } from "react";
import { siteConfig } from "../../lib/site-config";

type AnalyticsTags = {
  ga4?: string;
  gtm?: string;
  clarity?: string;
  cloudflare?: string;
  plausible?: { src?: string; domain?: string };
};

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
    const tags = (siteConfig as unknown as { analyticsTags?: AnalyticsTags })
      .analyticsTags;
    if (!tags) return;

    const addScript = (src: string, attrs: [string, string][]) => {
      const script = document.createElement("script");
      script.src = src;
      script.async = true;
      for (const [name, value] of attrs) script.setAttribute(name, value);
      document.head.appendChild(script);
    };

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

    // Google Tag Manager
    if (tags.gtm) {
      window.dataLayer = window.dataLayer || [];
      window.dataLayer.push({ "gtm.start": Date.now(), event: "gtm.js" });
      addScript(
        `https://www.googletagmanager.com/gtm.js?id=${encodeURIComponent(tags.gtm)}`,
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
    if (tags.plausible?.src) {
      addScript(tags.plausible.src, [
        ["defer", "defer"],
        ["data-domain", tags.plausible.domain ?? ""],
      ]);
    }
  }, []);

  return null;
}
