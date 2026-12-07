import fs from "node:fs";
import { execFile } from "node:child_process";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseAgyUsageQuota, readAgyUsageQuota, unavailableAgyQuota } from "../src/main/agy-usage.js";
import { resolveAgyExecutable } from "../src/main/shell-env.js";
import { UsagePanel } from "../src/renderer/components/UsagePanel.js";
import { mergeProviderQuotaSnapshot } from "../src/shared/usage.js";

vi.mock("node:child_process", async (importOriginal) => ({
  ...await importOriginal<typeof import("node:child_process")>(),
  execFile: vi.fn(),
}));
vi.mock("../src/main/shell-env.js", () => ({
  resolveAgyExecutable: vi.fn(() => "/mock/agy"),
  enrichedEnvironment: () => ({ PATH: "/mock" }),
}));

// Selected fields from authenticated `agy usage --json`, captured 2026-12-07.
const fixture = JSON.parse(fs.readFileSync(new URL("./fixtures/agy-usage.json", import.meta.url), "utf8"));
const payload = (fraction: unknown, reset: unknown = null) => ({
  status: "SUCCESS", command: { name: "usage", data: { groups: [{
    name: "Gemini Models", buckets: [{ id: "gemini-5h", window: "5h", remaining_fraction: fraction, reset_time: reset }],
  }] } },
});
afterEach(() => vi.clearAllMocks());

describe("AGY usage quota payload", () => {
  it("reads all model groups, exact remaining fractions, window durations and reset times", () => {
    const snapshot = parseAgyUsageQuota(fixture);
    expect(snapshot.status).toBe("live");
    expect(snapshot.windows).toHaveLength(4);
    expect(snapshot.windows[0]).toMatchObject({
      groupName: "Gemini Models", windowDurationMins: 10080,
      remainingPercent: 62.04719543457031, usedPercent: 37.95280456542969,
      resetsAt: "2026-12-12T23:26:10.000Z",
    });
    expect(snapshot.windows[1]).toMatchObject({ windowDurationMins: 300, usedPercent: 100, remainingPercent: 0 });
    expect(snapshot.windows[2]).toMatchObject({ groupName: "Claude and GPT models", usedPercent: 0, remainingPercent: 100, resetsAt: null });
    expect(new Set(snapshot.windows.map((w) => w.id)).size).toBe(4);
  });

  it.each([null, undefined, "0", "1", false, -0.1, 1.1, NaN, Infinity])("keeps invalid/missing fraction %s unknown", (fraction) => {
    expect(parseAgyUsageQuota(payload(fraction)).windows[0]).toMatchObject({ usedPercent: null, remainingPercent: null });
  });

  it.each([null, "invalid", "1970-01-01T00:00:00Z", "1969-12-31T00:00:00Z"])("does not show invalid/unset reset %s", (reset) => {
    expect(parseAgyUsageQuota(payload(0, reset)).windows[0].resetsAt).toBeNull();
  });

  it.each([null, {}, { status: "ERROR", ...{ command: fixture.command } }, { ...fixture, command: { name: "models", data: fixture.command.data } }, { status: "SUCCESS", command: { name: "usage", data: { groups: [] } } }])("marks invalid/failed response unavailable", (value) => {
    expect(parseAgyUsageQuota(value)).toMatchObject({ provider: "agy", status: "unavailable", windows: [] });
  });

  it("skips malformed groups and unsupported buckets without fabricating windows", () => {
    const value = structuredClone(fixture);
    value.command.data.groups.push(null, { name: "Missing buckets" }, { name: "Unknown", buckets: [{ id: "x", window: "unknown", remaining_fraction: 0 }] });
    expect(parseAgyUsageQuota(value).windows).toHaveLength(4);
  });

  it("replaces stale windows/reset times on partial success, failure and recovery", () => {
    const before = parseAgyUsageQuota(fixture);
    const next = parseAgyUsageQuota(payload(null));
    const merged = mergeProviderQuotaSnapshot(before, next);
    expect(merged.windows).toHaveLength(1);
    expect(merged.windows[0]).toMatchObject({ usedPercent: null, resetsAt: null });
    const failed = mergeProviderQuotaSnapshot(before, unavailableAgyQuota());
    expect(failed).toMatchObject({ status: "unavailable", windows: [] });
    expect(mergeProviderQuotaSnapshot(failed, before)).toEqual(before);
  });
});

describe("AGY CLI quota read", () => {
  function reply(error: Error | null, stdout: string) {
    vi.mocked(execFile).mockImplementationOnce((...args: unknown[]) => {
      (args[3] as (error: Error | null, stdout: string) => void)(error, stdout);
      return {} as ReturnType<typeof execFile>;
    });
  }

  it("uses the resolved CLI asynchronously with bounded execution and output", async () => {
    reply(null, JSON.stringify(fixture));
    expect((await readAgyUsageQuota()).windows).toHaveLength(4);
    expect(execFile).toHaveBeenCalledWith("/mock/agy", ["usage", "--json"], expect.objectContaining({
      timeout: 15000, maxBuffer: 1024 * 1024, killSignal: "SIGKILL", encoding: "utf8", env: { PATH: "/mock" },
    }), expect.any(Function));
  });

  it.each(["timeout", "authentication failed", "maxBuffer exceeded", "ENOENT"])("reports %s without returning fake 0%%", async (error) => {
    reply(new Error(error), JSON.stringify(fixture));
    expect(await readAgyUsageQuota()).toMatchObject({ status: "unavailable", windows: [] });
  });

  it("handles invalid JSON and a missing executable", async () => {
    reply(null, "not json");
    expect((await readAgyUsageQuota()).status).toBe("unavailable");
    vi.mocked(execFile).mockClear();
    vi.mocked(resolveAgyExecutable).mockReturnValueOnce(null);
    expect((await readAgyUsageQuota()).status).toBe("unavailable");
    expect(execFile).not.toHaveBeenCalled();
  });
});

describe("AGY quota UI", () => {
  it("shows model group headings, consumed/remaining percentages and only real reset dates", () => {
    const html = renderToStaticMarkup(<UsagePanel usageRecords={[]} providerQuotas={{ agy: parseAgyUsageQuota(fixture) }} />);
    expect(html).toContain('data-testid="usage-provider-quota-agy"');
    expect(html).toContain("Gemini Models");
    expect(html).toContain("Claude and GPT models");
    expect(html).toContain("残り 0%");
    expect(html).toContain("100% 消費");
    expect(html).toContain("残り 100%");
    expect(html).toContain("0% 消費");
    expect(html).toContain("週次クォータ (7日間)");
    expect(html).toContain("5時間ウィンドウ");
    expect(html).not.toContain("1970");
    expect(html).not.toContain("1/1");
    expect(html).not.toContain("API のない");
  });

  it("distinguishes unknown data and failure from measured 0%", () => {
    const html = renderToStaticMarkup(<UsagePanel usageRecords={[]} providerQuotas={{ agy: parseAgyUsageQuota(payload(null)) }} />);
    const quota = html.split('data-testid="usage-provider-quota-agy"')[1].split('</section>')[0];
    expect(quota).toContain("未取得");
    expect(quota).not.toContain("0%");
    expect(quota).not.toContain('role="progressbar"');
    const failure = renderToStaticMarkup(<UsagePanel usageRecords={[]} providerQuotas={{ agy: unavailableAgyQuota() }} />);
    expect(failure).toContain("取得できませんでした");
    const initial = renderToStaticMarkup(<UsagePanel usageRecords={[]} />);
    expect(initial).toContain("未取得");
  });
});
