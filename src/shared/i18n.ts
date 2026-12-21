import type {
  AgentTaskStatus,
  IntegrationMode,
  PreferredLanguage,
  TaskUserActionKind,
} from "./types.js";
import { DEFAULT_PREFERRED_LANGUAGE } from "./language.js";
import { JA_STRINGS } from "./i18n/ja.js";
import { EN_STRINGS } from "./i18n/en.js";

export type UiLocale = "ja" | "en";

interface GlobalNavigatorLike {
  language?: string;
  languages?: readonly string[];
}

function normalizeLocaleTag(raw: string | null | undefined): string {
  return (raw ?? "").trim().toLowerCase();
}

function isJapaneseLocaleTag(tag: string): boolean {
  return tag === "ja" || tag.startsWith("ja-") || tag.startsWith("ja_");
}

/**
 * Detects the active UI locale ("ja" | "en") from browser navigator / OS locale,
 * defaulting to "en" whenever the environment is non-Japanese.
 */
export function detectSystemLocale(overrideLocale?: string | null): UiLocale {
  const candidates: string[] = [];

  if (typeof overrideLocale === "string" && overrideLocale.trim()) {
    candidates.push(overrideLocale);
  } else {
    const nav = (globalThis as { navigator?: GlobalNavigatorLike }).navigator;
    if (nav) {
      if (Array.isArray(nav.languages) && nav.languages.length > 0) {
        for (const lang of nav.languages) {
          if (typeof lang === "string" && lang.trim()) {
            candidates.push(lang);
            break;
          }
        }
      }
      if (typeof nav.language === "string" && nav.language.trim()) {
        candidates.push(nav.language);
      }
    }

    if (candidates.length === 0 && typeof process !== "undefined" && process.env) {
      const envLocale = process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG;
      if (envLocale && envLocale !== "C" && envLocale !== "POSIX") {
        candidates.push(envLocale);
      }
    }

    if (candidates.length === 0) {
      try {
        const intlLocale = Intl.DateTimeFormat().resolvedOptions().locale;
        if (intlLocale) {
          candidates.push(intlLocale);
        }
      } catch {
        // ignore Intl errors
      }
    }
  }

  const first = normalizeLocaleTag(candidates[0]);
  if (!first) return "en";
  return isJapaneseLocaleTag(first) ? "ja" : "en";
}

/**
 * Resolves the active UI locale ("ja" | "en") from Conductor's `preferredLanguage` setting.
 * - "ja"   -> "ja"
 * - "en"   -> "en"
 * - "auto" -> detects from navigator.language / OS locale (defaults to "en" when non-Japanese)
 * - missing/unknown -> defaults to DEFAULT_PREFERRED_LANGUAGE ("ja")
 */
export function resolveUiLocale(
  preferredLanguage?: PreferredLanguage | null,
  systemLocaleOverride?: string | null,
): UiLocale {
  if (preferredLanguage === "ja") return "ja";
  if (preferredLanguage === "en") return "en";
  if (preferredLanguage === "auto") return detectSystemLocale(systemLocaleOverride);
  return DEFAULT_PREFERRED_LANGUAGE === "en" ? "en" : "ja";
}

export const UI_STRINGS = {
  ja: JA_STRINGS,
  en: EN_STRINGS,
} as const satisfies Record<UiLocale, Record<string, string>>;

export type UiStringKey = keyof typeof UI_STRINGS.ja;

export function t(
  locale: UiLocale,
  key: UiStringKey,
  params?: Record<string, string | number>,
): string {
  const dict = UI_STRINGS[locale] ?? UI_STRINGS.ja;
  const template: string = dict[key] ?? UI_STRINGS.ja[key] ?? key;
  if (!params) return template;
  return template.replace(/\{(\w+)\}/g, (_match, name: string) => {
    const value = params[name];
    return value === undefined ? `{${name}}` : String(value);
  });
}

export function formatTaskStatusLabel(status: AgentTaskStatus, locale: UiLocale = "ja"): string {
  switch (status) {
    case "queued":
      return t(locale, "taskStatus.queued");
    case "running":
      return t(locale, "taskStatus.running");
    case "needs_input":
      return t(locale, "taskStatus.needs_input");
    case "needs_review":
      return t(locale, "taskStatus.needs_review");
    case "done":
      return t(locale, "taskStatus.done");
    case "failed":
      return t(locale, "taskStatus.failed");
  }
}

export function formatTaskUserActionKindLabel(
  kind: TaskUserActionKind | undefined,
  locale: UiLocale = "ja",
): string {
  switch (kind) {
    case "login":
      return t(locale, "taskUserActionKind.login");
    case "mfa":
      return t(locale, "taskUserActionKind.mfa");
    case "approval":
      return t(locale, "taskUserActionKind.approval");
    case "decision":
      return t(locale, "taskUserActionKind.decision");
    case "manual_step":
      return t(locale, "taskUserActionKind.manual_step");
    default:
      return t(locale, "taskUserActionKind.other");
  }
}

