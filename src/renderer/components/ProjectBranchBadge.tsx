import React from "react";
import { GitBranch } from "lucide-react";
import { isNonDefaultWorkingBranch } from "../../shared/git-branch.js";
import { t, type UiLocale } from "../../shared/i18n.js";

export interface ProjectBranchBadgeProps {
  branch: string | null | undefined;
  locale?: UiLocale;
  size?: "xs" | "sm";
  /** Use when rendered inside an active indigo/dark pill so contrast remains crisp. */
  inverted?: boolean;
  maxWidthClass?: string;
  testId?: string;
  className?: string;
}

export function getProjectBranchTitle(
  branch: string,
  locale: UiLocale = "ja",
): string {
  return isNonDefaultWorkingBranch(branch)
    ? t(locale, "branch.workingBranchTitle", { branch })
    : t(locale, "branch.currentTitle", { branch });
}

export const ProjectBranchBadge: React.FC<ProjectBranchBadgeProps> = ({
  branch,
  locale = "ja",
  size = "xs",
  inverted = false,
  maxWidthClass = "max-w-[92px]",
  testId,
  className = "",
}) => {
  const trimmed = branch?.trim();
  if (!trimmed) return null;

  const isWorkingBranch = isNonDefaultWorkingBranch(trimmed);
  const sizeClass =
    size === "sm"
      ? "gap-1 px-1.5 py-0.5 text-[10.5px]"
      : "gap-0.5 px-1.5 py-0.25 text-[9.5px]";
  const iconClass = size === "sm" ? "w-3 h-3 shrink-0" : "w-2.5 h-2.5 shrink-0";

  let colorClass: string;
  if (inverted) {
    colorClass = isWorkingBranch
      ? "bg-amber-300/25 text-amber-100 border border-amber-200/50"
      : "bg-white/15 text-white/90 border border-white/20";
  } else if (isWorkingBranch) {
    colorClass =
      "bg-amber-500/12 text-amber-700 dark:text-amber-300 border border-amber-500/30";
  } else {
    colorClass =
      "bg-zinc-200/70 dark:bg-zinc-800/90 text-zinc-500 dark:text-zinc-400 border border-transparent";
  }

  return (
    <span
      data-testid={testId}
      data-branch={trimmed}
      data-non-default-branch={isWorkingBranch ? "true" : "false"}
      title={getProjectBranchTitle(trimmed, locale)}
      className={`inline-flex items-center rounded font-mono leading-tight shrink-0 truncate ${sizeClass} ${colorClass} ${maxWidthClass} ${className}`}
    >
      <GitBranch className={iconClass} />
      <span className="truncate">{trimmed}</span>
    </span>
  );
};
