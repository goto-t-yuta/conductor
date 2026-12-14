import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronRight,
  FolderPlus,
  FolderSearch,
  Hand,
  MessageSquare,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import type { AgentTask, Project } from "../../../shared/types.js";
import { t, type UiLocale } from "../../../shared/i18n.js";
import { getIntegrationModeOption } from "../../lib/integration-mode.js";
import {
  buildProjectFilterEntries,
  filterProjectFilterEntries,
  partitionQuickFilterProjects,
  type ProjectFilterEntry,
} from "../../lib/task-sidebar.js";
import { ProjectBranchBadge, getProjectBranchTitle } from "../ProjectBranchBadge.js";

export interface ProjectFilterSectionProps {
  projects: Project[];
  tasks: AgentTask[];
  locale: UiLocale;
  selectedProjectId: string | null;
  needsInputCount: number;
  filteredNeedsInputCount: number;
  effectiveNeedsInputOnly: boolean;
  defaultProjectsExpanded?: boolean;
  defaultProjectFilterPopoverOpen?: boolean;
  defaultProjectFilterSearch?: string;
  onSelectProjectFilter: (projectId: string | null) => void;
  onSelectFilterProject: (projectId: string | null) => void;
  onToggleNeedsInputOnly: () => void;
  onAddProject: () => void;
  onScanDirectory: () => void;
  onRescanProjects: () => void;
  onRemoveProject: (id: string) => void;
  onMentionProject: (project: Project) => void;
}

