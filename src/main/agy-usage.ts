import { execFile } from "node:child_process";
import type { ProviderQuotaSnapshot, ProviderQuotaWindow } from "../shared/types.js";
import { resolveFreshVerifiedExecutable } from "./cli-binary-watcher.js";
import { prepareSpawnCommand } from "./platform.js";
import { enrichedEnvironment, resolveAgyExecutable } from "./shell-env.js";

export function unavailableAgyQuota(): ProviderQuotaSnapshot {
  return { provider: "agy", status: "unavailable", windows: [], updatedAt: new Date().toISOString() };
}

function asObject(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

/** Parse the structured command.data.groups payload from `agy usage --json`. */
export function parseAgyUsageQuota(value: unknown): ProviderQuotaSnapshot {
  const result = asObject(value);
  const command = asObject(result?.command);
  const groups = asObject(command?.data)?.groups;
  if (result?.status !== "SUCCESS" || command?.name !== "usage" || !Array.isArray(groups)) {
    return unavailableAgyQuota();
  }

  const windows = new Map<string, ProviderQuotaWindow>();
  for (const rawGroup of groups) {
    const group = asObject(rawGroup);
    const groupName = typeof group?.name === "string" ? group.name.trim() : "";
    if (!groupName || !Array.isArray(group?.buckets)) continue;
    for (const rawBucket of group.buckets) {
      const bucket = asObject(rawBucket);
      if (!bucket || typeof bucket.id !== "string" || !bucket.id.trim()) continue;
      const windowDurationMins = bucket.window === "weekly" ? 10_080 : bucket.window === "5h" ? 300 : null;
      if (windowDurationMins === null) continue;
      const fraction = bucket.remaining_fraction;
      // Missing/invalid fractions are unknown, never an exhausted or unused quota.
      const remainingPercent = typeof fraction === "number" && Number.isFinite(fraction) && fraction >= 0 && fraction <= 1
        ? fraction * 100
        : null;
      const resetMs = typeof bucket.reset_time === "string" ? Date.parse(bucket.reset_time) : NaN;
      const id = JSON.stringify([groupName, bucket.id]);
      windows.set(id, {
        id,
        groupName,
        windowDurationMins,
        remainingPercent,
        usedPercent: remainingPercent === null ? null : 100 - remainingPercent,
        // The CLI uses Unix epoch for an unset reset time.
        resetsAt: Number.isFinite(resetMs) && resetMs > 0 ? new Date(resetMs).toISOString() : null,
      });
    }
  }
  return {
    provider: "agy",
    status: windows.size > 0 ? "live" : "unavailable",
    windows: [...windows.values()],
    updatedAt: new Date().toISOString(),
  };
}

export async function readAgyUsageQuota(): Promise<ProviderQuotaSnapshot> {
  try {
    const executable = resolveFreshVerifiedExecutable({
      resolveCached: () => resolveAgyExecutable(),
      resolveFresh: () => resolveAgyExecutable({ bypassCache: true }),
    }).executablePath;
    if (!executable) return unavailableAgyQuota();
    const env = enrichedEnvironment();
    const prepared = prepareSpawnCommand(executable, ["usage", "--json"], { env });
    return await new Promise((resolve) => {
      execFile(prepared.command, prepared.args, {
        encoding: "utf8",
        timeout: 15_000,
        killSignal: "SIGKILL",
        maxBuffer: 1024 * 1024,
        env: prepared.envPatch ? { ...env, ...prepared.envPatch } : env,
        shell: prepared.shell,
        windowsHide: prepared.windowsHide,
      }, (error, stdout) => {
        if (error) {
          resolve(unavailableAgyQuota());
          return;
        }
        try {
          resolve(parseAgyUsageQuota(JSON.parse(stdout)));
        } catch {
          resolve(unavailableAgyQuota());
        }
      });
    });
  } catch {
    return unavailableAgyQuota();
  }
}
