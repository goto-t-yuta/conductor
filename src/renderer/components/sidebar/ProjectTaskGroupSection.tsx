import React from "react";
import { ChevronDown, ChevronRight, Hand, Loader2 } from "lucide-react";
import type {
  AgentTask,
  AgentTaskStatus,
  IntegrationMode,
  Project,
} from "../../../shared/types.js";
import { t, type UiLocale } from "../../../shared/i18n.js";
import { findProjectForTask } from "../../../shared/mentions.js";
import { getEffectiveProjectMode } from "../../lib/integration-mode.js";
import {
  formatCompletedCountBadge,
  makeProjectGroupCollapseKey,
  type TaskProjectGroup,
  type TaskSidebarSection,
} from "../../lib/task-sidebar.js";
import { getProjectBranchTitle } from "../ProjectBranchBadge.js";
import { SidebarTaskCard } from "./TaskCard.js";

export interface ProjectTaskGroupSectionProps {
  group: TaskProjectGroup;
  section: TaskSidebarSection;
  locale: UiLocale;
  isCollapsed: boolean;
  forceExpanded?: boolean;
  totalCountInGroup?: number;
  onToggleCollapse: (collapseKey: string) => void;
  renderTaskCard: (task: AgentTask) => React.ReactNode;
}

export const ProjectTaskGroupSection: React.FC<ProjectTaskGroupSectionProps> = ({
  group,
  section,
  locale,
  isCollapsed,
  forceExpanded = false,
  totalCountInGroup,
  onToggleCollapse,
  renderTaskCard,
}) => {
  const collapseKey = makeProjectGroupCollapseKey(section, group.groupKey);
  const isExpanded = forceExpanded || !isCollapsed;
  const totalInProject = totalCountInGroup ?? group.tasks.length;
  const countBadgeText = formatCompletedCountBadge(
    group.tasks.length,
    totalInProject,
    forceExpanded,
  );

  const baseGroupTitle = forceExpanded
    ? t(locale, "sidebar.projectGroupMatchTitle", {
        filtered: group.tasks.length,
        total: totalInProject,
      })
    : isExpanded
      ? t(locale, "sidebar.projectGroupCollapseTitle", { name: group.projectName })
      : t(locale, "sidebar.projectGroupExpandTitle", { name: group.projectName });
  const groupTitle = group.gitBranch
    ? `${baseGroupTitle} · ${getProjectBranchTitle(group.gitBranch, locale)}`
    : baseGroupTitle;

  return (
    <div
      data-testid="project-group-section"
      data-project-group={group.groupKey}
      data-section={section}
      className="space-y-1.5"
    >
      <button
        type="button"
        data-testid="project-group-header"
        data-project-group={group.groupKey}
        data-section={section}
        aria-expanded={isExpanded}
        onClick={() => {
          if (!forceExpanded) {
            onToggleCollapse(collapseKey);
          }
        }}
        title={groupTitle}
        className={`w-full flex items-center justify-between gap-1.5 px-1.5 py-1 rounded-lg text-left transition-colors ${
          forceExpanded
            ? "bg-indigo-500/[0.08] dark:bg-indigo-500/[0.14] cursor-default"
            : "hover:bg-zinc-200/55 dark:hover:bg-zinc-800/60 cursor-pointer"
        }`}
      >
        <span className="inline-flex items-center gap-1.5 min-w-0">
          {isExpanded ? (
            <ChevronDown className="w-3 h-3 text-zinc-400 shrink-0" />
          ) : (
            <ChevronRight className="w-3 h-3 text-zinc-400 shrink-0" />
          )}
          <span
            className="w-2 h-2 rounded-full shrink-0"
            style={{ backgroundColor: group.colorHex }}
          />
          <span className="text-[11px] font-semibold text-zinc-700 dark:text-zinc-200 truncate">
            {group.projectName}
          </span>
        </span>
        <span className="inline-flex items-center gap-1 shrink-0">
          {group.needsInputCount > 0 && (
            <span
              data-testid="project-group-needs-input-badge"
              title={t(locale, "sidebar.projectGroupNeedsInputTitle", {
                count: group.needsInputCount,
              })}
              className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[9.5px] font-semibold bg-orange-500/18 text-orange-700 dark:text-orange-300 border border-orange-500/30 tabular-nums"
            >
              <Hand className="w-2.5 h-2.5 shrink-0" />
              {group.needsInputCount}
            </span>
          )}
          {group.runningCount > 0 && (
            <span
              data-testid="project-group-running-badge"
              title={t(locale, "sidebar.projectGroupRunningTitle", {
                count: group.runningCount,
              })}
              className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[9.5px] font-semibold bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 tabular-nums"
            >
              <Loader2 className="w-2.5 h-2.5 animate-spin shrink-0" />
              {group.runningCount}
            </span>
          )}
          {group.needsReviewCount > 0 && (
            <span
              data-testid="project-group-review-badge"
              title={t(locale, "sidebar.projectGroupReviewTitle", {
                count: group.needsReviewCount,
              })}
              className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[9.5px] font-semibold bg-amber-500/15 text-amber-700 dark:text-amber-300 tabular-nums"
            >
              <span className="w-1.5 h-1.5 rounded-full bg-amber-500 shrink-0" />
              {group.needsReviewCount}
            </span>
          )}
          <span
            data-testid="project-group-count"
            title={
              forceExpanded
                ? t(locale, "sidebar.projectGroupMatchTitle", {
                    filtered: group.tasks.length,
                    total: totalInProject,
                  })
                : t(locale, "sidebar.projectGroupTotalTitle", {
                    count: group.tasks.length,
                  })
            }
            className="px-1.5 py-0.5 rounded-full text-[10px] font-medium bg-zinc-200/70 dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 tabular-nums"
          >
            {countBadgeText}
          </span>
        </span>
      </button>

      {isExpanded && (
        <div
          data-testid="project-group-tasks"
          data-project-group={group.groupKey}
          data-section={section}
          className="pl-2 ml-1.5 border-l border-zinc-200/80 dark:border-zinc-800/80 space-y-1.5"
        >
          {group.tasks.map((task) => renderTaskCard(task))}
        </div>
      )}
    </div>
  );
};