export const ProjectFilterSection: React.FC<ProjectFilterSectionProps> = React.memo(
  function ProjectFilterSection({
    projects,
    tasks,
    locale,
    selectedProjectId,
    needsInputCount,
    filteredNeedsInputCount,
    effectiveNeedsInputOnly,
    defaultProjectsExpanded = false,
    defaultProjectFilterPopoverOpen = false,
    defaultProjectFilterSearch = "",
    onSelectProjectFilter,
    onSelectFilterProject,
    onToggleNeedsInputOnly,
    onAddProject,
    onScanDirectory,
    onRescanProjects,
    onRemoveProject,
    onMentionProject,
  }) {
    const [projectsExpanded, setProjectsExpanded] = useState(defaultProjectsExpanded);
    const [projectSearch, setProjectSearch] = useState("");
    const [projectFilterPopoverOpen, setProjectFilterPopoverOpen] = useState(
      defaultProjectFilterPopoverOpen,
    );
    const [projectFilterSearch, setProjectFilterSearch] = useState(defaultProjectFilterSearch);
    const [highlightedFilterIndex, setHighlightedFilterIndex] = useState(0);

    const projectFilterContainerRef = useRef<HTMLDivElement | null>(null);
    const projectFilterSearchInputRef = useRef<HTMLInputElement | null>(null);
    const projectFilterTriggerRef = useRef<HTMLButtonElement | null>(null);

    // Rank projects with tasks strictly by latest task creation order, then cap visible quick
    // pills so 70+ projects never wrap into many vertical rows and status updates never reshuffle pills.
    const projectFilterCatalog = useMemo(
      () => buildProjectFilterEntries(projects, tasks, selectedProjectId),
      [projects, tasks, selectedProjectId],
    );

    const quickFilterPartition = useMemo(
      () =>
        partitionQuickFilterProjects(projectFilterCatalog.withTasks, selectedProjectId, {
          hasNeedsInputPill: needsInputCount > 0,
        }),
      [projectFilterCatalog.withTasks, selectedProjectId, needsInputCount],
    );

    const hasProjectFilterSearch = projectFilterSearch.trim().length > 0;
    const popoverFilteredProjects = useMemo(
      () =>
        filterProjectFilterEntries(
          projectFilterCatalog.withTasks,
          projectFilterCatalog.withoutTasks,
          projectFilterSearch,
        ),
      [projectFilterCatalog.withTasks, projectFilterCatalog.withoutTasks, projectFilterSearch],
    );

    const popoverSelectableIds = useMemo<Array<string | null>>(() => {
      const ids: Array<string | null> = [];
      if (!hasProjectFilterSearch) {
        ids.push(null);
      }
      for (const entry of popoverFilteredProjects.withTasks) {
        ids.push(entry.project.id);
      }
      for (const entry of popoverFilteredProjects.withoutTasks) {
        ids.push(entry.project.id);
      }
      return ids;
    }, [hasProjectFilterSearch, popoverFilteredProjects]);

    useEffect(() => {
      if (!projectFilterPopoverOpen) {
        setProjectFilterSearch("");
        setHighlightedFilterIndex(0);
        return;
      }

      const focusTimer = setTimeout(() => {
        projectFilterSearchInputRef.current?.focus();
      }, 0);

      const handleMouseDown = (e: MouseEvent) => {
        if (
          projectFilterContainerRef.current &&
          !projectFilterContainerRef.current.contains(e.target as Node)
        ) {
          setProjectFilterPopoverOpen(false);
        }
      };

      const handleKeyDown = (e: KeyboardEvent) => {
        if (e.key === "Escape") {
          e.preventDefault();
          e.stopPropagation();
          setProjectFilterPopoverOpen(false);
          projectFilterTriggerRef.current?.focus();
        }
      };

      document.addEventListener("mousedown", handleMouseDown, true);
      document.addEventListener("keydown", handleKeyDown, true);
      return () => {
        clearTimeout(focusTimer);
        document.removeEventListener("mousedown", handleMouseDown, true);
        document.removeEventListener("keydown", handleKeyDown, true);
      };
    }, [projectFilterPopoverOpen]);

    useEffect(() => {
      setHighlightedFilterIndex(0);
    }, [projectFilterSearch, projectFilterPopoverOpen]);

    const handleSelectFilterProjectAndClose = (projectId: string | null) => {
      onSelectFilterProject(projectId);
      setProjectFilterPopoverOpen(false);
    };

    const handleProjectFilterSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
      if (popoverSelectableIds.length === 0) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setHighlightedFilterIndex((prev) => (prev + 1) % popoverSelectableIds.length);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setHighlightedFilterIndex(
          (prev) => (prev - 1 + popoverSelectableIds.length) % popoverSelectableIds.length,
        );
      } else if (e.key === "Enter") {
        e.preventDefault();
        const targetIndex =
          highlightedFilterIndex >= 0 && highlightedFilterIndex < popoverSelectableIds.length
            ? highlightedFilterIndex
            : 0;
        const targetId = popoverSelectableIds[targetIndex];
        if (targetId !== undefined) {
          handleSelectFilterProjectAndClose(targetId);
        }
      }
    };

    const searchedProjects = useMemo(() => {
      const q = projectSearch.trim().toLowerCase();
      return q
        ? projects.filter(
            (p) =>
              p.name.toLowerCase().includes(q) ||
              p.path.toLowerCase().includes(q) ||
              (p.gitBranch ?? "").toLowerCase().includes(q),
          )
        : projects;
    }, [projects, projectSearch]);

    const renderPopoverProjectRow = (entry: ProjectFilterEntry, optionIndex: number) => {
      const active = selectedProjectId === entry.project.id;
      const highlighted = highlightedFilterIndex === optionIndex;
      const badgeTitle =
        entry.activeCount > 0
          ? t(locale, "sidebar.projectFilterActiveBadgeTitle", {
              active: entry.activeCount,
              total: entry.totalCount,
            })
          : t(locale, "sidebar.projectFilterTotalBadgeTitle", { total: entry.totalCount });

      const rowTitle = entry.project.gitBranch
        ? `${entry.project.path} (${getProjectBranchTitle(entry.project.gitBranch, locale)})`
        : entry.project.path;

      return (
        <button
          key={entry.project.id}
          type="button"
          role="option"
          aria-selected={active}
          data-testid={`project-filter-option-${entry.project.id}`}
          onClick={() => handleSelectFilterProjectAndClose(entry.project.id)}
          onMouseEnter={() => setHighlightedFilterIndex(optionIndex)}
          title={rowTitle}
          className={`w-full flex items-center gap-1.5 px-2 py-1.5 rounded-lg text-left transition-colors cursor-pointer ${
            active
              ? "bg-indigo-500/15 text-zinc-900 dark:text-zinc-100 font-medium"
              : highlighted
                ? "bg-zinc-100 dark:bg-zinc-800/90 text-zinc-900 dark:text-zinc-100"
                : "text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800/80"
          }`}
        >
          <span
            className="w-2 h-2 rounded-full shrink-0"
            style={{ backgroundColor: entry.project.colorHex }}
          />
          <span className="text-[11.5px] truncate flex-1 min-w-0">{entry.project.name}</span>
          {entry.project.gitBranch && (
            <ProjectBranchBadge
              branch={entry.project.gitBranch}
              locale={locale}
              size="xs"
              maxWidthClass="max-w-[88px]"
              testId={`project-filter-option-branch-${entry.project.id}`}
            />
          )}
          {entry.totalCount > 0 && (
            <span
              title={badgeTitle}
              className={`px-1.5 py-0.2 rounded-full text-[9.5px] font-semibold tabular-nums shrink-0 ${
                entry.activeCount > 0
                  ? "bg-indigo-500/15 text-indigo-600 dark:text-indigo-400"
                  : "bg-zinc-200/70 dark:bg-zinc-800 text-zinc-500 dark:text-zinc-400"
              }`}
            >
              {entry.activeCount > 0 ? entry.activeCount : entry.totalCount}
            </span>
          )}
          {active && <Check className="w-3 h-3 text-indigo-500 shrink-0" />}
        </button>
      );
    };

    return (
      <div className="px-3 py-2 border-b border-zinc-200/70 dark:border-zinc-800/80 shrink-0 space-y-2">
        <button
          type="button"
          onClick={() => {
            setProjectsExpanded((v) => {
              const next = !v;
              if (next) setProjectFilterPopoverOpen(false);
              return next;
            });
          }}
          className="w-full flex items-center justify-between text-[11px] text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200 transition-colors cursor-pointer"
        >
          <span className="inline-flex items-center gap-1 font-semibold uppercase tracking-wider text-[10px]">
            {projectsExpanded ? (
              <ChevronDown className="w-3 h-3" />
            ) : (
              <ChevronRight className="w-3 h-3" />
            )}
            {t(locale, "sidebar.projectsCount", { count: projects.length })}
          </span>
          <span className="text-[10px] text-zinc-400">{t(locale, "sidebar.autoDetected")}</span>
        </button>

        {/* Compact quick filter strip (bounded to 1-2 rows) + searchable overflow popover */}
        {(projectFilterCatalog.withTasks.length > 0 || needsInputCount > 0) && (
          <div ref={projectFilterContainerRef} className="relative">
            <div data-testid="project-filter-pills" className="flex flex-wrap items-center gap-1">
              {projectFilterCatalog.withTasks.length > 0 && (
                <button
                  type="button"
                  data-testid="project-filter-all-pill"
                  aria-pressed={selectedProjectId === null && !effectiveNeedsInputOnly}
                  onClick={() => handleSelectFilterProjectAndClose(null)}
                  title={t(locale, "sidebar.projectFilterAllTasksTitle", { count: tasks.length })}
                  className={`px-2 py-0.5 rounded-full text-[10.5px] font-medium border transition-colors cursor-pointer shrink-0 ${
                    selectedProjectId === null && !effectiveNeedsInputOnly
                      ? "bg-zinc-900 border-zinc-900 text-white dark:bg-zinc-100 dark:border-zinc-100 dark:text-zinc-900"
                      : "bg-zinc-200/60 dark:bg-zinc-800 border-transparent text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200 dark:hover:bg-zinc-700/80"
                  }`}
                >
                  {t(locale, "common.all")}
                </button>
              )}
              {needsInputCount > 0 && (
                <button
                  type="button"
                  data-testid="filter-needs-input-pill"
                  aria-pressed={effectiveNeedsInputOnly}
                  onClick={onToggleNeedsInputOnly}
                  title={t(locale, "sidebar.needsInputFilterTitle")}
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10.5px] font-semibold border transition-colors cursor-pointer shrink-0 ${
                    effectiveNeedsInputOnly
                      ? "bg-orange-500 border-orange-500 text-white"
                      : "bg-orange-500/12 border-orange-500/35 text-orange-700 dark:text-orange-300 hover:bg-orange-500/20"
                  }`}
                >
                  <Hand className="w-2.5 h-2.5 shrink-0" />
                  <span>{t(locale, "sidebar.needsInputFilter")}</span>
                  <span className="tabular-nums opacity-90">{filteredNeedsInputCount}</span>
                </button>
              )}
              {quickFilterPartition.visible.map((entry) => {
                const p = entry.project;
                const active = selectedProjectId === p.id;
                const basePillTitle = active
                  ? t(locale, "sidebar.projectFilterClearProjectTitle", { name: p.name })
                  : t(locale, "sidebar.projectFilterSelectProjectTitle", {
                      name: p.name,
                      active: entry.activeCount,
                      total: entry.totalCount,
                    });
                const pillTitle = p.gitBranch
                  ? `${basePillTitle} · ${getProjectBranchTitle(p.gitBranch, locale)}`
                  : basePillTitle;
                return (
                  <button
                    key={p.id}
                    type="button"
                    data-testid={`project-filter-pill-${p.id}`}
                    aria-pressed={active}
                    onClick={() => handleSelectFilterProjectAndClose(active ? null : p.id)}
                    title={pillTitle}
                    className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded-full text-[10.5px] font-medium border transition-colors cursor-pointer max-w-full ${
                      active
                        ? "bg-indigo-600 border-indigo-600 text-white dark:bg-indigo-500 dark:border-indigo-500 dark:text-white shadow-xs"
                        : "bg-zinc-200/55 dark:bg-zinc-800/75 border-transparent text-zinc-700 dark:text-zinc-300 hover:bg-zinc-200 dark:hover:bg-zinc-700/80"
                    }`}
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                        active ? "ring-1 ring-white/60" : ""
                      }`}
                      style={{ backgroundColor: p.colorHex }}
                    />
                    <span className={`truncate ${active ? "max-w-[132px]" : "max-w-[70px]"}`}>
                      {p.name}
                    </span>
                    {active && <X className="w-2.5 h-2.5 shrink-0 opacity-85" />}
                  </button>
                );
              })}
              {quickFilterPartition.overflowCount > 0 && (
                <button
                  ref={projectFilterTriggerRef}
                  type="button"
                  data-testid="project-filter-overflow-trigger"
                  aria-haspopup="listbox"
                  aria-expanded={projectFilterPopoverOpen}
                  aria-label={t(locale, "sidebar.projectFilterMoreAria", {
                    count: quickFilterPartition.overflowCount,
                  })}
                  title={t(locale, "sidebar.projectFilterMoreTitle", {
                    count: quickFilterPartition.overflowCount,
                  })}
                  onClick={() => {
                    setProjectFilterPopoverOpen((prev) => {
                      const next = !prev;
                      if (next) setProjectsExpanded(false);
                      return next;
                    });
                  }}
                  className={`inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[10.5px] font-medium border transition-colors cursor-pointer shrink-0 tabular-nums ${
                    projectFilterPopoverOpen
                      ? "bg-indigo-500/12 border-indigo-500/45 text-indigo-700 dark:text-indigo-300"
                      : "bg-zinc-200/70 dark:bg-zinc-800/90 border-zinc-300/60 dark:border-zinc-700/80 text-zinc-600 dark:text-zinc-300 hover:bg-zinc-200 dark:hover:bg-zinc-700/80"
                  }`}
                >
                  <span>
                    {t(locale, "sidebar.projectFilterMoreLabel", {
                      count: quickFilterPartition.overflowCount,
                    })}
                  </span>
                  <ChevronDown
                    className={`w-2.5 h-2.5 shrink-0 transition-transform ${
                      projectFilterPopoverOpen ? "rotate-180" : ""
                    }`}
                  />
                </button>
              )}
            </div>

            {projectFilterPopoverOpen && (
              <div
                data-testid="project-filter-popover"
                role="listbox"
                aria-label={t(locale, "sidebar.projectFilterPopoverAria")}
                className="absolute left-0 right-0 top-full mt-1.5 z-40 max-h-[320px] flex flex-col rounded-xl bg-white dark:bg-[#161a22] border border-zinc-200 dark:border-zinc-700/90 shadow-2xl overflow-hidden"
              >
                <div className="p-2 border-b border-zinc-200/70 dark:border-zinc-800 shrink-0">
                  <div className="relative">
                    <Search className="w-3 h-3 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      ref={projectFilterSearchInputRef}
                      type="text"
                      data-testid="project-filter-search-input"
                      value={projectFilterSearch}
                      onChange={(e) => setProjectFilterSearch(e.target.value)}
                      onKeyDown={handleProjectFilterSearchKeyDown}
                      placeholder={t(locale, "sidebar.searchProjectsPlaceholder")}
                      className="w-full pl-7 pr-6 py-1 rounded-lg text-[11.5px] bg-zinc-50 dark:bg-[#0f1115] border border-zinc-200 dark:border-zinc-800 focus:border-indigo-500/60 outline-none select-text"
                    />
                    {projectFilterSearch && (
                      <button
                        type="button"
                        data-testid="project-filter-search-clear"
                        onClick={() => setProjectFilterSearch("")}
                        aria-label={t(locale, "sidebar.clearFilter")}
                        className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 rounded text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer"
                      >
                        <X className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                </div>

                <div className="flex-1 min-h-0 overflow-y-auto p-1.5 space-y-1">
                  {!hasProjectFilterSearch && (
                    <button
                      type="button"
                      role="option"
                      aria-selected={selectedProjectId === null}
                      data-testid="project-filter-option-all"
                      onClick={() => handleSelectFilterProjectAndClose(null)}
                      onMouseEnter={() => setHighlightedFilterIndex(0)}
                      className={`w-full flex items-center gap-2 px-2 py-1.5 rounded-lg text-left transition-colors cursor-pointer ${
                        selectedProjectId === null
                          ? "bg-indigo-500/15 text-zinc-900 dark:text-zinc-100 font-medium"
                          : highlightedFilterIndex === 0
                            ? "bg-zinc-100 dark:bg-zinc-800/90 text-zinc-900 dark:text-zinc-100"
                            : "text-zinc-700 dark:text-zinc-300 hover:bg-zinc-100 dark:hover:bg-zinc-800/80"
                      }`}
                    >
                      <span className="text-[11.5px] truncate flex-1">
                        {t(locale, "common.all")}
                      </span>
                      <span className="px-1.5 py-0.2 rounded-full text-[9.5px] font-semibold tabular-nums bg-zinc-200/70 dark:bg-zinc-800 text-zinc-500 dark:text-zinc-400 shrink-0">
                        {tasks.length}
                      </span>
                      {selectedProjectId === null && (
                        <Check className="w-3 h-3 text-indigo-500 shrink-0" />
                      )}
                    </button>
                  )}

                  {popoverFilteredProjects.withTasks.length === 0 &&
                  popoverFilteredProjects.withoutTasks.length === 0 ? (
                    <div
                      data-testid="project-filter-empty"
                      className="px-3 py-5 text-center text-[11px] text-zinc-400"
                    >
                      {t(locale, "sidebar.noMatchingProjects")}
                    </div>
                  ) : (
                    <>
                      {popoverFilteredProjects.withTasks.length > 0 && (
                        <div className="space-y-0.5">
                          {popoverFilteredProjects.withoutTasks.length > 0 && (
                            <div className="px-2 pt-1 pb-0.5 text-[9.5px] font-semibold uppercase tracking-wider text-zinc-400 flex items-center justify-between">
                              <span>{t(locale, "sidebar.projectFilterTasksSection")}</span>
                              <span className="tabular-nums">
                                {popoverFilteredProjects.withTasks.length}
                              </span>
                            </div>
                          )}
                          {popoverFilteredProjects.withTasks.map((entry, idx) =>
                            renderPopoverProjectRow(
                              entry,
                              (hasProjectFilterSearch ? 0 : 1) + idx,
                            ),
                          )}
                        </div>
                      )}

                      {popoverFilteredProjects.withoutTasks.length > 0 && (
                        <div className="space-y-0.5">
                          {popoverFilteredProjects.withTasks.length > 0 && (
                            <div className="my-1 border-t border-zinc-200/70 dark:border-zinc-800" />
                          )}
                          <div className="px-2 pt-0.5 pb-0.5 text-[9.5px] font-semibold uppercase tracking-wider text-zinc-400 flex items-center justify-between">
                            <span>{t(locale, "sidebar.projectFilterOtherProjectsSection")}</span>
                            <span className="tabular-nums">
                              {popoverFilteredProjects.withoutTasks.length}
                            </span>
                          </div>
                          {popoverFilteredProjects.withoutTasks.map((entry, idx) =>
                            renderPopoverProjectRow(
                              entry,
                              (hasProjectFilterSearch ? 0 : 1) +
                                popoverFilteredProjects.withTasks.length +
                                idx,
                            ),
                          )}
                        </div>
                      )}
                    </>
                  )}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Expandable searchable catalog of all auto-discovered projects */}
        {projectsExpanded && (
          <div className="space-y-1.5 pt-1">
            <div className="flex items-center gap-1">
              <button
                type="button"
                onClick={onAddProject}
                className="flex-1 inline-flex items-center justify-center gap-1 py-1 px-1.5 rounded-md text-[10.5px] font-medium bg-zinc-200/70 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-200 transition-colors cursor-pointer"
                title={t(locale, "sidebar.addOneTitle")}
              >
                <FolderPlus className="w-3 h-3 text-indigo-500" />
                <span>{t(locale, "sidebar.addOne")}</span>
              </button>
              <button
                type="button"
                onClick={onScanDirectory}
                className="flex-1 inline-flex items-center justify-center gap-1 py-1 px-1.5 rounded-md text-[10.5px] font-medium bg-zinc-200/70 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-700 dark:text-zinc-200 transition-colors cursor-pointer"
                title={t(locale, "sidebar.scanDirTitle")}
              >
                <FolderSearch className="w-3 h-3 text-indigo-500" />
                <span>{t(locale, "sidebar.scanDir")}</span>
              </button>
              <button
                type="button"
                onClick={onRescanProjects}
                className="p-1 rounded-md bg-zinc-200/70 dark:bg-zinc-800 hover:bg-zinc-200 dark:hover:bg-zinc-700 text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 transition-colors cursor-pointer"
                title={t(locale, "sidebar.rescanTitle")}
              >
                <RefreshCw className="w-3 h-3" />
              </button>
            </div>

            <div className="relative">
              <Search className="w-3 h-3 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={projectSearch}
                onChange={(e) => setProjectSearch(e.target.value)}
                placeholder={t(locale, "sidebar.searchProjectsPlaceholder")}
                className="w-full pl-7 pr-6 py-1 rounded-md text-[11.5px] bg-white dark:bg-[#0f1115] border border-zinc-200 dark:border-zinc-800 outline-none focus:border-indigo-500/60 select-text"
              />
              {projectSearch && (
                <button
                  type="button"
                  onClick={() => setProjectSearch("")}
                  aria-label={t(locale, "sidebar.clearFilter")}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 rounded text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>

            <div className="max-h-48 overflow-y-auto space-y-0.5 pr-0.5">
              {searchedProjects.map((p) => {
                const active = selectedProjectId === p.id;
                const projModeOpt = p.integrationMode
                  ? getIntegrationModeOption(p.integrationMode, locale)
                  : null;
                return (
                  <div
                    key={p.id}
                    onClick={() => onSelectProjectFilter(active ? null : p.id)}
                    title={
                      p.gitBranch
                        ? `${p.path} (${getProjectBranchTitle(p.gitBranch, locale)})`
                        : p.path
                    }
                    className={`group flex items-center gap-1.5 px-2 py-1 rounded-md text-[11.5px] cursor-pointer transition-colors ${
                      active
                        ? "bg-indigo-500/15 text-zinc-900 dark:text-white font-medium"
                        : "hover:bg-zinc-200/60 dark:hover:bg-zinc-800/70 text-zinc-700 dark:text-zinc-300"
                    }`}
                  >
                    <span
                      className="w-2 h-2 rounded-full shrink-0"
                      style={{ backgroundColor: p.colorHex }}
                    />
                    <span className="truncate flex-1 min-w-0">{p.name}</span>
                    {projModeOpt && (
                      <span
                        className="px-1 py-0.2 rounded text-[9px] font-medium bg-indigo-500/12 text-indigo-600 dark:text-indigo-300 shrink-0"
                        title={t(locale, "sidebar.customModeTitle", {
                          mode: projModeOpt.shortLabel,
                        })}
                      >
                        {projModeOpt.badgeText}
                      </span>
                    )}
                    {p.gitBranch && (
                      <ProjectBranchBadge
                        branch={p.gitBranch}
                        locale={locale}
                        size="xs"
                        maxWidthClass="max-w-[96px]"
                        testId={`project-list-branch-${p.id}`}
                      />
                    )}
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onMentionProject(p);
                      }}
                      className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-zinc-300/70 dark:hover:bg-zinc-700 cursor-pointer"
                      title={t(locale, "sidebar.mentionInChat")}
                    >
                      <MessageSquare className="w-2.5 h-2.5" />
                    </button>
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onRemoveProject(p.id);
                      }}
                      className="opacity-0 group-hover:opacity-100 p-0.5 rounded hover:bg-zinc-300/70 dark:hover:bg-zinc-700 cursor-pointer"
                      title={t(locale, "sidebar.removeFromList")}
                    >
                      <X className="w-2.5 h-2.5" />
                    </button>
                  </div>
                );
              })}
              {searchedProjects.length === 0 && (
                <div className="text-[11px] text-zinc-400 text-center py-2">
                  {t(locale, "sidebar.noMatchingProjects")}
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    );
  },
);
