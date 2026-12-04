import React, { useCallback, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Loader2, MessagesSquare, Search, X } from "lucide-react";
import type { AgentTask, Project } from "../../../shared/types.js";
import { t, type UiLocale } from "../../../shared/i18n.js";
import { useDragResize } from "../../hooks/useDragResize.js";
import {
  INITIAL_VISIBLE_QUESTIONS,
  QUESTIONS_PAGE_SIZE,
  filterQuestions,
  paginateQuestions,
  summarizeQuestions,
  type QuestionItem,
} from "../../lib/questions.js";
import {
  QUESTIONS_SECTION_MAX_HEIGHT_RATIO,
  QUESTIONS_SECTION_MIN_HEIGHT,
  clampQuestionsSectionHeight,
  formatCompletedCountBadge,
  loadQuestionsSectionHeight,
  saveQuestionsSectionHeight,
} from "../../lib/task-sidebar.js";
import { QuestionCard } from "./QuestionCard.js";

export interface QuestionsSectionProps {
  questions: QuestionItem[];
  projects: Project[];
  tasks: AgentTask[];
  locale: UiLocale;
  sidebarRef: React.RefObject<HTMLElement | null>;
  sidebarHeight: number | null;
  defaultQuestionsExpanded?: boolean;
  defaultQuestionsSearch?: string;
  onSelectQuestion?: (question: QuestionItem) => void;
}

interface ResizeSession {
  measuredSidebarHeight: number | undefined;
  measuredQuestionsHeight: number;
  latestHeight: number | null;
  didMove: boolean;
}