export function getFriendlyToolLabel(name: string, locale: UiLocale = "ja"): string {
  if (locale === "en") {
    switch (name) {
      case "list_projects":
        return "List projects";
      case "register_project":
        return "Register project";
      case "search_projects":
        return "Search projects";
      case "scan_directory_projects":
        return "Scan directory projects";
      case "remove_project":
        return "Remove project";
      case "rescan_projects":
        return "Rescan projects";
      case "list_tasks":
        return "List tasks";
      case "create_task":
        return "Create task";
      case "update_task":
        return "Update task";
      case "sync_task_land_status":
        return "Sync task land status";
      case "land_task":
        return "Land task worktree";
      case "start_worker":
        return "Start worker";
      case "send_to_worker":
        return "Send to worker";
      case "stop_worker":
        return "Stop worker";
      case "get_task_detail":
        return "Get task detail";
      case "send_to_main_chat":
        return "Send to Main Chat";
      case "search_chat_history":
        return "Search chat history";
      case "browser_open":
        return "Open browser";
      case "browser_snapshot":
        return "Browser snapshot";
      case "browser_click":
        return "Click browser element";
      case "browser_type":
        return "Type in browser";
      case "list_credentials":
        return "List credentials";
      case "browser_press_key":
        return "Press browser key";
      case "browser_scroll":
        return "Scroll browser";
      case "browser_screenshot":
        return "Capture screenshot";
      case "browser_console_errors":
        return "Check console/network errors";
      case "request_user_action":
        return "Request user action";
      case "send_message_to_chat":
        return "Send message to chat";
      case "upsert_inbox_item":
        return "Upsert Inbox item";
      case "list_inbox_items":
        return "List Inbox items";
      case "update_inbox_item":
        return "Update Inbox item";
      case "delete_inbox_item":
        return "Delete Inbox item";
      case "list_scheduled_jobs":
        return "List scheduled jobs";
      case "create_scheduled_job":
        return "Create scheduled job";
      case "update_scheduled_job":
        return "Update scheduled job";
      case "delete_scheduled_job":
        return "Delete scheduled job";
      case "run_scheduled_job":
        return "Run scheduled job";
      case "cancel_scheduled_job":
        return "Cancel scheduled job";
      case "get_settings":
        return "Get settings";
      case "update_settings":
        return "Update settings";
      case "get_desktop_pet_status":
        return "Get Desktop Pet status";
      case "control_desktop_pet":
        return "Control Desktop Pet";
      case "customize_desktop_pet":
        return "Customize Desktop Pet";
      case "list_tailnet_nodes":
        return "List Tailnet nodes";
      case "upsert_tailnet_node":
        return "Upsert Tailnet node";
      case "remove_tailnet_node":
        return "Remove Tailnet node";
      case "select_tailnet_node":
        return "Select Tailnet node";
      default:
        return name;
    }
  }

  switch (name) {
    case "list_projects":
      return "プロジェクト一覧を確認";
    case "register_project":
      return "プロジェクトを登録";
    case "search_projects":
      return "プロジェクトを検索";
    case "scan_directory_projects":
      return "配下のプロジェクトを一括登録";
    case "remove_project":
      return "プロジェクト登録を解除";
    case "rescan_projects":
      return "プロジェクトを再スキャン";
    case "list_tasks":
      return "タスク一覧を確認";
    case "create_task":
      return "タスクを作成";
    case "update_task":
      return "タスクを更新";
    case "sync_task_land_status":
      return "Land状態を再確認・同期";
    case "land_task":
      return "Worktree を Land";
    case "start_worker":
      return "ワーカーを起動";
    case "send_to_worker":
      return "ワーカーへ追加指示";
    case "stop_worker":
      return "ワーカーを停止";
    case "get_task_detail":
      return "タスク詳細を取得";
    case "send_to_main_chat":
      return "メインチャットへ送信";
    case "search_chat_history":
      return "チャット履歴を検索";
    case "browser_open":
      return "ブラウザを開く";
    case "browser_snapshot":
      return "画面スナップショット取得";
    case "browser_click":
      return "ブラウザ要素をクリック";
    case "browser_type":
      return "ブラウザへ文字入力";
    case "list_credentials":
      return "クレデンシャル一覧を確認";
    case "browser_press_key":
      return "キー操作を送信";
    case "browser_scroll":
      return "ブラウザをスクロール";
    case "browser_screenshot":
      return "ブラウザ画面を撮影";
    case "browser_console_errors":
      return "コンソール/通信エラー確認";
    case "request_user_action":
      return "ユーザー対応を依頼";
    case "send_message_to_chat":
      return "チャットへ連絡を送信";
    case "upsert_inbox_item":
      return "Inbox 項目を登録/更新";
    case "list_inbox_items":
      return "Inbox 一覧を取得";
    case "update_inbox_item":
      return "Inbox 項目を更新";
    case "delete_inbox_item":
      return "Inbox 項目を削除";
    case "list_scheduled_jobs":
      return "定期ジョブ一覧を取得";
    case "create_scheduled_job":
      return "定期ジョブを作成";
    case "update_scheduled_job":
      return "定期ジョブを更新";
    case "delete_scheduled_job":
      return "定期ジョブを削除";
    case "run_scheduled_job":
      return "定期ジョブを実行";
    case "cancel_scheduled_job":
      return "定期ジョブを停止";
    case "get_settings":
      return "設定を確認";
    case "update_settings":
      return "設定を更新";
    case "get_desktop_pet_status":
      return "ペットの状態を確認";
    case "control_desktop_pet":
      return "ペットを操作";
    case "customize_desktop_pet":
      return "ペットを模様替え・着せ替え";
    case "list_tailnet_nodes":
      return "Tailnet ノード一覧を取得";
    case "upsert_tailnet_node":
      return "Tailnet ノードを登録/更新";
    case "remove_tailnet_node":
      return "Tailnet ノードを削除";
    case "select_tailnet_node":
      return "接続先ノードを切替";
    default:
      return name;
  }
}

