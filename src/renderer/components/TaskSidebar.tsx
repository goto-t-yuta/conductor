import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  FolderPlus,
  Hand,
  Layers,
  ListTodo,
  Search,
  Sparkles,
  X,
} from "lucide-react";
import type { AgentTask, AgentTaskStatus, IntegrationMode, Project } from "../../shared/types.js";
import { t, type UiLocale } from "../../shared/i18n.js";
import { findProjectForTask } from "../../shared/mentions.js";
import { getEffectiveProjectMode } from "../lib/integration-mode.js";
import { isMacDesktopPlatform } from "../lib/platform.js";
import type { QuestionItem } from "../lib/questions.js";
import {
  COMPLETED_TASKS_PAGE_SIZE,
  countTasksByProjectGroup,
  filterCompletedTasks,
  formatCompletedCountBadge,
  groupTasksByProject,
  INITIAL_VISIBLE_COMPLETED_TASKS,
  loadCollapsedProjectGroups,
  loadTaskGroupByProject,
  makeProjectGroupCollapseKey,
  paginateCompletedTasks,
  partitionSidebarTasks,
  saveCollapsedProjectGroups,
  saveTaskGroupByProject,
  toggleCollapsedProjectGroup,
} from "../lib/task-sidebar.js";
import { ProjectFilterSection } from "./sidebar/ProjectFilterSection.js";
import {
  ProjectTaskGroupSection,
  SidebarProjectTaskGroupSection,
  type ProjectTaskGroupSectionProps,
} from "./sidebar/ProjectTaskGroupSection.js";
import { QuestionCard, type QuestionCardProps } from "./sidebar/QuestionCard.js";
import { QuestionsSection } from "./sidebar/QuestionsSection.js";
import { SidebarTaskCard, TaskCard, type TaskCardProps } from "./sidebar/TaskCard.js";

export {
  ProjectTaskGroupSection,
  type ProjectTaskGroupSectionProps,
  QuestionCard,
  type QuestionCardProps,
  TaskCard,
  type TaskCardProps,
};

export interface TaskSidebarProps {
  projects: Project[];
  tasks: AgentTask[];
  questions?: QuestionItem[];
  defaultIntegrationMode?: IntegrationMode;
  locale?: UiLocale;
  selectedProjectId: string | null;
  selectedTaskId: string | null;
  defaultProjectsExpanded?: boolean;
  defaultProjectFilterPopoverOpen?: boolean;
  defaultProjectFilterSearch?: string;
  defaultCompletedExpanded?: boolean;
  defaultCompletedSearch?: string;
  defaultNeedsInputOnly?: boolean;
  defaultGroupByProject?: boolean;
  defaultCollapsedProjectGroups?: readonly string[];
  defaultQuestionsExpanded?: boolean;
  defaultQuestionsSearch?: string;
  onSelectProjectFilter: (id: string | null) => void;
  onAddProject: () => void;
  onScanDirectory: () => void;
  onRescanProjects: () => void;
  onRemoveProject: (id: string) => void;
  onMentionProject: (project: Project) => void;
  onSelectTask: (id: string) => void;
  onSelectQuestion?: (question: QuestionItem) => void;
  onOpenPreviewUrl: (url: string, task?: AgentTask) => void;
  onMentionTask: (task: AgentTask) => void;
  onUpdateTaskStatus: (taskId: string, status: AgentTaskStatus) => void;
  onStopWorker: (taskId: string) => void;
  onDeleteTask: (taskId: string) => void;
  onLandTask?: (taskId: string, options?: { createPr?: boolean }) => void;
}

