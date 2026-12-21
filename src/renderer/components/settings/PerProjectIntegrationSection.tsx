import React, { useMemo, useState } from "react";
import { Search } from "lucide-react";
import { t, type UiLocale } from "../../../shared/i18n.js";
import type { CodeReviewConfig, IntegrationMode, Project } from "../../../shared/types.js";
import type { IntegrationModeOption } from "../../lib/integration-mode.js";
import { ProjectBranchBadge } from "../ProjectBranchBadge.js";

export interface PerProjectIntegrationSectionProps {
  projects: Project[];
  integrationOptions: readonly IntegrationModeOption[];
  globalOption: IntegrationModeOption;
  locale: UiLocale;
  onSetProjectIntegrationMode: (projectId: string, mode: IntegrationMode | null) => void;
  onSetProjectReviewConfig?: (
    projectId: string,
    config: Partial<CodeReviewConfig> | null,
  ) => void;
}

export const PerProjectIntegrationSection: React.FC<PerProjectIntegrationSectionProps> = ({
  projects,
  integrationOptions,
  globalOption,
  locale,
  onSetProjectIntegrationMode,
  onSetProjectReviewConfig,
}) => {
  const [projectSearch, setProjectSearch] = useState("");

  const filteredProjects = useMemo(() => {
    const q = projectSearch.trim().toLowerCase();
    if (!q) return projects;
    return projects.filter(
      (p) => p.name.toLowerCase().includes(q) || p.path.toLowerCase().includes(q),
    );
  }, [projects, projectSearch]);

  return (
    <section className="space-y-2.5 border-t border-zinc-200 dark:border-zinc-800 pt-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h3 className="text-[12.5px] font-semibold text-zinc-900 dark:text-zinc-100">
            {t(locale, "settings.perProjectTitle")}
          </h3>
          <p className="text-[11.5px] text-zinc-500 dark:text-zinc-400 mt-0.5">
            {t(locale, "settings.perProjectDescBefore")}
            <code className="font-mono text-[10.5px]">.conductor.json</code>
            {t(locale, "settings.perProjectDescAfter")}
          </p>
        </div>
      </div>

      {projects.length > 5 && (
        <div className="relative">
          <Search className="w-3.5 h-3.5 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="text"
            value={projectSearch}
            onChange={(e) => setProjectSearch(e.target.value)}
            placeholder={t(locale, "settings.filterProjectsPlaceholder")}
            className="w-full pl-8 pr-3 py-1.5 rounded-lg text-[12px] bg-zinc-50 dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-800 outline-none focus:border-indigo-500/60"
          />
        </div>
      )}

      {filteredProjects.length === 0 ? (
        <div className="rounded-xl border border-dashed border-zinc-200 dark:border-zinc-800 p-4 text-center text-[12px] text-zinc-400">
          {t(locale, "settings.noProjects")}
        </div>
      ) : (
        <div className="space-y-1.5 max-h-64 overflow-y-auto pr-0.5">
          {filteredProjects.map((proj) => (
            <div
              key={proj.id}
              className="flex items-center gap-2.5 px-3 py-2 rounded-xl bg-zinc-50/80 dark:bg-zinc-900/60 border border-zinc-200/80 dark:border-zinc-800/80"
            >
              <span
                className="w-2.5 h-2.5 rounded-full shrink-0"
                style={{ backgroundColor: proj.colorHex }}
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5 min-w-0">
                  <span className="text-[12.5px] font-medium text-zinc-900 dark:text-zinc-100 truncate">
                    {proj.name}
                  </span>
                  {proj.gitBranch && (
                    <ProjectBranchBadge
                      branch={proj.gitBranch}
                      locale={locale}
                      size="xs"
                      maxWidthClass="max-w-[140px]"
                      testId={`settings-project-branch-${proj.id}`}
                    />
                  )}
                </div>
                <div className="text-[10.5px] font-mono text-zinc-400 truncate">
                  {proj.path}
                </div>
              </div>
              <select
                data-testid={`project-mode-${proj.id}`}
                aria-label={t(locale, "settings.projectModeAria", { name: proj.name })}
                value={proj.integrationMode ?? ""}
                onChange={(e) => {
                  const val = e.target.value;
                  onSetProjectIntegrationMode(
                    proj.id,
                    val === "" ? null : (val as IntegrationMode),
                  );
                }}
                className="text-[11.5px] rounded-lg px-2 py-1 bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-zinc-800 dark:text-zinc-200 outline-none focus:border-indigo-500/60 shrink-0 cursor-pointer"
              >
                <option value="">
                  {t(locale, "settings.defaultModeOption", {
                    mode: globalOption.shortLabel,
                  })}
                </option>
                {integrationOptions.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.shortLabel}
                  </option>
                ))}
              </select>
              {onSetProjectReviewConfig && (
                <select
                  data-testid={`project-review-mode-${proj.id}`}
                  aria-label={`Code review override for ${proj.name}`}
                  value={
                    proj.reviewConfig?.autoReviewOnComplete === true
                      ? "auto_on"
                      : proj.reviewConfig?.autoReviewOnComplete === false
                        ? "auto_off"
                        : ""
                  }
                  onChange={(e) => {
                    const val = e.target.value;
                    if (val === "") {
                      onSetProjectReviewConfig(proj.id, null);
                    } else if (val === "auto_on") {
                      onSetProjectReviewConfig(proj.id, {
                        ...(proj.reviewConfig ?? {}),
                        enabled: true,
                        autoReviewOnComplete: true,
                      });
                    } else {
                      onSetProjectReviewConfig(proj.id, {
                        ...(proj.reviewConfig ?? {}),
                        autoReviewOnComplete: false,
                      });
                    }
                  }}
                  className="text-[11px] rounded-lg px-2 py-1 bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-200 outline-none focus:border-indigo-500/60 shrink-0 cursor-pointer"
                >
                  <option value="">Review: Default</option>
                  <option value="auto_on">Review: Auto ON</option>
                  <option value="auto_off">Review: Auto OFF</option>
                </select>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
};
