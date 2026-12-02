/**
 * Helpers for classifying Git branch names in UI and controller logic.
 */

export function isDefaultBranchName(
  branch: string | null | undefined,
  defaultBranch?: string | null,
): boolean {
  const normalized = branch?.trim();
  if (!normalized) return false;
  const customDefault = defaultBranch?.trim();
  if (customDefault && normalized === customDefault) {
    return true;
  }
  return normalized === "main" || normalized === "master";
}

export function isNonDefaultWorkingBranch(
  branch: string | null | undefined,
  defaultBranch?: string | null,
): boolean {
  const normalized = branch?.trim();
  if (!normalized) return false;
  return !isDefaultBranchName(normalized, defaultBranch);
}