export const TaskSidebar: React.FC<TaskSidebarProps> = React.memo(function TaskSidebar({
  projects,
  tasks,
  questions = [],
  defaultIntegrationMode = "feature-branch",
  locale = "ja",
  selectedProjectId,
  selectedTaskId,
  defaultProjectsExpanded = false,
  defaultProjectFilterPopoverOpen = false,
  defaultProjectFilterSearch = "",
  defaultCompletedExpanded = false,
  defaultCompletedSearch = "",
  defaultNeedsInputOnly = false,
  defaultGroupByProject,
  defaultCollapsedProjectGroups,
  defaultQuestionsExpanded = true,
  defaultQuestionsSearch = "",
  onSelectProjectFilter,
  onAddProject,
  onScanDirectory,
  onRescanProjects,
  onRemoveProject,
  onMentionProject,
  onSelectTask,
  onSelectQuestion,
  onOpenPreviewUrl,
  onMentionTask,
  onUpdateTaskStatus,
  onStopWorker,
  onDeleteTask,
  onLandTask,
}) {
  const [completedExpanded, setCompletedExpanded] = useState(defaultCompletedExpanded);
  const [completedSearch, setCompletedSearch] = useState(defaultCompletedSearch);
  const [completedVisibleLimit, setCompletedVisibleLimit] = useState<number>(
    INITIAL_VISIBLE_COMPLETED_TASKS,
  );
  const [needsInputOnly, setNeedsInputOnly] = useState(defaultNeedsInputOnly);
  const [groupByProject, setGroupByProject] = useState<boolean>(() =>
    defaultGroupByProject !== undefined ? defaultGroupByProject : loadTaskGroupByProject(),
  );
  const [collapsedProjectGroups, setCollapsedProjectGroups] = useState<Set<string>>(() =>
    defaultCollapsedProjectGroups !== undefined
      ? new Set(defaultCollapsedProjectGroups)
      : loadCollapsedProjectGroups(),
  );
  const [sidebarHeight, setSidebarHeight] = useState<number | null>(null);

  const sidebarRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const el = sidebarRef.current;
    if (!el) return;

    const updateSidebarHeight = () => {
      const nextHeight = Math.round(el.getBoundingClientRect().height);
      if (nextHeight > 0) {
        setSidebarHeight((prev) => (prev === nextHeight ? prev : nextHeight));
      }
    };

    updateSidebarHeight();

    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(updateSidebarHeight);
      observer.observe(el);
      return () => observer.disconnect();
    }

    window.addEventListener("resize", updateSidebarHeight);
    return () => window.removeEventListener("resize", updateSidebarHeight);
  }, []);

  const needsInputCount = useMemo(
    () => tasks.filter((item) => item.status === "needs_input").length,
    [tasks],
  );
  const runningCount = useMemo(
    () => tasks.filter((item) => item.status === "running").length,
    [tasks],
  );

  const handleSelectFilterProject = useCallback(
    (projectId: string | null) => {
      onSelectProjectFilter(projectId);
      if (projectId === null) {
        setNeedsInputOnly(false);
      }
    },
    [onSelectProjectFilter],
  );

  const handleToggleNeedsInputOnly = useCallback(() => {
    setNeedsInputOnly((prev) => !prev);
  }, []);

  const { filteredTasks, activeTasks, completedTasks } = useMemo(
    () => partitionSidebarTasks(tasks, selectedProjectId),
    [tasks, selectedProjectId],
  );
  const filteredNeedsInputCount = useMemo(
    () => activeTasks.filter((item) => item.status === "needs_input").length,
    [activeTasks],
  );
  const effectiveNeedsInputOnly = needsInputOnly && needsInputCount > 0;
  const visibleActiveTasks = useMemo(
    () =>
      effectiveNeedsInputOnly
        ? activeTasks.filter((item) => item.status === "needs_input")
        : activeTasks,
    [activeTasks, effectiveNeedsInputOnly],
  );
  const hasCompletedQuery = completedExpanded && completedSearch.trim().length > 0;
  const filteredCompletedTasks = useMemo(
    () => (completedExpanded ? filterCompletedTasks(completedTasks, completedSearch) : []),
    [completedExpanded, completedTasks, completedSearch],
  );
  const { items: visibleCompletedTasks, remainingCount: remainingCompletedCount } = useMemo(
    () =>
      completedExpanded
        ? paginateCompletedTasks(filteredCompletedTasks, completedVisibleLimit, hasCompletedQuery)
        : { items: [] as AgentTask[], remainingCount: 0 },
    [completedExpanded, filteredCompletedTasks, completedVisibleLimit, hasCompletedQuery],
  );
  const completedBadgeText = formatCompletedCountBadge(
    completedExpanded ? filteredCompletedTasks.length : completedTasks.length,
    completedTasks.length,
    hasCompletedQuery,
  );
  const activeProjectGroups = useMemo(
    () => (groupByProject ? groupTasksByProject(visibleActiveTasks, projects, locale, tasks) : []),
    [groupByProject, visibleActiveTasks, projects, locale, tasks],
  );
  const completedProjectGroups = useMemo(
    () =>
      completedExpanded && groupByProject
        ? groupTasksByProject(visibleCompletedTasks, projects, locale, tasks)
        : [],
    [completedExpanded, groupByProject, visibleCompletedTasks, projects, locale, tasks],
  );
  const completedTotalByGroup = useMemo(
    () =>
      completedExpanded && groupByProject
        ? countTasksByProjectGroup(completedTasks, projects)
        : new Map<string, number>(),
    [completedExpanded, groupByProject, completedTasks, projects],
  );

  useEffect(() => {
    setCompletedVisibleLimit(INITIAL_VISIBLE_COMPLETED_TASKS);
  }, [selectedProjectId]);

  const handleToggleCompletedExpanded = useCallback(() => {
    setCompletedExpanded((prev) => {
      if (prev) {
        setCompletedVisibleLimit(INITIAL_VISIBLE_COMPLETED_TASKS);
      }
      return !prev;
    });
  }, []);

  const handleLoadMoreCompleted = useCallback(() => {
    setCompletedVisibleLimit((prev) => prev + COMPLETED_TASKS_PAGE_SIZE);
  }, []);

  const handleShowAllCompleted = useCallback(() => {
    setCompletedVisibleLimit(filteredCompletedTasks.length);
  }, [filteredCompletedTasks.length]);

  const handleToggleGroupByProject = useCallback(() => {
    setGroupByProject((prev) => {
      const next = !prev;
      saveTaskGroupByProject(next);
      return next;
    });
  }, []);

  const handleToggleProjectGroupCollapse = useCallback((collapseKey: string) => {
    setCollapsedProjectGroups((prev) => {
      const next = toggleCollapsedProjectGroup(prev, collapseKey);
      saveCollapsedProjectGroups(next);
      return next;
    });
  }, []);

  const renderFlatTaskCard = (task: AgentTask) => {
    const proj = findProjectForTask(projects, task);
    return (
      <SidebarTaskCard
        key={task.id}
        task={task}
        colorHex={proj?.colorHex ?? "#6366F1"}
        effectiveMode={getEffectiveProjectMode(proj, defaultIntegrationMode)}
        parentBranch={proj?.gitBranch ?? null}
        locale={locale}
        hideProjectBadge={false}
        isSelected={selectedTaskId === task.id}
        onSelectTask={onSelectTask}
        onOpenPreviewUrl={onOpenPreviewUrl}
        onMentionTask={onMentionTask}
        onUpdateTaskStatus={onUpdateTaskStatus}
        onStopWorker={onStopWorker}
        onDeleteTask={onDeleteTask}
        onLandTask={onLandTask}
      />
    );
  };

  return (
    <aside
      ref={sidebarRef}
      className="flex flex-col h-full bg-zinc-50 dark:bg-[#13161c] border-r border-zinc-200/80 dark:border-zinc-800/90"
    >
      {/* Header with space for macOS traffic lights when running on darwin */}
      <div
        className={`drag-region h-11 flex items-center justify-between gap-1 ${
          isMacDesktopPlatform() ? "pl-[74px]" : "pl-3"
        } pr-2 border-b border-zinc-200/70 dark:border-zinc-800/80 shrink-0 min-w-0`}
      >
        <div className="flex items-center gap-1 min-w-0">
          <ListTodo className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
          <span className="text-[12.5px] font-semibold truncate whitespace-nowrap">
            {t(locale, "sidebar.tasks")}
          </span>
          {runningCount > 0 && (
            <span className="px-1.5 py-0.5 text-[10px] font-semibold rounded-full bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 shrink-0 whitespace-nowrap">
              {runningCount}
            </span>
          )}
          {needsInputCount > 0 && (
            <button
              type="button"
              data-testid="sidebar-needs-input-badge"
              aria-pressed={effectiveNeedsInputOnly}
              onClick={handleToggleNeedsInputOnly}
              title={t(locale, "sidebar.needsInputBadgeTitle", { count: needsInputCount })}
              className={`no-drag inline-flex items-center gap-0.5 px-1.5 py-0.5 text-[10px] font-semibold rounded-full border shrink-0 whitespace-nowrap transition-colors cursor-pointer ${
                effectiveNeedsInputOnly
                  ? "bg-orange-500 text-white border-orange-500"
                  : "bg-orange-500/15 text-orange-700 dark:text-orange-300 border-orange-500/35 hover:bg-orange-500/25"
              }`}
            >
              <Hand className="w-2.5 h-2.5 shrink-0" />
              <span className="tabular-nums">{needsInputCount}</span>
            </button>
          )}
        </div>
        <div className="no-drag flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            data-testid="toggle-project-grouping"
            aria-pressed={groupByProject}
            aria-label={t(locale, "sidebar.groupByProjectAria")}
            onClick={handleToggleGroupByProject}
            title={
              groupByProject
                ? t(locale, "sidebar.groupByProjectOnTitle")
                : t(locale, "sidebar.groupByProjectOffTitle")
            }
            className={`p-1 rounded-md transition-colors cursor-pointer ${
              groupByProject
                ? "bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 hover:bg-indigo-500/25"
                : "text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/60 dark:hover:bg-zinc-800"
            }`}
          >
            <Layers className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={onAddProject}
            title={t(locale, "sidebar.addProjectTitle")}
            className="p-1 rounded-md text-zinc-500 hover:text-zinc-900 dark:hover:text-zinc-100 hover:bg-zinc-200/60 dark:hover:bg-zinc-800 transition-colors cursor-pointer"
          >
            <FolderPlus className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>

      {/* Compact Auto-Discovered Projects Section */}
      <ProjectFilterSection
        projects={projects}
        tasks={tasks}
        locale={locale}
        selectedProjectId={selectedProjectId}
        needsInputCount={needsInputCount}
        filteredNeedsInputCount={filteredNeedsInputCount}
        effectiveNeedsInputOnly={effectiveNeedsInputOnly}
        defaultProjectsExpanded={defaultProjectsExpanded}
        defaultProjectFilterPopoverOpen={defaultProjectFilterPopoverOpen}
        defaultProjectFilterSearch={defaultProjectFilterSearch}
        onSelectProjectFilter={onSelectProjectFilter}
        onSelectFilterProject={handleSelectFilterProject}
        onToggleNeedsInputOnly={handleToggleNeedsInputOnly}
        onAddProject={onAddProject}
        onScanDirectory={onScanDirectory}
        onRescanProjects={onRescanProjects}
        onRemoveProject={onRemoveProject}
        onMentionProject={onMentionProject}
      />

      {/* Tasks List */}
      <div className="flex-1 min-h-0 overflow-y-auto p-2.5 space-y-3">
        {filteredTasks.length === 0 ? (
          <div className="flex flex-col items-center justify-center text-center px-4 pt-12 gap-2">
            <Sparkles className="w-6 h-6 text-zinc-300 dark:text-zinc-700" />
            <div className="text-[12.5px] font-medium text-zinc-500 dark:text-zinc-400">
              {t(locale, "sidebar.noTasksTitle")}
            </div>
            <p className="text-[11.5px] text-zinc-400 dark:text-zinc-500 leading-relaxed">
              {t(locale, "sidebar.noTasksDescription")}
            </p>
            {selectedProjectId !== null && (
              <button
                type="button"
                data-testid="empty-tasks-clear-project-filter"
                onClick={() => handleSelectFilterProject(null)}
                className="mt-1 px-2.5 py-1 rounded-full text-[11px] font-medium bg-indigo-500/12 text-indigo-600 dark:text-indigo-400 hover:bg-indigo-500/20 transition-colors cursor-pointer"
              >
                {t(locale, "sidebar.projectFilterShowAllBtn")}
              </button>
            )}
          </div>
        ) : (
          <>
            {(visibleActiveTasks.length > 0 || effectiveNeedsInputOnly) && (
              <div className="space-y-1.5">
                <div className="flex items-center justify-between px-1">
                  <span className="text-[10px] font-semibold tracking-wider text-zinc-400 uppercase">
                    {effectiveNeedsInputOnly
                      ? t(locale, "sidebar.needsInputFilter")
                      : t(locale, "sidebar.activeAndReview")}
                  </span>
                  <span className="text-[10px] text-zinc-400 tabular-nums">
                    {visibleActiveTasks.length}
                  </span>
                </div>
                {visibleActiveTasks.length === 0 && effectiveNeedsInputOnly ? (
                  <div className="rounded-lg border border-dashed border-zinc-200 dark:border-zinc-800 px-3 py-4 text-center space-y-1.5">
                    <div className="text-[11px] text-zinc-400">
                      {t(locale, "sidebar.noMatchingNeedsInput")}
                    </div>
                    <button
                      type="button"
                      onClick={() => setNeedsInputOnly(false)}
                      className="text-[11px] font-medium text-indigo-600 dark:text-indigo-400 hover:underline cursor-pointer"
                    >
                      {t(locale, "sidebar.clearFilterBtn")}
                    </button>
                  </div>
                ) : groupByProject ? (
                  <div className="space-y-2" data-testid="active-project-groups">
                    {activeProjectGroups.map((group) => {
                      const collapseKey = makeProjectGroupCollapseKey("active", group.groupKey);
                      const selectedTaskIdInGroup =
                        selectedTaskId && group.tasks.some((item) => item.id === selectedTaskId)
                          ? selectedTaskId
                          : null;
                      return (
                        <SidebarProjectTaskGroupSection
                          key={collapseKey}
                          group={group}
                          section="active"
                          locale={locale}
                          isCollapsed={collapsedProjectGroups.has(collapseKey)}
                          projects={projects}
                          defaultIntegrationMode={defaultIntegrationMode}
                          selectedTaskIdInGroup={selectedTaskIdInGroup}
                          onToggleCollapse={handleToggleProjectGroupCollapse}
                          onSelectTask={onSelectTask}
                          onOpenPreviewUrl={onOpenPreviewUrl}
                          onMentionTask={onMentionTask}
                          onUpdateTaskStatus={onUpdateTaskStatus}
                          onStopWorker={onStopWorker}
                          onDeleteTask={onDeleteTask}
                          onLandTask={onLandTask}
                        />
                      );
                    })}
                  </div>
                ) : (
                  visibleActiveTasks.map(renderFlatTaskCard)
                )}
              </div>
            )}

            {completedTasks.length > 0 && (
              <div className="space-y-1.5 pt-1 border-t border-zinc-200/70 dark:border-zinc-800/80">
                <button
                  type="button"
                  aria-expanded={completedExpanded}
                  onClick={handleToggleCompletedExpanded}
                  className="w-full flex items-center justify-between px-1 py-0.5 rounded-md text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200 hover:bg-zinc-200/40 dark:hover:bg-zinc-800/40 transition-colors cursor-pointer"
                >
                  <span className="inline-flex items-center gap-1 text-[10px] font-semibold tracking-wider uppercase">
                    {completedExpanded ? (
                      <ChevronDown className="w-3 h-3 shrink-0" />
                    ) : (
                      <ChevronRight className="w-3 h-3 shrink-0" />
                    )}
                    <span>{t(locale, "sidebar.completed")}</span>
                  </span>
                  <span
                    data-testid="completed-count-badge"
                    className="px-1.5 py-0.5 text-[10px] font-semibold rounded-full bg-emerald-500/12 text-emerald-600 dark:text-emerald-400 tabular-nums"
                  >
                    {completedBadgeText}
                  </span>
                </button>

                {completedExpanded && (
                  <div className="space-y-1.5">
                    <div className="relative">
                      <Search className="w-3 h-3 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        type="text"
                        value={completedSearch}
                        onChange={(e) => setCompletedSearch(e.target.value)}
                        placeholder={t(locale, "sidebar.searchCompletedPlaceholder")}
                        aria-label={t(locale, "sidebar.searchCompletedAria")}
                        title={t(locale, "sidebar.searchCompletedTitle")}
                        className="w-full pl-7 pr-7 py-1 rounded-md text-[11.5px] bg-white dark:bg-[#0f1115] border border-zinc-200 dark:border-zinc-800 outline-none focus:border-indigo-500/60 select-text"
                      />
                      {hasCompletedQuery && (
                        <button
                          type="button"
                          onClick={() => setCompletedSearch("")}
                          aria-label={t(locale, "sidebar.clearFilter")}
                          title={t(locale, "sidebar.clearFilter")}
                          className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 rounded text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 hover:bg-zinc-200/60 dark:hover:bg-zinc-800 cursor-pointer"
                        >
                          <X className="w-3 h-3" />
                        </button>
                      )}
                    </div>

                    {hasCompletedQuery && (
                      <div className="flex items-center justify-between px-1 text-[10.5px] text-zinc-400 tabular-nums">
                        <span>
                          {t(locale, "sidebar.showingCount", {
                            filtered: filteredCompletedTasks.length,
                            total: completedTasks.length,
                          })}
                        </span>
                      </div>
                    )}

                    {filteredCompletedTasks.length === 0 ? (
                      <div className="rounded-lg border border-dashed border-zinc-200 dark:border-zinc-800 px-3 py-3 text-center space-y-1">
                        <div className="text-[11px] text-zinc-400 dark:text-zinc-500">
                          {t(locale, "sidebar.noMatchingCompleted")}
                        </div>
                        {hasCompletedQuery && (
                          <button
                            type="button"
                            onClick={() => setCompletedSearch("")}
                            className="text-[10.5px] font-medium text-indigo-500 hover:text-indigo-600 dark:hover:text-indigo-400 cursor-pointer"
                          >
                            {t(locale, "sidebar.clearFilterBtn")}
                          </button>
                        )}
                      </div>
                    ) : groupByProject ? (
                      <div className="space-y-2" data-testid="completed-project-groups">
                        {completedProjectGroups.map((group) => {
                          const collapseKey = makeProjectGroupCollapseKey(
                            "completed",
                            group.groupKey,
                          );
                          const selectedTaskIdInGroup =
                            selectedTaskId && group.tasks.some((item) => item.id === selectedTaskId)
                              ? selectedTaskId
                              : null;
                          return (
                            <SidebarProjectTaskGroupSection
                              key={collapseKey}
                              group={group}
                              section="completed"
                              locale={locale}
                              isCollapsed={collapsedProjectGroups.has(collapseKey)}
                              forceExpanded={hasCompletedQuery}
                              totalCountInGroup={completedTotalByGroup.get(group.groupKey)}
                              projects={projects}
                              defaultIntegrationMode={defaultIntegrationMode}
                              selectedTaskIdInGroup={selectedTaskIdInGroup}
                              onToggleCollapse={handleToggleProjectGroupCollapse}
                              onSelectTask={onSelectTask}
                              onOpenPreviewUrl={onOpenPreviewUrl}
                              onMentionTask={onMentionTask}
                              onUpdateTaskStatus={onUpdateTaskStatus}
                              onStopWorker={onStopWorker}
                              onDeleteTask={onDeleteTask}
                              onLandTask={onLandTask}
                            />
                          );
                        })}
                      </div>
                    ) : (
                      visibleCompletedTasks.map(renderFlatTaskCard)
                    )}

                    {remainingCompletedCount > 0 && (
                      <div
                        data-testid="completed-pagination-bar"
                        className="flex items-center justify-center gap-1.5 pt-1"
                      >
                        <button
                          type="button"
                          data-testid="completed-load-more-btn"
                          onClick={handleLoadMoreCompleted}
                          className="flex-1 px-2.5 py-1.5 rounded-md text-[11px] font-medium bg-zinc-200/70 dark:bg-zinc-800/80 hover:bg-zinc-200 dark:hover:bg-zinc-700/80 text-zinc-700 dark:text-zinc-300 transition-colors cursor-pointer"
                        >
                          {t(locale, "sidebar.loadMoreCompleted", {
                            count: remainingCompletedCount,
                          })}
                        </button>
                        {remainingCompletedCount > COMPLETED_TASKS_PAGE_SIZE && (
                          <button
                            type="button"
                            data-testid="completed-show-all-btn"
                            onClick={handleShowAllCompleted}
                            className="px-2 py-1.5 rounded-md text-[10.5px] font-medium text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200 hover:bg-zinc-200/60 dark:hover:bg-zinc-800/70 transition-colors cursor-pointer shrink-0"
                          >
                            {t(locale, "sidebar.showAllCompleted")}
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>

      {/* Bottom Questions History & Progress Section */}
      <QuestionsSection
        questions={questions}
        projects={projects}
        tasks={tasks}
        locale={locale}
        sidebarRef={sidebarRef}
        sidebarHeight={sidebarHeight}
        defaultQuestionsExpanded={defaultQuestionsExpanded}
        defaultQuestionsSearch={defaultQuestionsSearch}
        onSelectQuestion={onSelectQuestion}
      />
    </aside>
  );
});
