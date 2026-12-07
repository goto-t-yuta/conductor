export type QuotaDisplayMode = "remaining" | "used";

export const QUOTA_DISPLAY_MODE_STORAGE_KEY = "conductor:quotaDisplayMode";

export function loadQuotaDisplayMode(): QuotaDisplayMode {
  try {
    return globalThis.localStorage?.getItem(QUOTA_DISPLAY_MODE_STORAGE_KEY) === "remaining"
      ? "remaining"
      : "used";
  } catch {
    return "used";
  }
}

export function saveQuotaDisplayMode(mode: QuotaDisplayMode): void {
  try {
    globalThis.localStorage?.setItem(QUOTA_DISPLAY_MODE_STORAGE_KEY, mode);
  } catch {
    // Storage can be unavailable; the in-memory selection still works.
  }
}
