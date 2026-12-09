import {
  DEFAULT_QUOTA_DISPLAY_MODE,
  type QuotaDisplayMode,
} from "../../shared/usage.js";

export type { QuotaDisplayMode };

export const QUOTA_DISPLAY_MODE_STORAGE_KEY = "conductor:quotaDisplayMode";

export function loadQuotaDisplayMode(): QuotaDisplayMode {
  try {
    return globalThis.localStorage?.getItem(QUOTA_DISPLAY_MODE_STORAGE_KEY) === "remaining"
      ? "remaining"
      : DEFAULT_QUOTA_DISPLAY_MODE;
  } catch {
    return DEFAULT_QUOTA_DISPLAY_MODE;
  }
}

export function saveQuotaDisplayMode(mode: QuotaDisplayMode): void {
  try {
    globalThis.localStorage?.setItem(QUOTA_DISPLAY_MODE_STORAGE_KEY, mode);
  } catch {
    // Storage can be unavailable; the in-memory selection still works.
  }
}
