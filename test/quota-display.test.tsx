import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { UsagePanel } from "../src/renderer/components/UsagePanel.js";
import {
  loadQuotaDisplayMode,
  QUOTA_DISPLAY_MODE_STORAGE_KEY,
  saveQuotaDisplayMode,
  type QuotaDisplayMode,
} from "../src/renderer/lib/quota-display.js";
import type { AgentProvider, ProviderQuotasMap } from "../src/shared/types.js";

afterEach(() => vi.unstubAllGlobals());

function storage(initial?: string) {
  const data = new Map(initial === undefined ? [] : [[QUOTA_DISPLAY_MODE_STORAGE_KEY, initial]]);
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => data.set(key, value),
  });
  return data;
}

function quotas(used: number | null, remaining: number | null, status: "live" | "unavailable" = "live"): ProviderQuotasMap {
  return Object.fromEntries((["codex", "claude", "agy"] as const).map((provider) => [provider, {
    provider, status, updatedAt: "2026-12-07T06:00:00Z", windows: [{
      id: "five_hour", groupName: provider === "agy" ? "Gemini Models" : undefined,
      windowDurationMins: 300, usedPercent: used, remainingPercent: remaining,
      resetsAt: "2026-12-07T07:29:43Z",
    }],
  }]));
}

function render(providerQuotas: ProviderQuotasMap, locale: "ja" | "en" = "ja") {
  return renderToStaticMarkup(<UsagePanel usageRecords={[]} providerQuotas={providerQuotas} locale={locale} />);
}

function providerCard(html: string, provider: AgentProvider) {
  return html.split(`data-testid="usage-provider-quota-${provider}"`)[1].split('data-testid="usage-provider-quota-')[0].split('</section>')[0];
}

describe("quota display preference", () => {
  it.each([undefined, "invalid", "", "USED"])("defaults to used for absent/invalid preference %s", (initial) => {
    storage(initial);
    expect(loadQuotaDisplayMode()).toBe("used");
  });

  it("persists either selection and restores it on the next render", () => {
    const data = storage();
    for (const mode of ["remaining", "used"] as const) {
      saveQuotaDisplayMode(mode);
      expect(data.get(QUOTA_DISPLAY_MODE_STORAGE_KEY)).toBe(mode);
      expect(loadQuotaDisplayMode()).toBe(mode);
      expect(render(quotas(85, 15))).toContain(`data-testid="usage-quota-mode-${mode}" aria-pressed="true"`);
    }
  });

  it("handles missing or blocked browser storage", () => {
    vi.stubGlobal("localStorage", undefined);
    expect(loadQuotaDisplayMode()).toBe("used");
    expect(() => saveQuotaDisplayMode("remaining")).not.toThrow();
    vi.stubGlobal("localStorage", {
      getItem: () => { throw new Error("blocked"); },
      setItem: () => { throw new Error("blocked"); },
    });
    expect(loadQuotaDisplayMode()).toBe("used");
    expect(() => saveQuotaDisplayMode("remaining")).not.toThrow();
    expect(render(quotas(85, 15))).toContain('data-display-mode="used"');
  });
});

describe.each<QuotaDisplayMode>(["used", "remaining"])("%s quota display", (mode) => {
  it.each([
    { used: 0, remaining: 100, color: "indigo" },
    { used: 38, remaining: 62, color: "indigo" },
    { used: 80, remaining: 20, color: "amber" },
    { used: 85, remaining: 15, color: "amber" },
    { used: 100, remaining: 0, color: "rose" },
    { used: 125, remaining: 0, color: "rose" },
  ])("keeps values, labels, fill and depletion colors consistent at $used% used for every provider", ({ used, remaining, color }) => {
    storage(mode);
    const html = render(quotas(used, remaining));
    const value = Math.min(100, mode === "remaining" ? remaining : used);
    const primary = mode === "remaining" ? `残り ${remaining}%` : `${used}% 消費`;
    for (const provider of ["codex", "claude", "agy"] as const) {
      const card = providerCard(html, provider);
      expect(card).toContain(`aria-valuenow="${value}"`);
      expect(card).toContain(`aria-valuetext="${primary}"`);
      expect(card).toContain(` / ${mode === "remaining" ? "残量" : "使用量"}"`);
      expect(card).toContain(`bg-${color}-500" style="width:${value}%"`);
      expect(card).toContain(`text-${color}-600`);
      const barStart = card.indexOf('role="progressbar"');
      const secondary = mode === "remaining" ? `${used}% 消費` : `残り ${remaining}%`;
      expect(card.slice(0, barStart)).toContain(`${primary}</span>`);
      expect(card.slice(barStart)).toContain(`${secondary}</span>`);
      expect(card).toContain("リセット:");
    }
    expect(html).toContain(`data-testid="usage-quota-mode-${mode}" aria-pressed="true"`);
    // Local budget gauges continue to show consumption, independent of the provider toggle.
    expect(html.split('data-testid="usage-gauge-weekly"')[1].split('</section>')[0]).toContain('aria-valuenow="0"');
  });

  it.each([[null, null], [null, 0], [0, null]] as const)("keeps missing data %s/%s distinct from 0%%", (used, remaining) => {
    storage(mode);
    const html = render(quotas(used, remaining));
    for (const provider of ["codex", "claude", "agy"] as const) {
      const card = providerCard(html, provider);
      expect(card).toContain("未取得");
      expect(card).not.toContain('role="progressbar"');
      expect(card).not.toContain("aria-valuenow");
      expect(card).not.toContain("0%");
    }
  });

  it("shows unavailable snapshots without values in both modes", () => {
    storage(mode);
    const html = render(quotas(0, 100, "unavailable"));
    for (const provider of ["codex", "claude", "agy"] as const) {
      const card = providerCard(html, provider);
      expect(card).toContain("取得できませんでした");
      expect(card).not.toContain('role="progressbar"');
      expect(card).not.toContain("0%");
    }
  });

  it("localizes toggle labels and accessible values", () => {
    storage(mode);
    const html = render(quotas(85, 15), "en");
    expect(html).toContain('aria-label="Quota bar display"');
    expect(html).toContain(mode === "remaining" ? 'aria-valuetext="15% left"' : 'aria-valuetext="85% used"');
    expect(html).toContain("Remaining");
    expect(html).toContain("Used");
    expect(html).not.toMatch(/[\u3040-\u30ff\u3400-\u9fff]/);
  });
});
