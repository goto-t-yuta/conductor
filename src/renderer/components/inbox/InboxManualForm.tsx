import React from "react";
import { AlertTriangle, Loader2, X } from "lucide-react";
import type { InboxItemPriority } from "../../../shared/inbox.js";
import { t, type UiLocale } from "../../../shared/i18n.js";
import type { ManualItemDraft } from "./inbox-helpers.js";

export interface InboxManualFormProps {
  locale: UiLocale;
  draft: ManualItemDraft;
  submitting: boolean;
  error: string | null;
  onChangeDraft: React.Dispatch<React.SetStateAction<ManualItemDraft>>;
  onSubmit: (e: React.FormEvent) => void;
  onCancel: () => void;
}

export const InboxManualForm: React.FC<InboxManualFormProps> = ({
  locale,
  draft,
  submitting,
  error,
  onChangeDraft,
  onSubmit,
  onCancel,
}) => (
  <form
    data-testid="inbox-manual-form"
    onSubmit={onSubmit}
    className="rounded-xl border border-indigo-500/35 bg-indigo-500/[0.04] dark:bg-indigo-500/[0.06] p-4 space-y-3"
  >
    <div className="flex items-center justify-between gap-2">
      <h3 className="text-[13px] font-semibold text-zinc-900 dark:text-zinc-100">
        {t(locale, "inbox.manualFormTitle")}
      </h3>
      <button
        type="button"
        onClick={onCancel}
        aria-label={t(locale, "common.close")}
        className="p-1 rounded-md hover:bg-zinc-200/70 dark:hover:bg-zinc-800 text-zinc-500 cursor-pointer"
      >
        <X className="w-3.5 h-3.5" />
      </button>
    </div>

    <div className="grid grid-cols-1 sm:grid-cols-12 gap-2.5">
      <div className="sm:col-span-6 space-y-1">
        <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
          {t(locale, "inbox.fieldTitle")} *
        </label>
        <input
          type="text"
          required
          data-testid="inbox-manual-title"
          value={draft.title}
          onChange={(e) => onChangeDraft((prev) => ({ ...prev, title: e.target.value }))}
          placeholder={t(locale, "inbox.fieldTitlePlaceholder")}
          className="w-full px-2.5 py-1.5 rounded-lg text-[12px] bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 outline-none focus:border-indigo-500"
        />
      </div>

      <div className="sm:col-span-3 space-y-1">
        <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
          {t(locale, "inbox.fieldSource")}
        </label>
        <input
          type="text"
          data-testid="inbox-manual-source"
          value={draft.source}
          onChange={(e) => onChangeDraft((prev) => ({ ...prev, source: e.target.value }))}
          placeholder={t(locale, "inbox.fieldSourcePlaceholder")}
          className="w-full px-2.5 py-1.5 rounded-lg text-[12px] bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 outline-none focus:border-indigo-500"
        />
      </div>

      <div className="sm:col-span-3 space-y-1">
        <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
          {t(locale, "inbox.fieldPriority")}
        </label>
        <select
          data-testid="inbox-manual-priority"
          value={draft.priority}
          onChange={(e) =>
            onChangeDraft((prev) => ({
              ...prev,
              priority: e.target.value as InboxItemPriority,
            }))
          }
          className="w-full px-2.5 py-1.5 rounded-lg text-[12px] bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 outline-none focus:border-indigo-500"
        >
          <option value="high">{t(locale, "inbox.priorityHigh")}</option>
          <option value="medium">{t(locale, "inbox.priorityMedium")}</option>
          <option value="low">{t(locale, "inbox.priorityLow")}</option>
        </select>
      </div>

      <div className="sm:col-span-3 space-y-1">
        <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
          {t(locale, "inbox.fieldSender")}
        </label>
        <input
          type="text"
          value={draft.sender}
          onChange={(e) => onChangeDraft((prev) => ({ ...prev, sender: e.target.value }))}
          className="w-full px-2.5 py-1.5 rounded-lg text-[12px] bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 outline-none focus:border-indigo-500"
        />
      </div>

      <div className="sm:col-span-3 space-y-1">
        <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
          {t(locale, "inbox.fieldChannel")}
        </label>
        <input
          type="text"
          value={draft.channel}
          onChange={(e) => onChangeDraft((prev) => ({ ...prev, channel: e.target.value }))}
          className="w-full px-2.5 py-1.5 rounded-lg text-[12px] bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 outline-none focus:border-indigo-500"
        />
      </div>

      <div className="sm:col-span-3 space-y-1">
        <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
          {t(locale, "inbox.fieldDueAt")}
        </label>
        <input
          type="text"
          value={draft.dueAt}
          onChange={(e) => onChangeDraft((prev) => ({ ...prev, dueAt: e.target.value }))}
          placeholder="2026-12-05T18:00"
          className="w-full px-2.5 py-1.5 rounded-lg text-[12px] bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 outline-none focus:border-indigo-500 font-mono"
        />
      </div>

      <div className="sm:col-span-3 space-y-1">
        <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
          {t(locale, "inbox.fieldSourceUrl")}
        </label>
        <input
          type="text"
          value={draft.sourceUrl}
          onChange={(e) => onChangeDraft((prev) => ({ ...prev, sourceUrl: e.target.value }))}
          placeholder="https://..."
          className="w-full px-2.5 py-1.5 rounded-lg text-[12px] bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 outline-none focus:border-indigo-500"
        />
      </div>

      <div className="sm:col-span-6 space-y-1">
        <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
          {t(locale, "inbox.fieldSummary")}
        </label>
        <textarea
          rows={2}
          data-testid="inbox-manual-summary"
          value={draft.summary}
          onChange={(e) => onChangeDraft((prev) => ({ ...prev, summary: e.target.value }))}
          placeholder={t(locale, "inbox.fieldSummaryPlaceholder")}
          className="w-full px-2.5 py-1.5 rounded-lg text-[12px] bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 outline-none focus:border-indigo-500 resize-y"
        />
      </div>

      <div className="sm:col-span-6 space-y-1">
        <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
          {t(locale, "inbox.fieldSuggestedPrompt")}
        </label>
        <textarea
          rows={2}
          value={draft.suggestedPrompt}
          onChange={(e) => onChangeDraft((prev) => ({ ...prev, suggestedPrompt: e.target.value }))}
          placeholder={t(locale, "inbox.fieldSuggestedPromptPlaceholder")}
          className="w-full px-2.5 py-1.5 rounded-lg text-[12px] bg-white dark:bg-zinc-900 border border-zinc-200 dark:border-zinc-700 outline-none focus:border-indigo-500 resize-y"
        />
      </div>
    </div>

    {error && (
      <div className="flex items-center gap-1.5 text-[11.5px] text-rose-600 dark:text-rose-400 bg-rose-500/10 border border-rose-500/25 rounded-lg px-3 py-1.5">
        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
        <span>{error}</span>
      </div>
    )}

    <div className="flex items-center justify-end gap-2">
      <button
        type="button"
        onClick={onCancel}
        className="px-3 py-1.5 rounded-lg text-[12px] font-medium bg-white dark:bg-zinc-800 border border-zinc-200 dark:border-zinc-700 text-zinc-700 dark:text-zinc-300 hover:bg-zinc-50 dark:hover:bg-zinc-700/80 cursor-pointer"
      >
        {t(locale, "common.cancel")}
      </button>
      <button
        type="submit"
        data-testid="inbox-manual-submit"
        disabled={submitting || !draft.title.trim()}
        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-[12px] font-medium bg-indigo-500 text-white hover:bg-indigo-600 disabled:opacity-60 disabled:cursor-not-allowed cursor-pointer"
      >
        {submitting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
        <span>{t(locale, "inbox.saveItemBtn")}</span>
      </button>
    </div>
  </form>
);