export const QuestionsSection: React.FC<QuestionsSectionProps> = React.memo(
  function QuestionsSection({
    questions,
    projects,
    tasks,
    locale,
    sidebarRef,
    sidebarHeight,
    defaultQuestionsExpanded = true,
    defaultQuestionsSearch = "",
    onSelectQuestion,
  }) {
    const [questionsExpanded, setQuestionsExpanded] = useState(defaultQuestionsExpanded);
    const [questionsSearch, setQuestionsSearch] = useState(defaultQuestionsSearch);
    const [questionsVisibleLimit, setQuestionsVisibleLimit] = useState<number>(
      INITIAL_VISIBLE_QUESTIONS,
    );
    const [questionsHeight, setQuestionsHeight] = useState<number | null>(() =>
      loadQuestionsSectionHeight(),
    );
    const [isResizingQuestions, setIsResizingQuestions] = useState(false);

    const questionsSectionRef = useRef<HTMLDivElement | null>(null);
    const resizeSessionRef = useRef<ResizeSession | null>(null);

    const resolvedQuestionsHeight =
      questionsExpanded && questionsHeight !== null
        ? clampQuestionsSectionHeight(questionsHeight, sidebarHeight)
        : null;

    const startQuestionsDragResize = useDragResize({
      axis: "y",
      cursor: "row-resize",
      onStart: () => {
        const measuredSidebarHeight =
          sidebarRef.current?.getBoundingClientRect().height || sidebarHeight || undefined;
        const measuredQuestionsHeight =
          questionsSectionRef.current?.getBoundingClientRect().height ||
          resolvedQuestionsHeight ||
          QUESTIONS_SECTION_MIN_HEIGHT;
        resizeSessionRef.current = {
          measuredSidebarHeight,
          measuredQuestionsHeight,
          latestHeight: null,
          didMove: false,
        };
        setIsResizingQuestions(true);
      },
      onResize: (deltaPx) => {
        const session = resizeSessionRef.current;
        if (!session) return;
        const dy = -deltaPx;
        if (!session.didMove && Math.abs(dy) < 2) return;
        session.didMove = true;
        const currentSidebarHeight =
          sidebarRef.current?.getBoundingClientRect().height || session.measuredSidebarHeight;
        const nextHeight = clampQuestionsSectionHeight(
          session.measuredQuestionsHeight + dy,
          currentSidebarHeight,
        );
        session.latestHeight = nextHeight;
        setQuestionsHeight(nextHeight);
      },
      onEnd: () => {
        const session = resizeSessionRef.current;
        resizeSessionRef.current = null;
        setIsResizingQuestions(false);
        if (session && session.didMove && session.latestHeight !== null) {
          const currentSidebarHeight =
            sidebarRef.current?.getBoundingClientRect().height || session.measuredSidebarHeight;
          saveQuestionsSectionHeight(session.latestHeight, undefined, currentSidebarHeight);
        }
      },
    });

    const startQuestionsResize = useCallback(
      (e: React.MouseEvent<HTMLDivElement>) => {
        if (e.button !== 0 || !questionsExpanded) return;
        startQuestionsDragResize(e);
      },
      [questionsExpanded, startQuestionsDragResize],
    );

    const resetQuestionsHeight = useCallback((e: React.MouseEvent<HTMLDivElement>) => {
      e.preventDefault();
      setQuestionsHeight(null);
      saveQuestionsSectionHeight(null);
    }, []);

    const handleQuestionsResizeKeyDown = useCallback(
      (e: React.KeyboardEvent<HTMLDivElement>) => {
        if (!questionsExpanded) return;
        const currentSidebarHeight =
          sidebarRef.current?.getBoundingClientRect().height || sidebarHeight || undefined;
        const baseHeight =
          questionsSectionRef.current?.getBoundingClientRect().height ||
          resolvedQuestionsHeight ||
          QUESTIONS_SECTION_MIN_HEIGHT;

        if (e.key === "ArrowUp" || e.key === "ArrowDown") {
          e.preventDefault();
          const delta = e.key === "ArrowUp" ? 20 : -20;
          const nextHeight = clampQuestionsSectionHeight(baseHeight + delta, currentSidebarHeight);
          setQuestionsHeight(nextHeight);
          saveQuestionsSectionHeight(nextHeight, undefined, currentSidebarHeight);
        } else if (e.key === "Home" || e.key === "Escape") {
          e.preventDefault();
          setQuestionsHeight(null);
          saveQuestionsSectionHeight(null);
        }
      },
      [questionsExpanded, resolvedQuestionsHeight, sidebarHeight, sidebarRef],
    );

    const questionSummary = useMemo(() => summarizeQuestions(questions), [questions]);
    const hasQuestionsQuery = questionsSearch.trim().length > 0;
    const filteredQuestions = useMemo(
      () =>
        hasQuestionsQuery
          ? filterQuestions(questions, questionsSearch, { projects, tasks })
          : questions,
      [questions, questionsSearch, hasQuestionsQuery, projects, tasks],
    );
    const { items: visibleQuestions, remainingCount: remainingQuestionsCount } = useMemo(
      () => paginateQuestions(filteredQuestions, questionsVisibleLimit, hasQuestionsQuery),
      [filteredQuestions, questionsVisibleLimit, hasQuestionsQuery],
    );
    const questionsBadgeText = formatCompletedCountBadge(
      filteredQuestions.length,
      questionSummary.totalCount,
      hasQuestionsQuery,
    );

    const handleToggleQuestionsExpanded = useCallback(() => {
      setQuestionsExpanded((prev) => {
        if (prev) {
          setQuestionsVisibleLimit(INITIAL_VISIBLE_QUESTIONS);
        }
        return !prev;
      });
    }, []);

    const handleLoadMoreQuestions = useCallback(() => {
      setQuestionsVisibleLimit((prev) => prev + QUESTIONS_PAGE_SIZE);
    }, []);

    const handleShowAllQuestions = useCallback(() => {
      setQuestionsVisibleLimit(filteredQuestions.length);
    }, [filteredQuestions.length]);

    return (
      <div
        ref={questionsSectionRef}
        data-testid="questions-section"
        style={
          resolvedQuestionsHeight !== null
            ? {
                height: `${resolvedQuestionsHeight}px`,
                maxHeight: `${Math.round(QUESTIONS_SECTION_MAX_HEIGHT_RATIO * 100)}%`,
              }
            : undefined
        }
        className="shrink-0 min-h-0 border-t border-zinc-200/80 dark:border-zinc-800/90 bg-zinc-50/90 dark:bg-[#11141a] flex flex-col"
      >
        {questionsExpanded && (
          <div
            role="separator"
            aria-orientation="horizontal"
            aria-label={t(locale, "sidebar.questionsResizeAria")}
            tabIndex={0}
            data-testid="questions-resize-handle"
            onMouseDown={startQuestionsResize}
            onDoubleClick={resetQuestionsHeight}
            onKeyDown={handleQuestionsResizeKeyDown}
            title={t(locale, "sidebar.questionsResizeTitle")}
            className={`group h-1.5 shrink-0 cursor-row-resize select-none transition-colors flex items-center justify-center focus-visible:outline-none focus-visible:bg-indigo-500/35 ${
              isResizingQuestions
                ? "bg-indigo-500/35"
                : "hover:bg-indigo-500/25"
            }`}
          >
            <div
              className={`h-[2px] w-8 rounded-full transition-colors ${
                isResizingQuestions
                  ? "bg-indigo-500/80"
                  : "bg-zinc-300/60 dark:bg-zinc-700/70 group-hover:bg-indigo-500/70"
              }`}
            />
          </div>
        )}
        <button
          type="button"
          aria-expanded={questionsExpanded}
          data-testid="questions-toggle-button"
          onClick={handleToggleQuestionsExpanded}
          className={`shrink-0 px-3 ${
            questionsExpanded ? "pt-1 pb-2" : "py-2"
          } flex items-center justify-between gap-1.5 text-left hover:bg-zinc-200/40 dark:hover:bg-zinc-800/40 transition-colors cursor-pointer`}
        >
          <span className="inline-flex items-center gap-1.5 min-w-0">
            {questionsExpanded ? (
              <ChevronDown className="w-3 h-3 text-zinc-400 shrink-0" />
            ) : (
              <ChevronRight className="w-3 h-3 text-zinc-400 shrink-0" />
            )}
            <MessagesSquare className="w-3.5 h-3.5 text-indigo-500 shrink-0" />
            <span className="text-[12px] font-semibold text-zinc-800 dark:text-zinc-200 truncate">
              {t(locale, "sidebar.questions")}
            </span>
            {questionSummary.totalCount > 0 && (
              <span
                data-testid="questions-count-badge"
                className="text-[10.5px] text-zinc-400 tabular-nums"
              >
                {questionsBadgeText}
              </span>
            )}
          </span>
          <span className="inline-flex items-center gap-1 shrink-0">
            {questionSummary.activeCount > 0 && (
              <span
                title={t(locale, "sidebar.questionsActiveTitle", {
                  count: questionSummary.activeCount,
                })}
                className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-semibold rounded-full bg-indigo-500/15 text-indigo-600 dark:text-indigo-400 tabular-nums"
              >
                <Loader2 className="w-2.5 h-2.5 animate-spin" />
                {questionSummary.activeCount}
              </span>
            )}
            {questionSummary.unreadCount > 0 && (
              <span
                title={t(locale, "sidebar.questionsUnreadTitle", {
                  count: questionSummary.unreadCount,
                })}
                className="inline-flex items-center gap-1 px-1.5 py-0.5 text-[10px] font-semibold rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 tabular-nums"
              >
                <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
                {questionSummary.unreadCount}
              </span>
            )}
          </span>
        </button>

        {questionsExpanded && (questions.length > 0 || hasQuestionsQuery) && (
          <div className="shrink-0 px-2.5 pb-1.5 space-y-1">
            <div className="relative">
              <Search className="w-3 h-3 text-zinc-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                data-testid="questions-search-input"
                value={questionsSearch}
                onChange={(e) => setQuestionsSearch(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Escape" && questionsSearch) {
                    e.preventDefault();
                    setQuestionsSearch("");
                  }
                }}
                placeholder={t(locale, "sidebar.searchQuestionsPlaceholder")}
                aria-label={t(locale, "sidebar.searchQuestionsAria")}
                title={t(locale, "sidebar.searchQuestionsTitle")}
                className="w-full pl-7 pr-7 py-1 rounded-md text-[11.5px] bg-white dark:bg-[#0f1115] border border-zinc-200 dark:border-zinc-800 outline-none focus:border-indigo-500/60 select-text"
              />
              {hasQuestionsQuery && (
                <button
                  type="button"
                  data-testid="questions-search-clear"
                  onClick={() => setQuestionsSearch("")}
                  aria-label={t(locale, "sidebar.clearFilter")}
                  title={t(locale, "sidebar.clearFilter")}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 rounded text-zinc-400 hover:text-zinc-700 dark:hover:text-zinc-200 hover:bg-zinc-200/60 dark:hover:bg-zinc-800 cursor-pointer"
                >
                  <X className="w-3 h-3" />
                </button>
              )}
            </div>

            {hasQuestionsQuery && (
              <div
                data-testid="questions-search-count"
                className="flex items-center justify-between px-1 text-[10.5px] text-zinc-400 tabular-nums"
              >
                <span>
                  {t(locale, "sidebar.showingCount", {
                    filtered: filteredQuestions.length,
                    total: questions.length,
                  })}
                </span>
              </div>
            )}
          </div>
        )}

        {questionsExpanded && (
          <div
            data-testid="questions-list-container"
            className={`${
              resolvedQuestionsHeight !== null ? "flex-1 min-h-0" : "max-h-[38vh]"
            } overflow-y-auto px-2.5 pb-2.5 pt-0.5 space-y-1.5`}
          >
            {questions.length === 0 ? (
              <div className="px-2 py-2 text-[11px] text-zinc-400 dark:text-zinc-500 text-center">
                {t(locale, "sidebar.questionsEmpty")}
              </div>
            ) : filteredQuestions.length === 0 ? (
              <div
                data-testid="questions-search-empty"
                className="rounded-lg border border-dashed border-zinc-200 dark:border-zinc-800 px-3 py-3 text-center space-y-1"
              >
                <div className="text-[11px] text-zinc-400 dark:text-zinc-500">
                  {t(locale, "sidebar.noMatchingQuestions")}
                </div>
                {hasQuestionsQuery && (
                  <button
                    type="button"
                    data-testid="questions-search-clear-empty"
                    onClick={() => setQuestionsSearch("")}
                    className="text-[10.5px] font-medium text-indigo-500 hover:text-indigo-600 dark:hover:text-indigo-400 cursor-pointer"
                  >
                    {t(locale, "sidebar.clearFilterBtn")}
                  </button>
                )}
              </div>
            ) : (
              <>
                {visibleQuestions.map((item) => (
                  <QuestionCard
                    key={item.id}
                    item={item}
                    locale={locale}
                    onSelect={onSelectQuestion}
                  />
                ))}
                {remainingQuestionsCount > 0 && (
                  <div
                    data-testid="questions-pagination-bar"
                    className="flex items-center justify-center gap-1.5 pt-1"
                  >
                    <button
                      type="button"
                      data-testid="questions-load-more-btn"
                      onClick={handleLoadMoreQuestions}
                      className="flex-1 px-2.5 py-1.5 rounded-md text-[11px] font-medium bg-zinc-200/70 dark:bg-zinc-800/80 hover:bg-zinc-200 dark:hover:bg-zinc-700/80 text-zinc-700 dark:text-zinc-300 transition-colors cursor-pointer"
                    >
                      {t(locale, "sidebar.loadMoreCompleted", {
                        count: remainingQuestionsCount,
                      })}
                    </button>
                    {remainingQuestionsCount > QUESTIONS_PAGE_SIZE && (
                      <button
                        type="button"
                        data-testid="questions-show-all-btn"
                        onClick={handleShowAllQuestions}
                        className="px-2 py-1.5 rounded-md text-[10.5px] font-medium text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200 hover:bg-zinc-200/60 dark:hover:bg-zinc-800/70 transition-colors cursor-pointer shrink-0"
                      >
                        {t(locale, "sidebar.showAllCompleted")}
                      </button>
                    )}
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>
    );
  },
);