export function getLocalizedLanguageOptionMeta(
  lang: PreferredLanguage,
  locale: UiLocale = "ja",
): { label: string; shortLabel: string; description: string } {
  if (locale === "en") {
    switch (lang) {
      case "ja":
        return {
          label: "日本語 (Japanese)",
          shortLabel: "日本語",
          description:
            "Display UI and write orchestrator replies, task titles/summaries, and worker completion reports in Japanese.",
        };
      case "en":
        return {
          label: "English",
          shortLabel: "English",
          description:
            "Display UI and write orchestrator replies, task titles/summaries, and worker completion reports in English.",
        };
      case "auto":
        return {
          label: "Auto",
          shortLabel: "Auto",
          description:
            "Detect UI locale from your system language and match the user's input language for chat replies and worker reports.",
        };
    }
  }

  switch (lang) {
    case "ja":
      return {
        label: "日本語",
        shortLabel: "日本語",
        description:
          "UI表示、オーケストレーターのチャット返信、タスクのタイトル・要約、ワーカーの完了レポートを常に日本語で出力します。",
      };
    case "en":
      return {
        label: "English",
        shortLabel: "English",
        description:
          "Always display UI and write Orchestrator chat replies, task titles/summaries, and worker completion reports in English.",
      };
    case "auto":
      return {
        label: "自動 (Auto)",
        shortLabel: "自動",
        description:
          "システム言語に応じて UI 表示を切り替え、ユーザーの入力言語に合わせてチャット返信・タスク名・ワーカー報告の言語を自動で切り替えます。",
      };
  }
}

export function getLocalizedIntegrationModeMeta(
  mode: IntegrationMode,
  locale: UiLocale = "ja",
): { label: string; shortLabel: string; badgeText: string; description: string } {
  if (locale === "en") {
    switch (mode) {
      case "feature-branch":
        return {
          label: "Feature Branch (Default)",
          shortLabel: "Feature Branch",
          badgeText: "Branch",
          description:
            "Keeps the parent repo on its default branch (main/master) and integrates task worktrees into a dedicated conductor/land worktree, resetting cleanly once merged.",
        };
      case "per-task-pr":
        return {
          label: "Per-Task PR",
          shortLabel: "Per-Task PR",
          badgeText: "PR",
          description:
            "Keeps each task on its own branch without merging into the parent repo, letting you push and open a Pull Request.",
        };
      case "direct":
        return {
          label: "Direct",
          shortLabel: "Direct",
          badgeText: "Direct",
          description:
            "Rebases and lands changes directly onto the active parent branch (including main/master) and removes the worktree after landing.",
        };
    }
  }

  switch (mode) {
    case "feature-branch":
      return {
        label: "Feature Branch（既定）",
        shortLabel: "Feature Branch",
        badgeText: "Branch",
        description:
          "親リポジトリは main / master に留めたまま、専用の land 用 worktree（conductor/land）へタスク成果を順次統合し、マージ済み後に最新 main から自動リセットします。",
      };
    case "per-task-pr":
      return {
        label: "Per-Task PR",
        shortLabel: "Per-Task PR",
        badgeText: "PR",
        description:
          "親リポジトリへマージせずタスク専用ブランチを保持し、リモートへの Push や PR 作成を行います。",
      };
    case "direct":
      return {
        label: "Direct",
        shortLabel: "Direct",
        badgeText: "Direct",
        description:
          "main / master を含む現在の親ブランチへ直接リベース＆取り込みを行い、完了後に Worktree を削除します。",
      };
  }
}