export interface SidebarProjectTaskGroupSectionProps {
  group: TaskProjectGroup;
  section: TaskSidebarSection;
  locale: UiLocale;
  isCollapsed: boolean;
  forceExpanded?: boolean;
  totalCountInGroup?: number;
  projects: Project[];
  defaultIntegrationMode: IntegrationMode;
  selectedTaskIdInGroup: string | null;
  onToggleCollapse: (collapseKey: string) => void;
  onSelectTask: (id: string) => void;
  onOpenPreviewUrl: (url: string, task?: AgentTask) => void;
  onMentionTask: (task: AgentTask) => void;
  onUpdateTaskStatus: (taskId: string, status: AgentTaskStatus) => void;
  onStopWorker: (taskId: string) => void;
  onDeleteTask: (taskId: string) => void;
  onLandTask?: (taskId: string, options?: { createPr?: boolean }) => void;
}

function areTaskProjectGroupsEqual(a: TaskProjectGroup, b: TaskProjectGroup): boolean {
  if (a === b) return true;
  if (
    a.groupKey !== b.groupKey ||
    a.projectName !== b.projectName ||
    a.projectId !== b.projectId ||
    a.colorHex !== b.colorHex ||
    a.gitBranch !== b.gitBranch ||
    a.needsInputCount !== b.needsInputCount ||
    a.runningCount !== b.runningCount ||
    a.needsReviewCount !== b.needsReviewCount ||
    a.queuedCount !== b.queuedCount ||
    a.failedCount !== b.failedCount ||
    a.doneCount !== b.doneCount ||
    a.latestCreatedAtMs !== b.latestCreatedAtMs ||
    (a.latestTaskNumber ?? 0) !== (b.latestTaskNumber ?? 0) ||
    a.latestUpdatedAtMs !== b.latestUpdatedAtMs ||
    a.tasks.length !== b.tasks.length
  ) {
    return false;
  }
  for (let i = 0; i < a.tasks.length; i += 1) {
    if (a.tasks[i] !== b.tasks[i]) return false;
  }
  return true;
}

function areSidebarProjectTaskGroupPropsEqual(
  prev: SidebarProjectTaskGroupSectionProps,
  next: SidebarProjectTaskGroupSectionProps,
): boolean {
  return (
    prev.section === next.section &&
    prev.locale === next.locale &&
    prev.isCollapsed === next.isCollapsed &&
    prev.forceExpanded === next.forceExpanded &&
    prev.totalCountInGroup === next.totalCountInGroup &&
    prev.projects === next.projects &&
    prev.defaultIntegrationMode === next.defaultIntegrationMode &&
    prev.selectedTaskIdInGroup === next.selectedTaskIdInGroup &&
    prev.onToggleCollapse === next.onToggleCollapse &&
    prev.onSelectTask === next.onSelectTask &&
    prev.onOpenPreviewUrl === next.onOpenPreviewUrl &&
    prev.onMentionTask === next.onMentionTask &&
    prev.onUpdateTaskStatus === next.onUpdateTaskStatus &&
    prev.onStopWorker === next.onStopWorker &&
    prev.onDeleteTask === next.onDeleteTask &&
    prev.onLandTask === next.onLandTask &&
    areTaskProjectGroupsEqual(prev.group, next.group)
  );
}

/**
 * Memoized project group section that compares group contents structurally
 * (by task object references) and renders SidebarTaskCard directly with stable
 * handlers, preventing untouched project groups from re-rendering when a task
 * in another group changes.
 */
export const SidebarProjectTaskGroupSection: React.FC<SidebarProjectTaskGroupSectionProps> =
  React.memo(function SidebarProjectTaskGroupSection({
    group,
    section,
    locale,
    isCollapsed,
    forceExpanded = false,
    totalCountInGroup,
    projects,
    defaultIntegrationMode,
    selectedTaskIdInGroup,
    onToggleCollapse,
    onSelectTask,
    onOpenPreviewUrl,
    onMentionTask,
    onUpdateTaskStatus,
    onStopWorker,
    onDeleteTask,
    onLandTask,
  }) {
    return ProjectTaskGroupSection({
      group,
      section,
      locale,
      isCollapsed,
      forceExpanded,
      totalCountInGroup,
      onToggleCollapse,
      renderTaskCard: (task) => {
        const proj = findProjectForTask(projects, task);
        return (
          <SidebarTaskCard
            key={task.id}
            task={task}
            colorHex={proj?.colorHex ?? "#6366F1"}
            effectiveMode={getEffectiveProjectMode(proj, defaultIntegrationMode)}
            parentBranch={proj?.gitBranch ?? null}
            locale={locale}
            hideProjectBadge
            isSelected={selectedTaskIdInGroup === task.id}
            onSelectTask={onSelectTask}
            onOpenPreviewUrl={onOpenPreviewUrl}
            onMentionTask={onMentionTask}
            onUpdateTaskStatus={onUpdateTaskStatus}
            onStopWorker={onStopWorker}
            onDeleteTask={onDeleteTask}
            onLandTask={onLandTask}
          />
        );
      },
    });
  }, areSidebarProjectTaskGroupPropsEqual);
