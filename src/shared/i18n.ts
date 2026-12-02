import type {
  AgentTaskStatus,
  IntegrationMode,
  PreferredLanguage,
  TaskUserActionKind,
} from "./types.js";
import { DEFAULT_PREFERRED_LANGUAGE } from "./language.js";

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
  ja: {
    // Common & App
    "app.starting": "Conductor を起動しています...",
    "common.close": "閉じる",
    "common.cancel": "キャンセル",
    "common.delete": "削除",
    "common.retry": "再試行",
    "common.reload": "再読み込み",
    "common.copy": "Copy",
    "common.copied": "Copied",
    "common.loading": "読み込み中...",
    "common.stop": "停止",
    "common.all": "すべて",
    "common.finder": "Finder",
    "common.revealInFinder": "Finder で表示",
    "common.copyPath": "パスをコピー",
    "common.copyPathWith": "パスをコピー: {path}",
    "common.error": "エラー",

    // Task status & actions
    "taskStatus.queued": "待機中",
    "taskStatus.running": "実行中",
    "taskStatus.needs_input": "要対応",
    "taskStatus.needs_review": "確認待ち",
    "taskStatus.done": "完了",
    "taskStatus.failed": "失敗",
    "task.quickDoneLabel": "Done",
    "task.quickReopenLabel": "Reopen",
    "task.markDoneTitle": "完了にする",
    "task.reopenTitle": "再オープンする",
    "task.doneBadge": "完了",
    "task.runningBadge": "実行中",
    "task.needsInputBadge": "要対応",
    "task.workerMessageBadge": "ワーカー連絡",
    "task.unlandedBadge": "未Land",
    "task.replyToResume": "返信して再開",
    "task.replyShort": "返信",
    "task.replyToResumeTitle": "このタスクをチャットにメンションして返信・再開する",
    "taskUserActionKind.login": "ログイン必要",
    "taskUserActionKind.mfa": "MFA / 認証確認",
    "taskUserActionKind.approval": "承認確認",
    "taskUserActionKind.decision": "判断待ち",
    "taskUserActionKind.manual_step": "手動操作",
    "taskUserActionKind.other": "ユーザー対応",
    "task.blockedRunning": "実行中のタスクは直接完了にできません。先にワーカーを停止してください。",
    "task.blockedUnlanded":
      "未Landの変更が残っているため完了にできません。先に Land を実行（または Worktree を破棄）してください。",
    "task.doneRecheckErrorTitle":
      "親リポジトリの状態を再確認し、マージ済みまたは自動 Land 可能であればクリーンアップして完了にします",

    // TaskSidebar & Questions
    "sidebar.tasks": "タスク",
    "sidebar.addProjectTitle": "別のプロジェクトフォルダを追加 (⌘O)",
    "sidebar.projectsCount": "Projects ({count})",
    "sidebar.autoDetected": "自動認識済み",
    "sidebar.addOne": "1件追加",
    "sidebar.addOneTitle": "単体のプロジェクトフォルダを追加 (⌘O)",
    "sidebar.scanDir": "配下を一括",
    "sidebar.scanDirTitle": "親ディレクトリ配下のプロジェクトを一括登録 (⌘⇧O)",
    "sidebar.rescanTitle": "プロジェクトを再スキャン",
    "sidebar.searchProjectsPlaceholder": "プロジェクトを検索...",
    "sidebar.customModeTitle": "個別設定: {mode}",
    "sidebar.mentionInChat": "チャットで言及",
    "sidebar.removeFromList": "リストから除外",
    "sidebar.noMatchingProjects": "一致するプロジェクトがありません",
    "sidebar.projectFilterMoreLabel": "+{count}",
    "sidebar.projectFilterMoreTitle": "他 {count} 件のプロジェクトを表示・検索",
    "sidebar.projectFilterMoreAria": "プロジェクトフィルタ一覧を開く（他 {count} 件）",
    "sidebar.projectFilterPopoverAria": "プロジェクトでタスクを絞り込み",
    "sidebar.projectFilterClearProjectTitle": "{name} の絞り込みを解除してすべて表示",
    "sidebar.projectFilterSelectProjectTitle": "{name} で絞り込み（進行中 {active} 件 / 合計 {total} 件）",
    "sidebar.projectFilterTasksSection": "タスクあり",
    "sidebar.projectFilterOtherProjectsSection": "その他のプロジェクト",
    "sidebar.projectFilterAllTasksTitle": "すべてのプロジェクトを表示（全 {count} 件）",
    "sidebar.projectFilterActiveBadgeTitle": "進行中 {active} 件 / 合計 {total} 件",
    "sidebar.projectFilterTotalBadgeTitle": "タスク {total} 件",
    "sidebar.projectFilterShowAllBtn": "すべてのプロジェクトを表示",
    "sidebar.noTasksTitle": "タスクはまだありません",
    "sidebar.noTasksDescription":
      "チャットでプロジェクト名を出して依頼すると、エージェントが裏でワーカーを起動しここにタスクを表示します。",
    "sidebar.activeAndReview": "実行中・確認待ち",
    "sidebar.completed": "完了",
    "sidebar.groupByProjectOnTitle": "プロジェクト別グループ表示: ON（クリックでフラット表示に切替）",
    "sidebar.groupByProjectOffTitle": "プロジェクト別グループ表示: OFF（クリックでプロジェクト別にグループ表示）",
    "sidebar.groupByProjectAria": "プロジェクト別にグループ表示を切替",
    "sidebar.projectGroupRunningTitle": "実行中 {count}件",
    "sidebar.projectGroupNeedsInputTitle": "要対応 {count}件",
    "sidebar.projectGroupReviewTitle": "確認待ち {count}件",
    "sidebar.needsInputFilter": "要対応",
    "sidebar.needsInputFilterTitle": "ユーザー対応待ちのタスクのみを表示",
    "sidebar.needsInputBadgeTitle": "ユーザー対応待ち {count}件（クリックで絞り込み）",
    "sidebar.noMatchingNeedsInput": "要対応のタスクはありません",
    "sidebar.projectGroupTotalTitle": "タスク {count}件",
    "sidebar.projectGroupMatchTitle": "{filtered} / {total} 件一致",
    "sidebar.projectGroupExpandTitle": "{name} のタスクを展開",
    "sidebar.projectGroupCollapseTitle": "{name} のタスクを折りたたむ",
    "sidebar.unassignedProject": "未分類",
    "sidebar.searchCompletedPlaceholder": "完了タスクを検索...",
    "sidebar.searchCompletedAria": "完了タスクをタイトル・プロジェクト名・概要で検索",
    "sidebar.searchCompletedTitle": "タイトル・プロジェクト名・概要で絞り込み",
    "sidebar.clearFilter": "検索フィルタをクリア",
    "sidebar.showingCount": "{filtered} / {total} 件表示",
    "sidebar.noMatchingCompleted": "一致する完了タスクがありません",
    "sidebar.clearFilterBtn": "フィルタをクリア",
    "sidebar.openInBrowserTitle": "右ブラウザで開く",
    "sidebar.stopWorker": "ワーカーを停止",
    "sidebar.worktreeTitleParent": "Worktree: {branch} (親: {parent})",
    "sidebar.worktreeTitle": "Worktree: {branch}",
    "sidebar.pushPrTitle": "ブランチ {branch} を Push / PR 作成",
    "sidebar.landToBranchTitle": "{branch} へ変更を Land ({mode})",
    "sidebar.landChangesTitle": "変更を Land ({mode})",
    "sidebar.questions": "質問",
    "sidebar.questionsResizeAria": "Questions セクションの高さを調整",
    "sidebar.questionsResizeTitle": "ドラッグして高さを調整（ダブルクリックでデフォルトに戻す）",
    "sidebar.questionsActiveTitle": "{count}件 応答中",
    "sidebar.questionsUnreadTitle": "{count}件 未読の完了回答",
    "sidebar.questionsEmpty": "チャットで質問すると履歴と進捗がここに表示されます",
    "sidebar.searchQuestionsPlaceholder": "質問を検索...",
    "sidebar.searchQuestionsAria": "質問を本文・プロジェクト名・タスク（T#・タイトル）で検索",
    "sidebar.searchQuestionsTitle": "質問・プロジェクト名・タスク（T#・タイトル）で絞り込み",
    "sidebar.noMatchingQuestions": "一致する質問がありません",
    "sidebar.questionUnreadTooltip": "未読の完了回答",
    "sidebar.questionStreaming": "応答中",
    "sidebar.questionUnread": "未読",
    "questions.attachmentPrefix": "添付: {labels}",
    "questions.fallbackSnippet": "(質問)",
    "questions.thinking": "思考中…",
    "questions.preparing": "応答を準備中…",
    "questions.waiting": "応答待機中…",
    "questions.endedWithError": "エラーで終了しました",
    "questions.answered": "回答完了",

    // UnifiedChat & History & Mentions
    "chat.toggleSidebarTitle": "タスク一覧を表示/非表示 (⌘B)",
    "chat.reconnect": "再接続",
    "chat.parallelResponding": "{count}件 並列応答中",
    "chat.stopAll": "全停止",
    "chat.frontDeskProvider": "チャット窓口（高速レスポンス）",
    "chat.workerProvider": "プロジェクト実行ワーカー（既定）",
    "chat.settingsTitle": "設定 (言語 / Git Worktree / Usage)",
    "chat.usagePillTitle":
      "Usage / API利用料 — 今日: {todayTokens} tokens ({todayCost}) / 累計: {allTokens} tokens ({allCost})",
    "chat.usagePillEmptyTitle": "Usage / API利用料を表示",
    "chat.toggleMarkdownTitle": "Markdown Viewer を開く/切替 (⌘⇧M)",
    "chat.toggleRightPaneTitle": "右ペイン (Browser / Markdown) を表示/非表示 (⌘\\)",
    "chat.openImageTitle": "画像を拡大表示: {label}",
    "chat.openImageAria": "画像を拡大表示: {label}",
    "chat.removeAttachmentAria": "{label} を削除",
    "chat.composerPlaceholder":
      "複数プロジェクトへの指示や質問を入力…（@ でプロジェクト/タスクを指定・応答中でも連投OK）",
    "chat.attachImage": "画像を添付",
    "chat.screenshotBtn": "スクショ",
    "chat.screenshotTitle": "右ブラウザのスクショを添付 (⌘⇧S)",
    "chat.elementPickerBtn": "要素選択",
    "chat.elementPickerTitle": "右ブラウザ上の要素を選択してチャットへ送る (⌘⇧P)",
    "chat.attachUrlTitle": "現在のブラウザURLを添付",
    "chat.errorsCountBtn": "エラー ({count})",
    "chat.attachErrorsTitle": "右ブラウザのコンソール/通信エラーをチャットへ添付",
    "chat.sendTitle": "送信 (Enter) — 連投OK",
    "chat.welcomeHeading": "1つのチャットで、すべてのプロジェクトを動かす",
    "chat.welcomeSubtitle":
      "連投OKの並列高速チャット。左のタスクはエージェントが自動管理し、右の Chromium ブラウザを直接操作・検証できます。",
    "chat.welcomeProjectsDetected":
      "{count}個のプロジェクトを自動認識済み（そのまま名前で指示できます）",
    "chat.welcomeProjectsScanning": "プロジェクトを自動検出中...",
    "chat.welcomeAddFolder": "+ フォルダ追加",
    "chat.welcomeSampleFallback": "プロジェクト",
    "chat.welcomePrompt1Title": "最近のプロジェクト状況を整理",
    "chat.welcomePrompt1Body":
      "最近触っているプロジェクトのブランチと未コミット変更をまとめて教えて。",
    "chat.welcomePrompt2Title": "{name} の調査を依頼",
    "chat.welcomePrompt2Body": "{name} の現状を調査してタスクにまとめて。",
    "chat.welcomePrompt3Title": "右ブラウザを自動操作して検証",
    "chat.welcomePrompt3Body":
      "右のIn-App Browserで開いているページをスナップショット確認して、コンソールエラーがないか調べて。",
    "chat.welcomePrompt4Title": "開発サーバー起動＋ブラウザ表示",
    "chat.welcomePrompt4Body":
      "{name} の開発サーバーを起動して、右のIn-App Browserで開いて確認できるようにして。",
    "chat.openTaskDetail": "タスク詳細を開く",
    "chat.reasoningProcess": "思考プロセス",
    "chat.preparingReply": "応答を準備中...",
    "chat.toolChipsSummary": "ツール実行 {count}件（{breakdown}）",
    "chat.toolChipsSummaryNoBreakdown": "ツール実行 {count}件",
    "chat.toolChipsErrorSuffix": " · {count}件エラー",
    "chat.toolChipsExpandAria": "ツール実行の詳細を展開",
    "chat.toolChipsCollapseAria": "ツール実行の詳細を折りたたむ",
    "chat.scrollToBottom": "最新メッセージへ",

    // ChatHistoryMenu
    "history.buttonTitle": "チャット履歴 — 過去のチャットをワンクリックで復元",
    "history.title": "チャット履歴",
    "history.newChat": "新規チャット",
    "history.searchPlaceholder": "履歴を検索...",
    "history.noMatches": "一致するチャット履歴がありません",
    "history.activeBadge": "表示中",
    "history.noMessages": "メッセージなし",
    "history.messageCount": "{count}件",
    "history.undo": "戻す",
    "history.deleteTitle": "このチャットを履歴から削除",
    "history.newChatBtnTitle": "新しいチャットを開始 (⌘N) — 現在のチャットは履歴に保存されます",
    "history.confirmDialogAria": "新しいチャットを開始する確認",
    "history.confirmTitle": "新しいチャットを開始しますか？",
    "history.confirmDesc":
      "現在のチャット（{count}件）は履歴に自動保存され、隣の履歴ボタンからいつでも復元できます。",
    "history.confirmActiveWarn": "応答中の{count}件は停止して保存されます。",
    "history.confirmStartBtn": "新規チャットを開始",
    "history.timeJustNow": "たった今",
    "history.timeMinutesAgo": "{count}分前",
    "history.timeHoursAgo": "{count}時間前",
    "history.timeYesterday": "昨日",
    "history.timeDaysAgo": "{count}日前",

    // Mentions
    "mention.selectedAria": "選択中のメンション",
    "mention.removeTaskTitle": "{code} のメンションを削除",
    "mention.removeTaskAria": "{code} {title} のメンションを削除",
    "mention.removeProjectTitle": "@{name} のメンションを削除",
    "mention.openTaskAria": "タスクを開く: {tooltip}",
    "mention.popoverAria": "メンション候補",
    "mention.projectTasksTitle": "@{name}/ のタスク",
    "mention.defaultTitle": "プロジェクト / タスクをメンション",
    "mention.shortcutsHint": "↑↓ 移動 · Enter/Tab 選択 · Esc 閉じる",
    "mention.noProjectTasks": "{name} に一致するタスクがありません",
    "mention.noMatches": "一致するプロジェクトまたはタスクがありません",
    "mention.filterTasksTitle": "@{name}/ でタスクを絞り込み",

    // TaskInspectorModal
    "inspector.statusAria": "タスクステータス",
    "inspector.statusTitle": "タスクステータスを変更",
    "inspector.statusUpdateError": "ステータスの更新に失敗しました",
    "inspector.refreshGitTitle": "Git 状態を更新",
    "inspector.parentDirty": "親リポジトリに未コミット変更あり",
    "inspector.currentProjectBranch": "現在のブランチ",
    "inspector.syncUpdated": "自動同期: {branch} ({before} → {after})",
    "inspector.syncUpToDate": "同期済み: {branch} (最新)",
    "inspector.syncSkipped": "自動同期スキップ ({reason})",
    "inspector.syncReason.no_remote": "リモート未設定",
    "inspector.syncReason.detached_head": "detached HEAD",
    "inspector.syncReason.not_default_branch": "作業ブランチ上",
    "inspector.syncReason.operation_in_progress": "Git 操作中",
    "inspector.syncReason.dirty_working_tree": "未コミット変更あり",
    "inspector.syncReason.fetch_timeout": "fetch タイムアウト",
    "inspector.syncReason.fetch_failed": "fetch 失敗",
    "inspector.syncReason.remote_ref_missing": "リモートブランチ未検出",
    "inspector.syncReason.local_ahead": "ローカル先行コミットあり",
    "inspector.syncReason.diverged": "リモートと分岐済み",
    "inspector.syncReason.ff_merge_failed": "fast-forward 不可",
    "branch.currentTitle": "現在のチェックアウトブランチ: {branch}",
    "branch.workingBranchTitle": "現在のチェックアウトブランチ: {branch}（デフォルトブランチ以外）",
    "branch.tooltip.projectCurrentRole": "プロジェクトの現在ブランチ",
    "branch.tooltip.projectCurrentDetail": "親リポジトリでチェックアウト中",
    "branch.tooltip.projectWorkingTag": "デフォルト以外",
    "branch.tooltip.projectWorkingDetail": "親リポジトリがデフォルト以外の作業ブランチ上です",
    "branch.tooltip.worktreeRole": "このタスクの作業ブランチ (worktree)",
    "branch.tooltip.worktreeConflictTag": "コンフリクト",
    "branch.tooltip.worktreeErrorTag": "Land エラー",
    "branch.tooltip.worktreeLandTargetDetail": "Land 先 / 親ブランチ: {branch}",
    "branch.tooltip.worktreeBaseDetail": "親ブランチ: {branch}",
    "branch.tooltip.landedRole": "Land 先ブランチ（反映済み）",
    "branch.tooltip.landedSourceDetail": "元の作業ブランチ: {branch}",
    "branch.tooltip.prRole": "PR 作成済みブランチ",
    "branch.tooltip.pushedRole": "Push 済みブランチ",
    "branch.tooltip.targetRole": "Land 先ブランチ",
    "branch.tooltip.prTargetRole": "Push / PR 対象ブランチ",
    "inspector.conflictFiles": "対象ファイル: {files}",
    "inspector.aiResolveStarting": "解消を開始中...",
    "inspector.aiResolveBtn": "AIでコンフリクト解消",
    "inspector.landing": "取り込み中...",
    "inspector.pushPrGhTitle": "ブランチを Push して gh CLI で PR を作成",
    "inspector.pushPrNoGhTitle": "ブランチを Push（gh CLI 未検出の場合は Push のみ実行）",
    "inspector.recheckLandBtn": "状態を再確認",
    "inspector.recheckLandTitle":
      "親ブランチへのマージ済み・差分なし状態を再確認して同期します（自動Landエラー時は親リポがクリーンなら自動Landも再試行します）",
    "inspector.recheckingLand": "確認中...",
    "inspector.forceDoneBtn": "強制完了",
    "inspector.forceDoneTitle":
      "マージ済み・差分なしなら自動で Land 済みにし、未マージの変更が残っていても Worktree を保持したまま完了にします",
    "inspector.deleteWorktree": "Worktree を削除",
    "inspector.summary": "概要",
    "inspector.latestOutput": "ワーカー最新出力",
    "inspector.finalReport": "最終レポート",
    "inspector.liveProgress": "実行中の進捗",
    "inspector.streamingNow": "出力中...",
    "inspector.progressLogSummary": "途中の進捗ログ（{count}件）",
    "inspector.progressLogExpandAria": "途中の進捗ログを展開",
    "inspector.progressLogCollapseAria": "途中の進捗ログを折りたたむ",
    "inspector.activityLog": "実行ログ ({count})",
    "inspector.toolLogSummary": "ツール実行ログ（全 {count}件: {breakdown}）",
    "inspector.toolLogSummaryEmptyBreakdown": "ツール実行ログ（全 {count}件）",
    "inspector.toolLogMoreTools": "他 {count}種",
    "inspector.toolLogExpandAria": "ツール実行ログを展開",
    "inspector.toolLogCollapseAria": "ツール実行ログを折りたたむ",
    "inspector.openInBrowser": "ブラウザで開く",
    "inspector.userActionHeading": "ユーザー対応が必要です",
    "inspector.userActionDefaultSummary": "ワーカーが作業を一時停止し、ユーザーからの操作・判断を待っています。",
    "inspector.userActionResumeHint": "対応後の再開方法",
    "inspector.replyInChat": "チャットで返信・再開",

    // SettingsModal
    "settings.title": "Conductor 設定",
    "settings.usageTabTitle": "Usage / API利用料",
    "settings.generalTab": "一般設定",
    "settings.tabsAria": "設定タブ",
    "settings.closeAria": "設定を閉じる",
    "settings.languageTitle": "言語設定 / Output Language",
    "settings.languageDesc":
      "UI表示、チャット返信、タスクのタイトル・要約、ワーカーの完了レポートの出力言語を指定します。",
    "settings.integrationTitle": "Git Worktree 統合モード（グローバル既定）",
    "settings.integrationDesc":
      "ワーカーは各タスク専用の Git Worktree で並列実行されます。完了後の取り込み方式を選択してください。",
    "settings.autoLandTitle": "ワーカー完了時に自動 Land（コンフリクト時は AI が自力解消）",
    "settings.autoLandDesc":
      "feature-branch / direct モード時、タスク完了後に自動で取り込みを実行します。コンフリクトが発生した場合は最大2回までワーカーが自動で解消を試みます（per-task-pr モードは手動 Push/PR のまま維持）。",
    "settings.perProjectTitle": "プロジェクトごとの個別設定",
    "settings.perProjectDescBefore":
      "特定のプロジェクトだけ統合モードを上書きできます（未設定時はプロジェクト直下の ",
    "settings.perProjectDescAfter": " またはグローバル既定を使用）。",
    "settings.filterProjectsPlaceholder": "プロジェクトを絞り込む...",
    "settings.noProjects": "対象のプロジェクトがありません",
    "settings.projectModeAria": "{name} の統合モード",
    "settings.defaultModeOption": "既定 ({mode})",

    // UnifiedRightPane & ProjectSwitcher
    "rightPane.toggleFileTree": "ファイルツリーを表示 / 非表示",
    "rightPane.tabsAria": "{name} のタブ",
    "rightPane.unsavedChanges": "未保存の変更があります",
    "rightPane.closeTabAria": "{title} を閉じる",
    "rightPane.newBrowserTabTitle": "新しいブラウザタブを開く",
    "rightPane.newTerminalTabTitle": "新しいターミナルタブを開く (⌘⇧T)",
    "rightPane.openMarkdownTitle": "Markdown ファイルを開く (⌘⌥O)",
    "rightPane.openMarkdownAria": "Markdown ファイルを開く",
    "rightPane.closePanel": "右パネルを閉じる",
    "rightPane.resizeFileTreeTitle": "ドラッグしてファイルツリーの幅を調整",
    "rightPane.emptyDesc":
      "このプロジェクトで開いているタブはまだありません。ブラウザ・ターミナル・Markdown・画像・コードを1つのタブバーでまとめて管理できます。",
    "rightPane.newBrowserTabBtn": "新しいブラウザタブ",
    "rightPane.newTerminalTabBtn": "新しいターミナル",
    "rightPane.openMarkdownBtn": "Markdown ファイルを開く",
    "rightPane.openFileTreeBtn": "ファイルツリーを開く",
    "rightPane.recentMarkdownHeader": "最近の Markdown ({name})",
    "rightPane.removeFromHistory": "履歴から削除",
    "rightPane.dropMarkdown": "Markdown ファイルをドロップして開く",
    "switcher.title": "右ペインのプロジェクトを切替: {name}",
    "switcher.listboxAria": "プロジェクトを切替",
    "switcher.clearSearchAria": "検索をクリア",
    "switcher.openTabsSection": "開いているタブ",
    "switcher.allProjectsSection": "すべてのプロジェクト",

    // InAppBrowserPane
    "browser.back": "戻る",
    "browser.forward": "進む",
    "browser.stopLoading": "読み込みを中止",
    "browser.reload": "再読み込み",
    "browser.urlPlaceholder": "localhost:3000 や URL を入力...",
    "browser.devToolsTitle": "Chrome DevTools を開閉 (⌘⌥I)",
    "browser.devToolsAria": "Chrome DevTools を開閉",
    "browser.openExternal": "外部ブラウザで開く",
    "browser.screenshotBtn": "スクショ",
    "browser.screenshotTitle": "画面スクショをチャットに添付 (⌘⇧S)",
    "browser.screenshotAria": "画面スクショをチャットに添付",
    "browser.pickerBtn": "要素選択",
    "browser.pickerTitle": "ページ上の要素を選択してチャットに添付 (⌘⇧P)",
    "browser.pickerAria": "要素選択モード",
    "browser.attachUrlBtn": "URL添付",
    "browser.attachUrlTitle": "現在のブラウザURLをチャットに添付",
    "browser.attachUrlDisabledTitle": "URL を開くとチャットに添付できます",
    "browser.attachErrorsBtn": "エラー添付",
    "browser.attachErrorsTitleWithCount": "コンソール/通信エラー ({count}件) をチャットへ添付",
    "browser.attachErrorsEmptyTitle": "コンソール/通信エラーをチャットへ添付（現在エラーはありません）",
    "browser.attachErrorsAria": "コンソール/通信エラーをチャットへ添付",
    "browser.pickerBanner":
      "要素選択モード：ページ上の要素をクリックすると HTML/CSS とスクショをチャットに添付します (Esc で終了)",
    "browser.pickerDone": "終了",
    "browser.emptyDesc":
      "CDP 直結の内蔵 Chromium。Agent がクリック・入力・コンソールエラー監視・スクショ撮影を自動実行でき、本物の Chrome DevTools も開けます。",

    // MarkdownViewerPane & MarkdownView & Mermaid
    "markdown.openFileTitle": "ファイルを選択して開く (⌘⌥O)",
    "markdown.pathPlaceholder": "/path/to/README.md や file:// URL を入力...",
    "markdown.renderedTitle": "Rendered プレビュー",
    "markdown.rawTitle": "Code / Source 編集モード",
    "markdown.tocTitle": "見出しアウトライン ({count})",
    "markdown.noHeadingsTitle": "見出しがありません",
    "markdown.autoReloadOnTitle": "ライブ自動更新: ON（クリックで一時停止）",
    "markdown.autoReloadOffTitle": "ライブ自動更新: OFF（クリックで再開）",
    "markdown.checkDiskTitle": "ディスクの変更を確認",
    "markdown.manualReloadTitle": "手動で再読み込み",
    "markdown.attachFileTitle": "このファイルをチャットに添付",
    "markdown.unsavedBadge": "未保存",
    "markdown.discardTitle": "未保存の変更を破棄してディスクから再読み込み",
    "markdown.discardBtn": "変更を破棄",
    "markdown.saveTitle": "保存 (⌘S)",
    "markdown.savingBtn": "保存中...",
    "markdown.saveBtn": "保存",
    "markdown.linesCount": "{count}行",
    "markdown.savedFeedback": "保存しました",
    "markdown.reloadedFeedback": "更新済み",
    "markdown.emptyDescBefore": "ローカルの ",
    "markdown.emptyDescAfter":
      " ファイルをリアルタイム自動更新・見出しアウトライン・ソース編集付きで扱えます。",
    "markdown.recentFilesHeader": "最近開いたファイル",
    "markdown.externalDeleted":
      "ディスク上のファイルが外部で削除されました。現在の未保存の編集は保持されています（保存で再作成できます）。",
    "markdown.externalChanged":
      "ディスク上のファイルが外部で更新されました。未保存の編集内容を守るため自動上書きを保留しています。",
    "markdown.dismissBanner": "通知を閉じる",
    "markdown.retrySave": "再保存",
    "markdown.editorHint": "⌘S で保存 · Tab インデント",
    "markdown.editorAria": "{fileName} の Markdown ソースエディタ",
    "markdown.openInViewerTitle": "Markdown Viewer で開く",
    "markdown.openHtmlInBrowserTitle": "右ペインの In-App Browser で開く",
    "markdown.imageZoomTitle": "クリックで拡大表示",

    // External link context menu
    "linkMenu.ariaLabel": "リンクの操作メニュー",
    "linkMenu.openInAppBrowser": "右ペイン（内蔵ブラウザ）で開く",
    "linkMenu.openInNewTab": "右ペインの新規タブで開く",
    "linkMenu.openInDefaultBrowser": "デフォルトブラウザで開く",
    "linkMenu.copyUrl": "リンクの URL をコピー",
    "linkMenu.copiedToast": "リンクの URL をコピーしました",
    "markdown.imageLoadFailed": "画像を読み込めませんでした",
    "markdown.imageRenderFailed": "画像データの表示に失敗しました。",
    "markdown.imageLoading": "{name} を読み込み中...",
    "markdown.videoLoadFailed": "動画を読み込めませんでした",
    "markdown.videoRenderFailed": "動画の再生に失敗しました（コーデック非対応またはファイル破損の可能性があります）。",
    "markdown.videoLoading": "{name} を読み込み中...",
    "markdown.videoRevealInFinder": "Finder で表示",
    "markdown.videoOpenInFinderTitle": "Finder で動画ファイルを表示",
    "markdown.readFailed": "ファイルを読み込めませんでした。",
    "markdown.saveFailed": "ファイルの保存に失敗しました。",
    "markdown.reloadFailed": "ファイルの再読み込みに失敗しました。",
    "mermaid.diagramTitle": "Mermaid 図を表示",
    "mermaid.codeTitle": "Mermaid ソースを表示",
    "mermaid.renderFailed": "Mermaid 図のレンダリングに失敗しました",
    "mermaid.rendering": "Mermaid 図をレンダリング中...",

    // ImageViewerPane
    "image.fitTitle": "ペインに合わせる (0)",
    "image.actualSizeTitle": "原寸大 100% で表示 (1)",
    "image.zoomOutTitle": "縮小 (-)",
    "image.zoomOutAria": "縮小",
    "image.zoomInTitle": "拡大 (+)",
    "image.zoomInAria": "拡大",
    "image.bgGroupAria": "背景スタイル",
    "image.bgChecker": "透過",
    "image.bgDark": "暗",
    "image.bgLight": "明",
    "image.closeTabTitle": "この画像タブを閉じる",
    "image.copyPathAria": "画像パスをコピー",
    "image.sourcePageTitle": "元ページをブラウザで開く: {url}",
    "image.sourcePageBtn": "元ページ",
    "image.emptyDesc":
      "チャットやタスク詳細の画像プレビューから「右ペインで開く」を選ぶと、この右ペインで拡大表示・比較できます。",
    "image.loading": "画像を読み込み中...",
    "image.errorHeading": "画像を表示できませんでした",
    "image.missingData": "画像データが見つかりません。",
    "image.clickActualSizeTitle": "クリックで原寸大 (100%) に切替",
    "image.clickFitTitle": "クリックでペインに合わせる (Fit)",
    "image.dblClickActualSizeTitle": "ダブルクリックで原寸大 (100%) に切替 / ピンチでズーム",
    "image.dblClickFitTitle": "ダブルクリックでペインに合わせる (Fit) / スクロール・ドラッグで移動",
    "image.lightboxDialogAria": "画像プレビュー: {label}",
    "image.lightboxOpenInRightPane": "右ペインで開く",
    "image.lightboxOpenInRightPaneTitle": "モーダルを閉じて右ペインの Image Viewer で開く",
    "image.lightboxCloseTitle": "閉じる (Esc)",
    "image.lightboxCloseAria": "画像プレビューを閉じる",
    "image.lightboxEscHint": "Esc または背景クリックで閉じる",

    // CodeViewerPane & ProjectFileTree
    "code.copyContent": "内容をコピー",
    "code.wrapOn": "行の折り返し: ON",
    "code.wrapOff": "行の折り返し: OFF",
    "code.wrapAria": "行の折り返しを切替",
    "code.empty": "ファイルツリーからファイルを選択すると、ここに内容が表示されます。",
    "code.loading": "ファイルを読み込み中...",
    "code.binaryTitle": "バイナリファイルはプレビューできません",
    "code.tooLargeTitle": "ファイルサイズが上限を超えています",
    "code.readErrorTitle": "ファイルを読み込めませんでした",
    "fileTree.aria": "プロジェクトファイルツリー",
    "fileTree.revealFolder": "Finder でフォルダを開く",
    "fileTree.refresh": "ファイルツリーを更新",
    "fileTree.selectProjectTitle": "プロジェクトを選択してください",
    "fileTree.selectProjectDesc":
      "現在は General スコープです。上部のプロジェクト切替からプロジェクトを選ぶと、配下のファイルツリーを閲覧できます。",
    "fileTree.filterPlaceholder": "ファイル名で絞り込み...",
    "fileTree.clearFilterAria": "絞り込みをクリア",
    "fileTree.noMatches": "一致するファイルがありません",
    "fileTree.noFiles": "表示できるファイルがありません",
    "fileTree.emptyDir": "(空)",
    "fileTree.loadDirError": "ディレクトリを読み込めませんでした。",

    // TerminalPane
    "terminal.defaultTitle": "ターミナル",
    "terminal.statusStarting": "起動中...",
    "terminal.statusRunning": "実行中",
    "terminal.statusExited": "終了 (コード {code})",
    "terminal.statusExitedNoCode": "終了",
    "terminal.statusError": "エラー",
    "terminal.restartBtn": "再起動",
    "terminal.restartTitle": "ターミナルを再起動",
    "terminal.clearTitle": "画面をクリア",
    "terminal.copyTitle": "選択テキストをコピー",
    "terminal.pasteTitle": "クリップボードから貼り付け",
    "terminal.newTabTitle": "新しいターミナルタブを開く",
    "terminal.fallbackBanner": "フォールバックモード ({backend}) で実行中",
    "terminal.exitedNotice":
      "プロセスが終了しました（終了コード: {code}）。「再起動」ボタンまたは Enter で新しいシェルを開始できます。",
    "terminal.exitedNoticeNoCode":
      "プロセスが終了しました。「再起動」ボタンまたは Enter で新しいシェルを開始できます。",
    "terminal.startFailed": "ターミナルの起動に失敗しました。",
    "terminal.ariaLabel": "インタラクティブターミナル: {title}",

    // Main-process TaskEvent & currentStep labels
    "taskEvent.completedReview": "完了（確認待ち）",
    "taskEvent.completedReviewUnlanded": "完了（確認待ち・未Land）",
    "taskEvent.needsInput": "要対応（ユーザー操作待ち）",
    "taskEvent.workerMessage": "ワーカーからの連絡",
    "taskEvent.resumeHintLabel": "再開方法",
    "taskEvent.failed": "失敗",
    "taskEvent.noOutput": "(出力なし)",
    "taskEvent.noChangesLabel": "(変更なし)",
    "taskEvent.autoLandNoop": "✅ 自動 Land 完了: {target}（差分なし・Worktree クリーンアップ済み）",
    "taskEvent.autoLandResolved": "✅ 自動 Land 完了: {target}（コンフリクト自力解消済み）",
    "taskEvent.autoLandSuccess": "✅ 自動 Land 完了: {target}",
    "taskEvent.autoLandFailed": "⚠️ 自動 Land を実行できませんでした: {message}",
    "taskEvent.conflictLimitReached": "コンフリクト自動解消の上限に到達",
    "taskEvent.conflictResolveFailed": "コンフリクト自動解消に失敗",
    "taskEvent.autoResumeFailed": "自動再開に失敗しました",
    "taskEvent.autoResumedSession": "再起動後に自動再開しました（セッション継続）",
    "taskEvent.autoResumedNew": "再起動後に自動再開しました（新規セッション）",
    "taskStep.completedReview": "完了・確認待ち",
    "taskStep.completedNoChanges": "完了・確認待ち (変更なし)",
    "taskStep.completedLandedBranch": "完了・確認待ち (Landed → {branch})",
    "taskStep.completedLanded": "完了・確認待ち (Landed)",
    "taskStep.needsInput": "要対応: {summary}",
    "taskStep.needsInputGeneric": "要対応（ユーザー操作待ち）",
    "taskStep.autoLanding": "自動 Land を実行中...",
    "taskStep.autoLandError": "完了・自動 Land エラー",
    "taskStep.interrupted": "中断されました",
    "taskStep.failed": "エラーで終了",

    // Voice Input & Readback (OS-standard STT & TTS)
    "voice.stopSpeaking": "読み上げ停止",
    "voice.stopSpeakingTitle": "読み上げを停止",
    "voice.readbackOnTitle": "音声読み上げ: ON（完了した返信とタスク完了通知を読み上げます・クリックでOFF）",
    "voice.readbackOffTitle": "音声読み上げ: OFF（クリックで完了返信・タスク完了通知の自動読み上げをON）",
    "voice.readbackDisableAria": "音声読み上げをオフにする",
    "voice.readbackEnableAria": "音声読み上げをオンにする",
    "voice.listeningLabel": "音声入力中 ({locale})",
    "voice.listeningHint": "話してください…（⌥Space で停止 / Esc でキャンセル）",
    "voice.dismissErrorAria": "音声入力エラーを閉じる",
    "voice.autoSendShort": "自動送信",
    "voice.autoSendOnTitle": "発話終了時に自動送信: ON（ハンズフリー送信・クリックでOFF）",
    "voice.autoSendOffTitle": "発話終了時に自動送信: OFF（クリックでONにすると発話終了後に即送信）",
    "voice.micStopTitle": "音声入力を停止 (⌥Space / Alt+Space) — {locale}",
    "voice.micStartTitle": "音声入力を開始 (⌥Space / Alt+Space) — {locale}",
    "voice.micStopAria": "音声入力を停止",
    "voice.micStartAria": "音声入力を開始",
    "settings.voiceTitle": "音声入力・読み上げ / Voice (OS 標準・無料)",
    "settings.voiceDescBeforeKbd": "チャット入力欄のマイクボタン（または ",
    "settings.voiceDescBetweenKbdAndCode": "）で音声入力、OS 標準 TTS（macOS ",
    "settings.voiceDescAfterCode": "）で返信やタスク完了通知を自動読み上げします。",
    "settings.voiceReadbackTitle": "返信・タスク完了を音声読み上げ (Voice Readback)",
    "settings.voiceReadbackDescBeforeCode": "完了した Conductor の返信（コードや URL を除いた要約）とタスク完了通知（例: 「T48 が完了しました」）を macOS ",
    "settings.voiceReadbackDescAfterCode": " で自動読み上げします。",
    "settings.voiceAutoSendTitle": "発話終了時に自動送信 (Auto-send on speech end)",
    "settings.voiceAutoSendDesc": "ON にすると音声入力の認識完了後すぐにチャットを送信します（OFF の場合は送信前に入力内容を確認・編集できます）。",

    // Remote Access & Android QR Setup
    "remote.title": "リモートアクセス / Tailscale Mobile Bridge",
    "remote.desc":
      "Tailscale 経由で Android アプリやモバイルブラウザから Conductor のチャット・タスクをリアルタイム操作します。",
    "remote.refreshTitle": "Tailscale ネットワーク情報を再検出",
    "remote.refreshBtn": "再検出",
    "remote.toggleTitle": "Remote Bridge サーバーを有効化",
    "remote.statusRunning": "稼働中 · SSE {count}台",
    "remote.statusError": "エラー",
    "remote.statusStopped": "停止中",
    "remote.toggleDescBeforeCode": "ON の間のみ ",
    "remote.toggleDescAfterCode": " で待受し、すべての API に Bearer Token 認証を必須とします。",
    "remote.qrHeading": "Android クイックセットアップ（QRコード）",
    "remote.qrSubheading":
      "2ステップで Android アプリの導入からデスクトップとのリンク設定まで完了します。",
    "remote.step1Badge": "Step 1",
    "remote.step1Title": "Android アプリをダウンロード",
    "remote.step1Desc":
      "スマホのカメラで読み取り、最新リリースの APK ファイルを直接ダウンロードしてインストールします。",
    "remote.step1QrAria": "Android APK ダウンロード用 QR コード",
    "remote.step1CopyUrl": "URL コピー",
    "remote.step1ReleasesLink": "GitHub Releases ページを開く",
    "remote.step2Badge": "Step 2",
    "remote.step2Title": "デスクトップとリンク（ペアリング）",
    "remote.step2DescActive":
      "Android アプリの「QRコードをスキャンしてリンク」または標準カメラで読み取ると、URL とトークンが自動設定されて即座に接続します。",
    "remote.step2QrAria": "デスクトップ連携用 QR コード",
    "remote.step2EndpointSelectorAria": "ペアリング接続方式を選択",
    "remote.step2ModeTailscale": "Tailscale",
    "remote.step2ModeLan": "LAN",
    "remote.step2TailscaleVariantAria": "Tailscale アドレス形式を選択",
    "remote.step2TailscaleIpBtn": "Tailscale IP",
    "remote.step2MagicDnsBtn": "MagicDNS",
    "remote.step2CurrentUrlLabel": "現在の接続先 URL",
    "remote.step2TailscaleUnavailableTitle": "Tailscale が未接続です",
    "remote.step2TailscaleUnavailableDesc":
      "Tailscale を起動してログインしたあと「再検出」を押してください。同一 Wi-Fi 内なら LAN 経由でもペアリングできます。",
    "remote.step2SwitchToLanBtn": "LAN QR を表示",
    "remote.step2LanUnavailableTitle": "LAN IP が未検出です",
    "remote.step2LanUnavailableDesc":
      "ローカルネットワークに接続してから「再検出」を押してください。",
    "remote.step2TailscaleLanHint":
      "Tailscale 未接続のため LAN URL を表示中です。外出先からも接続するには Tailscale を起動して「再検出」を押してください。",
    "remote.step2TailscaleWarning":
      "Tailscale IP が未検出です。Mac と Android の両方で Tailscale を ON にして「再検出」を押してください。",
    "remote.step2TokenHint":
      "認証トークンを含むため画面共有時はご注意ください。「再生成」で以前の QR を無効化できます。",
    "remote.step2DisabledDesc":
      "リンク用 QR コードを表示するには、Remote Bridge サーバーを有効化してください。",
    "remote.step2EnableBtn": "Remote Bridge を有効化して QR を表示",
    "remote.portLabel": "ポート番号（既定: 4789）",
    "remote.applyBtn": "適用",
    "remote.tailscaleDetection": "Tailscale / LAN 検出結果",
    "remote.lanIpLabel": "LAN IP",
    "remote.notDetected": "未検出",
    "remote.urlLabel": "接続 URL（Android Chrome でもそのまま開けます）",
    "remote.copyBtn": "コピー",
    "remote.copiedBtn": "コピー済み",
    "remote.bearerTokenLabel": "Bearer Token",
    "remote.hideTokenAria": "トークンを隠す",
    "remote.showTokenAria": "トークンを表示",
    "remote.regenerateBtn": "再生成",
    "remote.connectUriLabel": "Android アプリ一括接続 URI（そのまま貼り付け可能）",
    "remote.copyUriBtn": "URI コピー",
    "remote.manageTailnetNodesBtn": "他の Tailnet 端末へ接続・管理",

    // Tailnet Multi-Node Connection
    "settings.tailnetTabTitle": "Tailnet 端末",
    "tailnet.title": "Tailnet 複数端末接続（Tailscale）",
    "tailnet.desc":
      "同一 Tailnet 上にある複数の Conductor 端末（MagicDNS 名・Tailscale IP・ポート）を登録し、ワンクリックで接続先を切り替えてチャットやタスクをリアルタイム操作できます。",
    "tailnet.activeTargetLabel": "現在の接続先",
    "tailnet.localNodeLabel": "この端末（Local）",
    "tailnet.localBadge": "ローカル",
    "tailnet.remoteBadge": "リモート",
    "tailnet.connectedBadge": "接続中",
    "tailnet.connectingBadge": "接続中…",
    "tailnet.reconnectingBadge": "再接続中…",
    "tailnet.authErrorBadge": "認証エラー",
    "tailnet.offlineBadge": "オフライン",
    "tailnet.onlineBadge": "オンライン",
    "tailnet.checkingBadge": "確認中…",
    "tailnet.unknownBadge": "未確認",
    "tailnet.switchToLocalBtn": "ローカルへ戻る",
    "tailnet.connectBtn": "接続",
    "tailnet.reconnectBtn": "再接続",
    "tailnet.checkHealthBtn": "疎通確認",
    "tailnet.checkAllBtn": "すべて疎通確認",
    "tailnet.discoverBtn": "Tailnet をスキャン",
    "tailnet.discoveringBtn": "スキャン中…",
    "tailnet.editBtn": "編集",
    "tailnet.deleteBtn": "削除",
    "tailnet.registeredNodesTitle": "接続先端末一覧",
    "tailnet.noNodesHint":
      "まだリモート端末が登録されていません。下のフォームまたは Tailnet スキャンから端末を追加してください。",
    "tailnet.discoveredPeersTitle": "Tailnet 上で検出された端末",
    "tailnet.discoveredPeersEmpty":
      "「Tailnet をスキャン」を押すと tailscale status から同一 Tailnet 内の端末を取得します。",
    "tailnet.discoveredPeersCount": "{count} 台検出",
    "tailnet.peerAlreadyRegistered": "登録済み",
    "tailnet.peerPrefillBtn": "フォームに入力",
    "tailnet.peerOnline": "オンライン",
    "tailnet.peerOffline": "オフライン",
    "tailnet.formAddTitle": "Tailnet 端末を追加",
    "tailnet.formEditTitle": "Tailnet 端末を編集",
    "tailnet.uriImportLabel": "接続 URI / JSON から一括入力（任意）",
    "tailnet.uriImportPlaceholder": "conductor://connect?url=http://100.x.x.x:4789&token=...",
    "tailnet.uriImportBtn": "読み込む",
    "tailnet.uriImportInvalid": "conductor://connect または JSON 形式の接続 URI を入力してください。",
    "tailnet.labelField": "表示ラベル",
    "tailnet.labelPlaceholder": "例: Mac Studio (自宅)",
    "tailnet.schemeField": "スキーム",
    "tailnet.hostField": "MagicDNS 名 / Tailscale IP",
    "tailnet.hostPlaceholder": "例: mac-studio.tail1234.ts.net または 100.64.0.12",
    "tailnet.portField": "ポート",
    "tailnet.tokenField": "Bearer Token",
    "tailnet.tokenPlaceholder": "接続先端末の Remote Bridge Bearer Token",
    "tailnet.tokenKeepHint": "空欄のまま保存すると既存のトークンを維持します。",
    "tailnet.allowNonTailnetLabel": "Tailnet 境界外の外部ホストへの接続を明示的に許可する",
    "tailnet.outsideBoundaryWarning":
      "このホストは Tailscale（100.64.0.0/10・*.ts.net 等）および LAN の外側に判定されます。意図した接続先の場合のみ許可してください。",
    "tailnet.saveAndCheckBtn": "保存して疎通確認",
    "tailnet.updateBtn": "更新",
    "tailnet.cancelBtn": "キャンセル",
    "tailnet.switcherAria": "接続先端末を切り替え",
    "tailnet.switcherManageBtn": "Tailnet 端末を管理…",
    "tailnet.switcherLocalSubtitle": "この Mac 上の Conductor",
    "tailnet.remoteBannerTitle": "リモート端末に接続中: {label}",
    "tailnet.hostKindTailscaleIp": "Tailscale IP",
    "tailnet.hostKindTailscaleIpv6": "Tailscale IPv6",
    "tailnet.hostKindMagicDns": "MagicDNS",
    "tailnet.hostKindLan": "LAN",
    "tailnet.hostKindLoopback": "Loopback",
    "tailnet.hostKindExternal": "外部ホスト",
    "tailnet.tokenConfigured": "トークン設定済み",
    "tailnet.latencyMs": "{ms}ms",

    // Usage & Quota Dashboard
    "usage.periodAria": "集計期間",
    "usage.periodToday": "今日",
    "usage.periodWeek": "今週",
    "usage.periodMonth": "今月",
    "usage.periodAll": "累計",
    "usage.requestsCount": "{count} 件",
    "usage.turnsRecorded": "{count} ターン記録済み",
    "usage.quotaSectionTitle": "週次・月次クォータ（消費上限）",
    "usage.editLimitsBtn": "上限を編集",
    "usage.saveLimitsBtn": "保存",
    "usage.resetDefaultsBtn": "既定に戻す",
    "usage.weeklyLimitLabel": "週次上限（今週）",
    "usage.monthlyLimitLabel": "月次上限（今月）",
    "usage.unitUsd": "USD ($)",
    "usage.unitTokens": "トークン",
    "usage.limitInputPlaceholderUsd": "例: 25",
    "usage.limitInputPlaceholderTokens": "例: 5000000",
    "usage.limitValidationError": "0より大きい数値を入力してください。",
    "usage.statusOk": "正常",
    "usage.statusWarning": "注意 (80%超)",
    "usage.statusExceeded": "上限超過",
    "usage.remainingLabel": "残り {value}",
    "usage.overageLabel": "超過 +{value}",
    "usage.usedOfLimit": "{used} / {limit}",
    "usage.weeklyResetHint": "ローカル集計（月曜 0:00〜）",
    "usage.monthlyResetHint": "ローカル集計（毎月1日〜）",
    "usage.providerQuotasTitle": "プロバイダー公式クォータ / レートリミット",
    "usage.refreshQuotasBtn": "再取得",
    "usage.refreshingQuotas": "取得中...",
    "usage.windowWeekly": "週次クォータ (7日間)",
    "usage.windowMonthly": "月次クォータ (30日間)",
    "usage.windowFiveHour": "5時間ウィンドウ",
    "usage.windowDaily": "日次ウィンドウ (24h)",
    "usage.windowHours": "{hours}時間ウィンドウ",
    "usage.windowDays": "{days}日間ウィンドウ",
    "usage.windowPrimary": "プライマリ枠",
    "usage.windowSecondary": "セカンダリ枠",
    "usage.remainingPercent": "残り {pct}",
    "usage.usedPercent": "{pct} 消費",
    "usage.resetsAt": "リセット: {time}",
    "usage.creditsUnlimited": "クレジット: 無制限",
    "usage.creditsBalance": "クレジット残高: {balance}",
    "usage.providerQuotaFallbackNote":
      "AGY など公式クォータ API のないプロバイダーは、上の週次・月次予算ゲージ（ローカル集計）で消費割合を管理できます。",
    "usage.trendTitle": "使用量推移",
    "usage.trendDaily": "日別 (14日)",
    "usage.trendWeekly": "週別 (8週)",
    "usage.trendMetricCost": "利用料 (USD)",
    "usage.trendMetricTokens": "トークン",
    "usage.trendEmpty": "直近の使用データはまだありません",
    "usage.trendMaxLabel": "最大 {value}",
    "usage.totalTokens": "合計トークン",
    "usage.noRecordsYet": "まだ記録がありません",
    "usage.tokenBreakdown": "入力 / キャッシュ / 出力",
    "usage.inputLabel": "入力",
    "usage.cachedLabel": "キャッシュ",
    "usage.outputLabel": "出力",
    "usage.inputWithCacheCreateTitle": "通常入力 {input} + キャッシュ書込 {cacheCreate}",
    "usage.outputWithReasoningTitle": "推論トークン含む: {reasoning}",
    "usage.estimatedCostTitle": "推定API利用料",
    "usage.costTagExact": "実測",
    "usage.costTagMixed": "実測+推定",
    "usage.costTagEstimated": "API換算推定",
    "usage.costDetailMixed": "実測 {exact} / 推定 {estimated}",
    "usage.costDetailExact": "CLI 実測値 (USD)",
    "usage.costDetailEstimated": "API 従量課金換算 (USD)",
    "usage.costDetailNone": "USD 換算",
    "usage.emptyTitle": "この期間のトークン使用履歴はありません",
    "usage.emptyDesc":
      "チャット応答やプロジェクトワーカーが完了すると、プロバイダー・モデル・プロジェクト別に自動集計されます。",
    "usage.tableProvider": "プロバイダー別",
    "usage.tableModel": "モデル別",
    "usage.tableProject": "プロジェクト別",
    "usage.colTarget": "対象",
    "usage.colCount": "回数",
    "usage.colBreakdown": "入力 / キャッシュ / 出力",
    "usage.colTotal": "合計",
    "usage.colShare": "割合",
    "usage.colCost": "利用料 (USD)",
    "usage.generalChat": "一般チャット",
    "usage.subscriptionNoteBeforeCode":
      "Codex / AGY / Claude のサブスクリプション・CLI プランでは、消費トークン数と API 従量課金相当の推定金額を表示します（Claude CLI が ",
    "usage.subscriptionNoteAfterCode": " を返したターンは実測値を使用します）。",
    "usage.resetBtn": "履歴をリセット",
    "usage.resetConfirmBtn": "リセット実行",

    // Per-Chat Token & Cache Usage Indicator
    "chatUsage.pillAria": "このチャットのトークン使用量とキャッシュヒット率",
    "chatUsage.popoverTitle": "このチャットの使用量",
    "chatUsage.turnsCount": "{count} ターン",
    "chatUsage.unmeasuredBadge": "未計測 {count}",
    "chatUsage.liveBadge": "計測中",
    "chatUsage.cacheHitRateLabel": "キャッシュヒット率",
    "chatUsage.totalLabel": "合計",
    "chatUsage.inputTotalLabel": "入力合計",
    "chatUsage.cachedLabel": "キャッシュ",
    "chatUsage.uncachedLabel": "非キャッシュ",
    "chatUsage.cacheWriteLabel": "キャッシュ書込",
    "chatUsage.outputLabel": "出力",
    "chatUsage.reasoningLabel": "推論",
    "chatUsage.costLabel": "利用料",
    "chatUsage.recentTurnsTitle": "直近ターン",
    "chatUsage.turnNumber": "#{num}",
    "chatUsage.emptyUnmeasured": "未計測",
    "chatUsage.emptyNoTurns": "まだ応答がありません",
    "chatUsage.emptyLegacyHint": "使用量未対応の応答のみ ({count} ターン)",
    "chatUsage.openFullUsage": "全体の使用量を開く",

    // App Updates (GitHub Releases)
    "chat.settingsTitleWithUpdate": "設定（新しいアップデート {tag} があります）",
    "update.title": "アプリのアップデート",
    "update.desc":
      "GitHub Releases（goto-t-yuta/conductor）から最新バージョンを確認し、起動したままバックグラウンドで準備・ワンクリック適用できます。",
    "update.checkBtn": "アップデートを確認",
    "update.checkingBtn": "確認中...",
    "update.currentVersionLabel": "現在のバージョン",
    "update.latestVersionLabel": "最新リリース",
    "update.lastChecked": "最終確認: {time}",
    "update.notCheckedYet": "未確認",
    "update.devModeBadge": "開発モード (pnpm dev)",
    "update.devModeHint":
      "開発モードで実行中のため、アプリ本体の上書き適用は無効化されています。アップデート確認やバックグラウンドでのダウンロード・展開検証はテスト可能ですが、差し替えと再起動はパッケージ版（Conductor.app）でのみ実行されます。",
    "update.statusAvailable": "アップデートあり",
    "update.statusUpToDate": "最新です",
    "update.statusDownloading": "ダウンロード中",
    "update.statusStaging": "展開・検証中",
    "update.statusReadyToInstall": "適用準備完了",
    "update.statusInstalling": "再起動中",
    "update.statusDownloaded": "ダウンロード完了",
    "update.statusError": "確認エラー",
    "update.upToDateMessage": "お使いの Conductor は最新バージョンです。",
    "update.releaseNotesTitle": "リリースノート抜粋",
    "update.selectedAssetLabel": "対象パッケージ",
    "update.targetAppPathLabel": "更新対象アプリ",
    "update.noAssetForPlatform":
      "現在の環境 ({platform}) 向けの自動選択アセットが見つかりませんでした。リリースページから手動でダウンロードしてください。",
    "update.prepareUpdateBtn": "今すぐアップデートを準備",
    "update.prepareHintMac":
      "アプリを終了せず裏でダウンロード・展開・検証まで完了します。完了後は好きなタイミングでワンクリック再起動して適用できます。",
    "update.restartAndUpdateBtn": "再起動して今すぐ適用",
    "update.restartingBtn": "再起動して適用中…",
    "update.applyOnQuitLabel": "アプリの通常終了時に自動で適用する",
    "update.applyOnQuitHint":
      "今すぐ再起動しない場合でも、次回 Conductor を終了した際に最新版へ自動で差し替えます。",
    "update.downloadAndOpenBtn": "今すぐダウンロードして開く",
    "update.openReleasePageBtn": "リリースページを開く",
    "update.cancelDownloadBtn": "準備を中止",
    "update.openInstallerBtn": "インストーラーを開く",
    "update.showInFolderBtn": "フォルダで表示",
    "update.downloadingProgress": "バックグラウンドでダウンロード中… {percent}% ({downloaded} / {total})",
    "update.downloadingProgressIndeterminate": "バックグラウンドでダウンロード中… {downloaded}",
    "update.stagingProgress": "バックグラウンドで展開・検証中…（このまま作業を続けられます）",
    "update.readyToInstallHint":
      "最新版 ({tag}) の展開・検証が完了しました。「再起動して今すぐ適用」を押すと数秒で差し替え・再起動が完了します（手動コマンド不要）。",
    "update.readyToInstallDevModeHint":
      "最新版 ({tag}) の展開・検証が完了しました（開発モードのため、アプリ本体の上書き・再起動は無効化されています）。",
    "update.downloadedOpenedHint":
      "インストーラーを開きました。案内に従ってインストールを完了してください。",
    "update.downloadedManualHint":
      "ダウンロードが完了しました。下のボタンからインストーラーを開くか、フォルダで表示してください。",
    "update.macosGatekeeperHint":
      "macOS で「壊れているため開けません」と表示される場合は、/Applications へ移動後にターミナルで以下を実行してください:",
    "update.copyCommandAria": "macOS Gatekeeper 解除コマンドをコピー",
    "update.errorNetwork":
      "GitHub Releases への接続に失敗しました。ネットワーク接続を確認するか、リリースページを直接開いてください。",
    "update.errorRateLimit":
      "GitHub API のレート制限に達しました。しばらく待ってから再確認するか、リリースページを開いてください。",
    "update.errorNoRelease": "公開済みのリリースがまだ見つかりませんでした。",
    "update.errorDownloadFailed":
      "アップデートのダウンロードに失敗しました。既存のアプリは変更されていません。再試行するか、リリースページから直接ダウンロードしてください。",
    "update.errorStagingFailed":
      "アップデートパッケージの展開または検証に失敗しました。既存のアプリは変更されていません。再試行するか、リリースページから手動でダウンロードしてください。",
    "update.errorInstallFailed":
      "アップデートの適用を開始できませんでした。既存のアプリは変更されていません。書き込み権限を確認するか、リリースページから手動で更新してください。",
    "update.errorDevModeBlocked":
      "開発モード (!app.isPackaged) では、誤上書き防止のため自動適用を無効化しています。",
    "update.errorOpenFailed":
      "インストーラーを自動で開けませんでした。フォルダで表示して手動で起動してください。",
    "update.bannerAvailable": "新しいバージョン {tag} が利用可能です",
    "update.bannerDownloading": "アップデート ({tag}) を裏でダウンロード中… {percent}%",
    "update.bannerDownloadingIndeterminate": "アップデート ({tag}) を裏でダウンロード中…",
    "update.bannerStaging": "アップデート ({tag}) をバックグラウンドで展開・検証中…",
    "update.bannerReadyToInstall": "アップデート ({tag}) の適用準備が完了しました",
    "update.bannerReadyApplyOnQuitSuffix": "（終了時に自動適用）",
    "update.bannerInstalling": "アップデート ({tag}) を適用するため再起動しています…",
    "update.bannerDownloaded": "アップデート ({tag}) のダウンロードが完了しました",
    "update.bannerDetailsBtn": "詳細",
    "update.bannerDismissAria": "アップデート通知を閉じる",

    // Subagents (Autonomous Task Subagents)
    "subagentStatus.queued": "待機中",
    "subagentStatus.running": "稼働中",
    "subagentStatus.completed": "完了",
    "subagentStatus.failed": "失敗",
    "subagentStatus.cancelled": "停止",
    "subagentStatus.timed_out": "タイムアウト",
    "subagentStatus.interrupted": "中断",
    "sidebar.subagentsRunning": "並行ワーカー {running}稼働 · {completed}完了 / 計{total}",
    "sidebar.subagentsQueuedOnly": "並行ワーカー {queued}待機 · {completed}完了 / 計{total}",
    "sidebar.subagentsDone": "並行ワーカー {completed}/{total} 完了",
    "sidebar.subagentsWithFailures": "並行ワーカー {completed}完了 · {failed}失敗 / 計{total}",
    "sidebar.subagentsDynamicStep": "並列実行中 ({running}/{total}): {labels}",
    "inspector.subagentsTitle": "並行サブエージェント",
    "inspector.subagentsSummaryActive": "{running} 稼働中 · {completed} 完了 · {failed} 失敗",
    "inspector.subagentsSummaryQueuedSuffix": " · {queued} 待機中",
    "inspector.subagentsViewLog": "ログを見る",
    "inspector.subagentsHideLog": "ログを閉じる",
    "inspector.subagentsStop": "停止",
    "inspector.subagentsStopping": "停止中...",
    "inspector.subagentsChangedFiles": "{count} files 変更",
    "inspector.subagentsReadOnly": "読み取り専用",
    "inspector.subagentsOwnedPaths": "担当パス",
    "inspector.subagentsViolationWarning": "担当外パスの変更を検知: {paths}",
    "inspector.subagentsRealtimeLog": "リアルタイムログ ({count}件)",
    "inspector.subagentsPromptLabel": "サブエージェント指示",
    "inspector.subagentsOutputLabel": "出力プレビュー",
    "inspector.subagentsNoLogs": "ログはまだありません",
    "inspector.activityFilterAll": "すべて",
    "inspector.activityFilterParent": "親Workerのみ",
    "inspector.activityFilterSubagents": "サブエージェント ({count})",
    "settings.subagentsHeading": "並行サブエージェント（自律分割）",
    "settings.subagentsDesc":
      "親 Worker が大きなタスクを自律的に分割し、複数のサブエージェントで並行実行します。既定では同時実行数・予算とも無制限でマシンとモデルの力を全開で使えます。",
    "settings.subagentsEnabledLabel": "タスク内サブエージェント並列実行を有効にする",
    "settings.subagentsEnabledDesc":
      "OFF にすると親 Worker への Worker MCP 注入を無効化し、単一 Worker で実行します。",
    "settings.subagentsUnlimitedBadge": "無制限",
    "settings.subagentsUnlimitedPlaceholder": "無制限（空欄）",
    "settings.subagentsUnlimitedHint":
      "空欄にすると無制限になります。制限したい項目だけ正の数値を入力してください。",
    "settings.subagentsMaxPerTask": "1タスク同時実行上限",
    "settings.subagentsMaxGlobal": "アプリ全体同時実行上限",
    "settings.subagentsMaxTotalSpawns": "1タスク累計起動上限",
    "settings.subagentsBudgetSoftWarnUsd": "ソフト予算警告 (USD / タスク)",
    "settings.subagentsBudgetHardCapUsd": "ハード予算上限 (USD / タスク)",
    "settings.subagentsTokenHardCap": "トークン上限 (tokens / タスク)",
    "settings.subagentsDefaultModelTier": "既定モデルティア",
    "settings.subagentsTierInherit": "親 Worker と同一 (inherit)",
    "settings.subagentsTierBalanced": "バランス (balanced)",
    "settings.subagentsTierFast": "高速・軽量 (fast)",
    "settings.subagentsTierStrong": "高精度 (strong)",
    "settings.subagentsResetUnlimited": "すべて無制限に戻す",

    // Inbox & Scheduled Agent Jobs
    "inbox.headerPillLabel": "Inbox",
    "inbox.headerPillTitle": "汎用 Inbox と定期巡回ジョブを開く (⌘⇧I)",
    "inbox.modalTitle": "Inbox & 定期巡回ジョブ",
    "inbox.modalSubtitle": "優先度順に集約された対応候補と汎用スケジュールジョブを管理します",
    "inbox.tabInbox": "Inbox",
    "inbox.tabJobs": "定期巡回ジョブ",
    "inbox.kpiOpen": "未対応",
    "inbox.kpiHigh": "高優先度",
    "inbox.kpiConverted": "タスク化済み",
    "inbox.kpiDone": "完了 / 無視",
    "inbox.filterStatusAll": "すべて",
    "inbox.filterStatusOpen": "未対応",
    "inbox.filterStatusConverted": "タスク化済み",
    "inbox.filterStatusDone": "完了",
    "inbox.filterStatusDismissed": "無視",
    "inbox.filterPriorityAll": "全優先度",
    "inbox.priorityHigh": "高",
    "inbox.priorityMedium": "中",
    "inbox.priorityLow": "低",
    "inbox.filterSourceAll": "全ソース",
    "inbox.searchPlaceholder": "タイトル・要約・送信者・ソースで検索...",
    "inbox.addManualBtn": "手動追加",
    "inbox.runAllEnabledJobsBtn": "有効ジョブを実行",
    "inbox.openJobsTabBtn": "定期巡回ジョブを設定",
    "inbox.emptyTitle": "表示できる Inbox 項目はありません",
    "inbox.emptyDesc":
      "定期巡回ジョブを設定するか、エージェントから MCP ツール upsert_inbox_item を呼び出すと、対応が必要なタスクが優先度順にここへ集約されます。",
    "inbox.emptyFilteredDesc": "現在のフィルタ条件に一致する項目がありません。",
    "inbox.clearFiltersBtn": "フィルタをリセット",
    "inbox.openOriginalUrl": "元URLを開く",
    "inbox.openInAppBrowser": "右ブラウザで開く",
    "inbox.convertToTaskBtn": "タスク化して実行",
    "inbox.convertingBtn": "起動中...",
    "inbox.openLinkedTaskBtn": "タスク {code} を開く",
    "inbox.projectGeneral": "General（プロジェクトなし）",
    "inbox.markDone": "完了",
    "inbox.markDismissed": "無視",
    "inbox.reopen": "未対応に戻す",
    "inbox.dueLabel": "期限: {due}",
    "inbox.overdueBadge": "期限超過",
    "inbox.lastSeen": "最終確認: {time}",
    "inbox.manualFormTitle": "Inbox 項目を手動追加",
    "inbox.fieldTitle": "タイトル",
    "inbox.fieldTitlePlaceholder": "例: API 設計レビューへの返信",
    "inbox.fieldSource": "ソース",
    "inbox.fieldSourcePlaceholder": "例: Slack, Teams, Outlook, GitHub",
    "inbox.fieldPriority": "優先度",
    "inbox.fieldSender": "送信者（任意）",
    "inbox.fieldChannel": "チャンネル / 場所（任意）",
    "inbox.fieldDueAt": "期限（任意・ISO日付など）",
    "inbox.fieldSourceUrl": "元メッセージ URL（任意）",
    "inbox.fieldSummary": "要約 / 背景",
    "inbox.fieldSummaryPlaceholder": "対応内容や背景メモ",
    "inbox.fieldSuggestedPrompt": "タスク化時の作業指示（任意）",
    "inbox.fieldSuggestedPromptPlaceholder": "ワンクリックで Agent Task 化した際にワーカーへ渡す指示",
    "inbox.saveItemBtn": "追加する",

    // Scheduled Jobs
    "jobs.newJobBtn": "新規ジョブを作成",
    "jobs.templatesHeading": "テンプレートから作成",
    "jobs.templatesHint":
      "Conductor 本体は特定サービスや OAuth に依存しません。実行プロンプトから手元のスキル・CLI・MCP を呼び出し、upsert_inbox_item へ登録します。",
    "jobs.useTemplateBtn": "このテンプレートを使う",
    "jobs.emptyTitle": "定期巡回ジョブはまだありません",
    "jobs.emptyDesc":
      "上のテンプレートまたは「新規ジョブを作成」から、任意のプロンプトを定期実行して Inbox を自動更新できます。",
    "jobs.statusIdle": "待機中",
    "jobs.statusRunning": "実行中",
    "jobs.statusSuccess": "成功",
    "jobs.statusError": "エラー",
    "jobs.scheduleEveryMin": "{minutes}分ごと",
    "jobs.scheduleCron": "Cron: {expr}",
    "jobs.runNowBtn": "今すぐ実行",
    "jobs.stopRunBtn": "停止",
    "jobs.editBtn": "編集",
    "jobs.duplicateBtn": "複製",
    "jobs.enabledLabel": "有効",
    "jobs.disabledLabel": "無効",
    "jobs.lastRun": "最終実行: {time}",
    "jobs.neverRun": "未実行",
    "jobs.nextRun": "次回予定: {time}",
    "jobs.upsertedCount": "更新: {count}件",
    "jobs.runCount": "累計 {count}回",
    "jobs.editorCreateTitle": "定期巡回ジョブを作成",
    "jobs.editorEditTitle": "定期巡回ジョブを編集",
    "jobs.fieldName": "ジョブ名",
    "jobs.fieldNamePlaceholder": "例: 平日朝のメッセージ巡回",
    "jobs.fieldDescription": "説明（任意）",
    "jobs.fieldDescriptionPlaceholder": "このジョブの役割メモ",
    "jobs.fieldScheduleKind": "スケジュール方式",
    "jobs.scheduleKindInterval": "一定間隔（分）",
    "jobs.scheduleKindCron": "Cron 式（5フィールド）",
    "jobs.fieldIntervalMinutes": "実行間隔（分）",
    "jobs.fieldCronExpression": "Cron 式（分 時 日 月 曜日）",
    "jobs.cronValidNext": "次回実行予定: {time}",
    "jobs.cronInvalid": "Cron 式が無効です: {error}",
    "jobs.fieldProject": "対象プロジェクト（任意）",
    "jobs.fieldProvider": "実行プロバイダ",
    "jobs.providerDefault": "既定のワーカー設定を使用",
    "jobs.fieldPrompt": "実行プロンプト",
    "jobs.fieldPromptPlaceholder":
      "手元のスキル・CLI・MCP で情報を確認し、対応が必要な項目を `upsert_inbox_item` で登録してください...",
    "jobs.mcpHint":
      "利用可能な Inbox MCP ツール: upsert_inbox_item / list_inbox_items / update_inbox_item / delete_inbox_item",
    "jobs.saveJobBtn": "ジョブを保存",
    "jobs.preset15m": "15分ごと",
    "jobs.preset30m": "30分ごと",
    "jobs.preset60m": "1時間ごと",
    "jobs.presetWorkdays30m": "平日 9-19時 30分毎",
    "jobs.presetWeekday9am": "平日 朝9時",
  },
  en: {
    // Common & App
    "app.starting": "Starting Conductor...",
    "common.close": "Close",
    "common.cancel": "Cancel",
    "common.delete": "Delete",
    "common.retry": "Retry",
    "common.reload": "Reload",
    "common.copy": "Copy",
    "common.copied": "Copied",
    "common.loading": "Loading...",
    "common.stop": "Stop",
    "common.all": "All",
    "common.finder": "Finder",
    "common.revealInFinder": "Reveal in Finder",
    "common.copyPath": "Copy path",
    "common.copyPathWith": "Copy path: {path}",
    "common.error": "Error",

    // Task status & actions
    "taskStatus.queued": "Queued",
    "taskStatus.running": "Running",
    "taskStatus.needs_input": "Action Needed",
    "taskStatus.needs_review": "Needs Review",
    "taskStatus.done": "Completed",
    "taskStatus.failed": "Failed",
    "task.quickDoneLabel": "Done",
    "task.quickReopenLabel": "Reopen",
    "task.markDoneTitle": "Mark as done",
    "task.reopenTitle": "Reopen task",
    "task.doneBadge": "Completed",
    "task.runningBadge": "Running",
    "task.needsInputBadge": "Action Needed",
    "task.workerMessageBadge": "Worker Update",
    "task.unlandedBadge": "Unlanded",
    "task.replyToResume": "Reply to resume",
    "task.replyShort": "Reply",
    "task.replyToResumeTitle": "Mention this task in chat to reply and resume",
    "taskUserActionKind.login": "Login Required",
    "taskUserActionKind.mfa": "MFA / Verification",
    "taskUserActionKind.approval": "Approval Needed",
    "taskUserActionKind.decision": "Decision Needed",
    "taskUserActionKind.manual_step": "Manual Step",
    "taskUserActionKind.other": "User Action",
    "task.blockedRunning": "Cannot mark a running task as done. Stop the worker first.",
    "task.blockedUnlanded":
      "Cannot mark as done while unlanded changes remain. Land the changes (or remove the worktree) first.",
    "task.doneRecheckErrorTitle":
      "Re-checks parent repo state and marks done if already merged or auto-landable",

    // TaskSidebar & Questions
    "sidebar.tasks": "Tasks",
    "sidebar.addProjectTitle": "Add project folder (⌘O)",
    "sidebar.projectsCount": "Projects ({count})",
    "sidebar.autoDetected": "Auto-detected",
    "sidebar.addOne": "Add folder",
    "sidebar.addOneTitle": "Add a single project folder (⌘O)",
    "sidebar.scanDir": "Scan folder",
    "sidebar.scanDirTitle": "Bulk-add projects under a parent folder (⌘⇧O)",
    "sidebar.rescanTitle": "Rescan projects",
    "sidebar.searchProjectsPlaceholder": "Search projects...",
    "sidebar.customModeTitle": "Project override: {mode}",
    "sidebar.mentionInChat": "Mention in chat",
    "sidebar.removeFromList": "Remove from list",
    "sidebar.noMatchingProjects": "No matching projects",
    "sidebar.projectFilterMoreLabel": "+{count}",
    "sidebar.projectFilterMoreTitle": "Show and search {count} more projects",
    "sidebar.projectFilterMoreAria": "Open project filter list ({count} more)",
    "sidebar.projectFilterPopoverAria": "Filter tasks by project",
    "sidebar.projectFilterClearProjectTitle": "Clear {name} filter and show all tasks",
    "sidebar.projectFilterSelectProjectTitle": "Filter by {name} ({active} active / {total} total)",
    "sidebar.projectFilterTasksSection": "With Tasks",
    "sidebar.projectFilterOtherProjectsSection": "Other Projects",
    "sidebar.projectFilterAllTasksTitle": "Show all projects ({count} tasks)",
    "sidebar.projectFilterActiveBadgeTitle": "{active} active / {total} total",
    "sidebar.projectFilterTotalBadgeTitle": "{total} tasks",
    "sidebar.projectFilterShowAllBtn": "Show all projects",
    "sidebar.noTasksTitle": "No tasks yet",
    "sidebar.noTasksDescription":
      "Mention a project in chat to start a background worker — tasks will appear here automatically.",
    "sidebar.activeAndReview": "Active & Review",
    "sidebar.completed": "Completed",
    "sidebar.groupByProjectOnTitle": "Group by project: ON (click for flat list)",
    "sidebar.groupByProjectOffTitle": "Group by project: OFF (click to group by project)",
    "sidebar.groupByProjectAria": "Toggle grouping tasks by project",
    "sidebar.projectGroupRunningTitle": "{count} running",
    "sidebar.projectGroupNeedsInputTitle": "{count} need action",
    "sidebar.projectGroupReviewTitle": "{count} needs review",
    "sidebar.needsInputFilter": "Action Needed",
    "sidebar.needsInputFilterTitle": "Show only tasks waiting for user action",
    "sidebar.needsInputBadgeTitle": "{count} task(s) waiting for your action (click to filter)",
    "sidebar.noMatchingNeedsInput": "No tasks waiting for user action",
    "sidebar.projectGroupTotalTitle": "{count} tasks",
    "sidebar.projectGroupMatchTitle": "{filtered} of {total} matched",
    "sidebar.projectGroupExpandTitle": "Expand tasks for {name}",
    "sidebar.projectGroupCollapseTitle": "Collapse tasks for {name}",
    "sidebar.unassignedProject": "Unassigned",
    "sidebar.searchCompletedPlaceholder": "Search completed tasks...",
    "sidebar.searchCompletedAria": "Search completed tasks by title, project, or summary",
    "sidebar.searchCompletedTitle": "Filter by title, project, or summary",
    "sidebar.clearFilter": "Clear search filter",
    "sidebar.showingCount": "Showing {filtered} of {total}",
    "sidebar.noMatchingCompleted": "No matching completed tasks",
    "sidebar.clearFilterBtn": "Clear filter",
    "sidebar.openInBrowserTitle": "Open in right browser",
    "sidebar.stopWorker": "Stop worker",
    "sidebar.worktreeTitleParent": "Worktree: {branch} (base: {parent})",
    "sidebar.worktreeTitle": "Worktree: {branch}",
    "sidebar.pushPrTitle": "Push branch {branch} & create PR",
    "sidebar.landToBranchTitle": "Land changes to {branch} ({mode})",
    "sidebar.landChangesTitle": "Land changes ({mode})",
    "sidebar.questions": "Questions",
    "sidebar.questionsResizeAria": "Resize Questions section height",
    "sidebar.questionsResizeTitle": "Drag to resize height (double-click to reset)",
    "sidebar.questionsActiveTitle": "{count} active",
    "sidebar.questionsUnreadTitle": "{count} unread replies",
    "sidebar.questionsEmpty": "Ask a question in chat to track replies and progress here.",
    "sidebar.searchQuestionsPlaceholder": "Search questions...",
    "sidebar.searchQuestionsAria": "Search questions by text, project, or task (T# / title)",
    "sidebar.searchQuestionsTitle": "Filter by question, project, or task (T# / title)",
    "sidebar.noMatchingQuestions": "No matching questions",
    "sidebar.questionUnreadTooltip": "Unread completed reply",
    "sidebar.questionStreaming": "Streaming",
    "sidebar.questionUnread": "Unread",
    "questions.attachmentPrefix": "Attachments: {labels}",
    "questions.fallbackSnippet": "(Question)",
    "questions.thinking": "Thinking…",
    "questions.preparing": "Preparing response…",
    "questions.waiting": "Waiting for response…",
    "questions.endedWithError": "Ended with an error",
    "questions.answered": "Answered",

    // UnifiedChat & History & Mentions
    "chat.toggleSidebarTitle": "Toggle tasks sidebar (⌘B)",
    "chat.reconnect": "Reconnect",
    "chat.parallelResponding": "{count} active",
    "chat.stopAll": "Stop all",
    "chat.frontDeskProvider": "Chat Orchestrator (Fast)",
    "chat.workerProvider": "Project Worker (Default)",
    "chat.settingsTitle": "Settings (Language / Git Worktree / Usage)",
    "chat.usagePillTitle":
      "Usage / API Cost — Today: {todayTokens} tokens ({todayCost}) / All-time: {allTokens} tokens ({allCost})",
    "chat.usagePillEmptyTitle": "Show Usage / API Cost",
    "chat.toggleMarkdownTitle": "Open/Switch Markdown Viewer (⌘⇧M)",
    "chat.toggleRightPaneTitle": "Toggle right pane (Browser / Markdown) (⌘\\)",
    "chat.openImageTitle": "View image: {label}",
    "chat.openImageAria": "View image: {label}",
    "chat.removeAttachmentAria": "Remove {label}",
    "chat.composerPlaceholder":
      "Ask a question or give instructions across projects… (@ to mention project/task · non-blocking)",
    "chat.attachImage": "Attach image",
    "chat.screenshotBtn": "Screenshot",
    "chat.screenshotTitle": "Attach browser screenshot (⌘⇧S)",
    "chat.elementPickerBtn": "Pick Element",
    "chat.elementPickerTitle": "Pick a page element to attach to chat (⌘⇧P)",
    "chat.attachUrlTitle": "Attach current browser URL",
    "chat.errorsCountBtn": "Errors ({count})",
    "chat.attachErrorsTitle": "Attach browser console & network errors to chat",
    "chat.sendTitle": "Send (Enter) — non-blocking",
    "chat.welcomeHeading": "Orchestrate all your projects from one chat",
    "chat.welcomeSubtitle":
      "Fast, non-blocking multi-agent chat. Background workers manage tasks on the left while an embedded Chromium browser and Markdown viewer run on the right.",
    "chat.welcomeProjectsDetected":
      "{count} projects auto-detected (reference them by name or @mention)",
    "chat.welcomeProjectsScanning": "Scanning local projects...",
    "chat.welcomeAddFolder": "+ Add folder",
    "chat.welcomeSampleFallback": "project",
    "chat.welcomePrompt1Title": "Summarize recent project status",
    "chat.welcomePrompt1Body":
      "Summarize active branches and uncommitted changes across my recent projects.",
    "chat.welcomePrompt2Title": "Inspect {name}",
    "chat.welcomePrompt2Body": "Inspect {name} and break down the current issues into tasks.",
    "chat.welcomePrompt3Title": "Verify page in the right browser",
    "chat.welcomePrompt3Body":
      "Take a snapshot of the active page in the In-App Browser and check for console or network errors.",
    "chat.welcomePrompt4Title": "Start dev server & preview",
    "chat.welcomePrompt4Body":
      "Start the dev server for {name} and open it in the In-App Browser.",
    "chat.openTaskDetail": "Open Task Detail",
    "chat.reasoningProcess": "Reasoning",
    "chat.preparingReply": "Preparing response...",
    "chat.toolChipsSummary": "{count} tool calls ({breakdown})",
    "chat.toolChipsSummaryNoBreakdown": "{count} tool calls",
    "chat.toolChipsErrorSuffix": " · {count} error(s)",
    "chat.toolChipsExpandAria": "Expand tool call details",
    "chat.toolChipsCollapseAria": "Collapse tool call details",
    "chat.scrollToBottom": "Scroll to bottom",

    // ChatHistoryMenu
    "history.buttonTitle": "Chat history — restore previous conversations in one click",
    "history.title": "Chat History",
    "history.newChat": "New Chat",
    "history.searchPlaceholder": "Search history...",
    "history.noMatches": "No matching chat sessions",
    "history.activeBadge": "Active",
    "history.noMessages": "No messages",
    "history.messageCount": "{count} msgs",
    "history.undo": "Back",
    "history.deleteTitle": "Delete this chat from history",
    "history.newChatBtnTitle": "Start new chat (⌘N) — current chat is saved to history",
    "history.confirmDialogAria": "Confirm starting a new chat",
    "history.confirmTitle": "Start a new chat?",
    "history.confirmDesc":
      "Your current chat ({count} messages) will be saved to history and can be restored anytime.",
    "history.confirmActiveWarn": "{count} active responses will be stopped before saving.",
    "history.confirmStartBtn": "Start New Chat",
    "history.timeJustNow": "Just now",
    "history.timeMinutesAgo": "{count}m ago",
    "history.timeHoursAgo": "{count}h ago",
    "history.timeYesterday": "Yesterday",
    "history.timeDaysAgo": "{count}d ago",

    // Mentions
    "mention.selectedAria": "Selected mentions",
    "mention.removeTaskTitle": "Remove {code} mention",
    "mention.removeTaskAria": "Remove mention for {code} {title}",
    "mention.removeProjectTitle": "Remove @{name} mention",
    "mention.openTaskAria": "Open task: {tooltip}",
    "mention.popoverAria": "Mention suggestions",
    "mention.projectTasksTitle": "Tasks in @{name}/",
    "mention.defaultTitle": "Mention project or task",
    "mention.shortcutsHint": "↑↓ Navigate · Enter/Tab Select · Esc Close",
    "mention.noProjectTasks": "No matching tasks in {name}",
    "mention.noMatches": "No matching projects or tasks",
    "mention.filterTasksTitle": "Type @{name}/ to filter tasks",

    // TaskInspectorModal
    "inspector.statusAria": "Task status",
    "inspector.statusTitle": "Change task status",
    "inspector.statusUpdateError": "Failed to update task status",
    "inspector.refreshGitTitle": "Refresh Git status",
    "inspector.parentDirty": "Parent repository has uncommitted changes",
    "inspector.currentProjectBranch": "Current branch",
    "inspector.syncUpdated": "Auto-synced: {branch} ({before} → {after})",
    "inspector.syncUpToDate": "Synced: {branch} (up to date)",
    "inspector.syncSkipped": "Auto-sync skipped ({reason})",
    "inspector.syncReason.no_remote": "no remote",
    "inspector.syncReason.detached_head": "detached HEAD",
    "inspector.syncReason.not_default_branch": "non-default branch",
    "inspector.syncReason.operation_in_progress": "git operation in progress",
    "inspector.syncReason.dirty_working_tree": "dirty working tree",
    "inspector.syncReason.fetch_timeout": "fetch timed out",
    "inspector.syncReason.fetch_failed": "fetch failed",
    "inspector.syncReason.remote_ref_missing": "remote ref missing",
    "inspector.syncReason.local_ahead": "local commits ahead",
    "inspector.syncReason.diverged": "diverged from remote",
    "inspector.syncReason.ff_merge_failed": "fast-forward unavailable",
    "branch.currentTitle": "Checked-out branch: {branch}",
    "branch.workingBranchTitle": "Checked-out branch: {branch} (non-default working branch)",
    "branch.tooltip.projectCurrentRole": "Project current branch",
    "branch.tooltip.projectCurrentDetail": "Checked out in the parent repository",
    "branch.tooltip.projectWorkingTag": "Non-default",
    "branch.tooltip.projectWorkingDetail": "Parent repository is on a non-default working branch",
    "branch.tooltip.worktreeRole": "Task working branch (worktree)",
    "branch.tooltip.worktreeConflictTag": "Conflict",
    "branch.tooltip.worktreeErrorTag": "Land error",
    "branch.tooltip.worktreeLandTargetDetail": "Land target / base branch: {branch}",
    "branch.tooltip.worktreeBaseDetail": "Base branch: {branch}",
    "branch.tooltip.landedRole": "Landed target branch",
    "branch.tooltip.landedSourceDetail": "Source worktree branch: {branch}",
    "branch.tooltip.prRole": "PR branch (created)",
    "branch.tooltip.pushedRole": "Pushed branch",
    "branch.tooltip.targetRole": "Land target branch",
    "branch.tooltip.prTargetRole": "Push / PR branch",
    "inspector.conflictFiles": "Conflicted files: {files}",
    "inspector.aiResolveStarting": "Starting resolution...",
    "inspector.aiResolveBtn": "Resolve Conflict with AI",
    "inspector.landing": "Landing...",
    "inspector.pushPrGhTitle": "Push branch and create PR with gh CLI",
    "inspector.pushPrNoGhTitle": "Push branch (push only if gh CLI is not available)",
    "inspector.recheckLandBtn": "Re-check Land",
    "inspector.recheckLandTitle":
      "Re-check whether this worktree is already merged or has no diff (and retry local auto-land if the parent repo is now clean)",
    "inspector.recheckingLand": "Checking...",
    "inspector.forceDoneBtn": "Force Done",
    "inspector.forceDoneTitle":
      "Auto-marks as landed if already merged or empty; otherwise marks done while keeping the worktree intact",
    "inspector.deleteWorktree": "Remove Worktree",
    "inspector.summary": "Summary",
    "inspector.latestOutput": "Latest Worker Output",
    "inspector.finalReport": "Final Report",
    "inspector.liveProgress": "Live Progress",
    "inspector.streamingNow": "Streaming...",
    "inspector.progressLogSummary": "Progress log ({count})",
    "inspector.progressLogExpandAria": "Expand progress log",
    "inspector.progressLogCollapseAria": "Collapse progress log",
    "inspector.activityLog": "Activity Log ({count})",
    "inspector.toolLogSummary": "Tool execution log ({count} total: {breakdown})",
    "inspector.toolLogSummaryEmptyBreakdown": "Tool execution log ({count} total)",
    "inspector.toolLogMoreTools": "+{count} more",
    "inspector.toolLogExpandAria": "Expand tool execution log",
    "inspector.toolLogCollapseAria": "Collapse tool execution log",
    "inspector.openInBrowser": "Open in Browser",
    "inspector.userActionHeading": "User Action Required",
    "inspector.userActionDefaultSummary": "The worker paused and is waiting for your action or decision.",
    "inspector.userActionResumeHint": "How to resume",
    "inspector.replyInChat": "Reply & Resume in Chat",

    // SettingsModal
    "settings.title": "Conductor Settings",
    "settings.usageTabTitle": "Usage / API Cost",
    "settings.generalTab": "General",
    "settings.tabsAria": "Settings tabs",
    "settings.closeAria": "Close settings",
    "settings.languageTitle": "Language / Output Language",
    "settings.languageDesc":
      "Controls UI language, orchestrator replies, task titles/summaries, and worker completion reports.",
    "settings.integrationTitle": "Git Worktree Integration Mode (Global Default)",
    "settings.integrationDesc":
      "Each task worker runs in an isolated Git worktree. Choose how completed changes are integrated.",
    "settings.autoLandTitle": "Auto-Land on worker completion (with AI conflict resolution)",
    "settings.autoLandDesc":
      "Automatically lands completed worktrees in feature-branch and direct modes. On rebase conflict, the worker attempts self-resolution up to 2 times (per-task-pr stays manual Push/PR).",
    "settings.perProjectTitle": "Per-Project Overrides",
    "settings.perProjectDescBefore":
      "Override the integration mode for individual repositories (falls back to ",
    "settings.perProjectDescAfter": " in the repo root or the global default).",
    "settings.filterProjectsPlaceholder": "Filter projects...",
    "settings.noProjects": "No matching projects",
    "settings.projectModeAria": "Integration mode for {name}",
    "settings.defaultModeOption": "Default ({mode})",

    // UnifiedRightPane & ProjectSwitcher
    "rightPane.toggleFileTree": "Toggle file tree",
    "rightPane.tabsAria": "Tabs for {name}",
    "rightPane.unsavedChanges": "Unsaved changes",
    "rightPane.closeTabAria": "Close {title}",
    "rightPane.newBrowserTabTitle": "Open new browser tab",
    "rightPane.newTerminalTabTitle": "Open new terminal tab (⌘⇧T)",
    "rightPane.openMarkdownTitle": "Open Markdown file (⌘⌥O)",
    "rightPane.openMarkdownAria": "Open Markdown file",
    "rightPane.closePanel": "Close right panel",
    "rightPane.resizeFileTreeTitle": "Drag to resize file tree",
    "rightPane.emptyDesc":
      "No open tabs for this project yet. Manage Browser, Terminal, Markdown, Image, and Code tabs together in one strip.",
    "rightPane.newBrowserTabBtn": "New Browser Tab",
    "rightPane.newTerminalTabBtn": "New Terminal",
    "rightPane.openMarkdownBtn": "Open Markdown File",
    "rightPane.openFileTreeBtn": "Open File Tree",
    "rightPane.recentMarkdownHeader": "Recent Markdown ({name})",
    "rightPane.removeFromHistory": "Remove from history",
    "rightPane.dropMarkdown": "Drop Markdown files to open",
    "switcher.title": "Switch right-pane project: {name}",
    "switcher.listboxAria": "Switch project",
    "switcher.clearSearchAria": "Clear search",
    "switcher.openTabsSection": "Open Tabs",
    "switcher.allProjectsSection": "All Projects",

    // InAppBrowserPane
    "browser.back": "Back",
    "browser.forward": "Forward",
    "browser.stopLoading": "Stop loading",
    "browser.reload": "Reload",
    "browser.urlPlaceholder": "Enter localhost:3000 or URL...",
    "browser.devToolsTitle": "Toggle Chrome DevTools (⌘⌥I)",
    "browser.devToolsAria": "Toggle Chrome DevTools",
    "browser.openExternal": "Open in external browser",
    "browser.screenshotBtn": "Screenshot",
    "browser.screenshotTitle": "Attach page screenshot to chat (⌘⇧S)",
    "browser.screenshotAria": "Attach page screenshot to chat",
    "browser.pickerBtn": "Pick Element",
    "browser.pickerTitle": "Pick a page element to attach to chat (⌘⇧P)",
    "browser.pickerAria": "Element picker mode",
    "browser.attachUrlBtn": "Attach URL",
    "browser.attachUrlTitle": "Attach current browser URL to chat",
    "browser.attachUrlDisabledTitle": "Open a URL to attach it to chat",
    "browser.attachErrorsBtn": "Attach Errors",
    "browser.attachErrorsTitleWithCount": "Attach console/network errors ({count}) to chat",
    "browser.attachErrorsEmptyTitle": "Attach console/network errors to chat (no errors)",
    "browser.attachErrorsAria": "Attach console/network errors to chat",
    "browser.pickerBanner":
      "Element Picker: click any element on the page to attach its HTML/CSS and screenshot to chat (Esc to cancel)",
    "browser.pickerDone": "Done",
    "browser.emptyDesc":
      "Embedded Chromium with direct CDP automation. Agents can click, type, monitor console errors, and capture screenshots alongside full Chrome DevTools.",

    // MarkdownViewerPane & MarkdownView & Mermaid
    "markdown.openFileTitle": "Open file (⌘⌥O)",
    "markdown.pathPlaceholder": "Enter /path/to/README.md or file:// URL...",
    "markdown.renderedTitle": "Rendered preview",
    "markdown.rawTitle": "Code / Source editor",
    "markdown.tocTitle": "Heading outline ({count})",
    "markdown.noHeadingsTitle": "No headings",
    "markdown.autoReloadOnTitle": "Live auto-reload: ON (click to pause)",
    "markdown.autoReloadOffTitle": "Live auto-reload: OFF (click to resume)",
    "markdown.checkDiskTitle": "Check disk for changes",
    "markdown.manualReloadTitle": "Reload from disk",
    "markdown.attachFileTitle": "Attach this file to chat",
    "markdown.unsavedBadge": "Unsaved",
    "markdown.discardTitle": "Discard unsaved changes and reload from disk",
    "markdown.discardBtn": "Discard",
    "markdown.saveTitle": "Save (⌘S)",
    "markdown.savingBtn": "Saving...",
    "markdown.saveBtn": "Save",
    "markdown.linesCount": "{count} lines",
    "markdown.savedFeedback": "Saved",
    "markdown.reloadedFeedback": "Updated",
    "markdown.emptyDescBefore": "Preview and edit local ",
    "markdown.emptyDescAfter":
      " files with live auto-reload, heading outline, and source editing.",
    "markdown.recentFilesHeader": "Recently Opened",
    "markdown.externalDeleted":
      "This file was deleted on disk externally. Your unsaved edits are preserved (save to recreate).",
    "markdown.externalChanged":
      "This file changed on disk externally. Auto-reload was paused to protect your unsaved edits.",
    "markdown.dismissBanner": "Dismiss notification",
    "markdown.retrySave": "Retry Save",
    "markdown.editorHint": "⌘S to save · Tab to indent",
    "markdown.editorAria": "Markdown source editor for {fileName}",
    "markdown.openInViewerTitle": "Open in Markdown Viewer",
    "markdown.openHtmlInBrowserTitle": "Open in In-App Browser",
    "markdown.imageZoomTitle": "Click to enlarge",

    // External link context menu
    "linkMenu.ariaLabel": "Link actions menu",
    "linkMenu.openInAppBrowser": "Open in In-App Browser",
    "linkMenu.openInNewTab": "Open in New Browser Tab",
    "linkMenu.openInDefaultBrowser": "Open in Default Browser",
    "linkMenu.copyUrl": "Copy Link URL",
    "linkMenu.copiedToast": "Link URL copied",
    "markdown.imageLoadFailed": "Failed to load image",
    "markdown.imageRenderFailed": "Failed to display image data.",
    "markdown.imageLoading": "Loading {name}...",
    "markdown.videoLoadFailed": "Failed to load video",
    "markdown.videoRenderFailed": "Failed to play video (unsupported codec or corrupted file).",
    "markdown.videoLoading": "Loading {name}...",
    "markdown.videoRevealInFinder": "Reveal in Finder",
    "markdown.videoOpenInFinderTitle": "Reveal video file in Finder",
    "markdown.readFailed": "Failed to read file.",
    "markdown.saveFailed": "Failed to save file.",
    "markdown.reloadFailed": "Failed to reload file.",
    "mermaid.diagramTitle": "Show Mermaid diagram",
    "mermaid.codeTitle": "Show Mermaid source",
    "mermaid.renderFailed": "Failed to render Mermaid diagram",
    "mermaid.rendering": "Rendering Mermaid diagram...",

    // ImageViewerPane
    "image.fitTitle": "Fit to pane (0)",
    "image.actualSizeTitle": "Actual size 100% (1)",
    "image.zoomOutTitle": "Zoom out (-)",
    "image.zoomOutAria": "Zoom out",
    "image.zoomInTitle": "Zoom in (+)",
    "image.zoomInAria": "Zoom in",
    "image.bgGroupAria": "Background style",
    "image.bgChecker": "Grid",
    "image.bgDark": "Dark",
    "image.bgLight": "Light",
    "image.closeTabTitle": "Close this image tab",
    "image.copyPathAria": "Copy image path",
    "image.sourcePageTitle": "Open source page in browser: {url}",
    "image.sourcePageBtn": "Source",
    "image.emptyDesc":
      'Click "Open in Right Pane" from an image preview in chat or task details to inspect and zoom it here.',
    "image.loading": "Loading image...",
    "image.errorHeading": "Could not display image",
    "image.missingData": "Image data not found.",
    "image.clickActualSizeTitle": "Click to switch to actual size (100%)",
    "image.clickFitTitle": "Click to fit to pane (Fit)",
    "image.dblClickActualSizeTitle": "Double-click for actual size (100%) / Pinch to zoom",
    "image.dblClickFitTitle": "Double-click to fit pane / Scroll or drag to pan",
    "image.lightboxDialogAria": "Image preview: {label}",
    "image.lightboxOpenInRightPane": "Open in Right Pane",
    "image.lightboxOpenInRightPaneTitle": "Close modal and open in the right-pane Image Viewer",
    "image.lightboxCloseTitle": "Close (Esc)",
    "image.lightboxCloseAria": "Close image preview",
    "image.lightboxEscHint": "Press Esc or click outside to close",

    // CodeViewerPane & ProjectFileTree
    "code.copyContent": "Copy content",
    "code.wrapOn": "Word wrap: ON",
    "code.wrapOff": "Word wrap: OFF",
    "code.wrapAria": "Toggle word wrap",
    "code.empty": "Select a file from the file tree to preview its contents here.",
    "code.loading": "Loading file...",
    "code.binaryTitle": "Binary files cannot be previewed",
    "code.tooLargeTitle": "File size exceeds preview limit",
    "code.readErrorTitle": "Could not read file",
    "fileTree.aria": "Project file tree",
    "fileTree.revealFolder": "Reveal folder in Finder",
    "fileTree.refresh": "Refresh file tree",
    "fileTree.selectProjectTitle": "Select a project",
    "fileTree.selectProjectDesc":
      "Currently in General scope. Pick a project from the header switcher to browse its file tree.",
    "fileTree.filterPlaceholder": "Filter by filename...",
    "fileTree.clearFilterAria": "Clear filter",
    "fileTree.noMatches": "No matching files",
    "fileTree.noFiles": "No files to display",
    "fileTree.emptyDir": "(empty)",
    "fileTree.loadDirError": "Failed to load directory.",

    // TerminalPane
    "terminal.defaultTitle": "Terminal",
    "terminal.statusStarting": "Starting...",
    "terminal.statusRunning": "Running",
    "terminal.statusExited": "Exited (code {code})",
    "terminal.statusExitedNoCode": "Exited",
    "terminal.statusError": "Error",
    "terminal.restartBtn": "Restart",
    "terminal.restartTitle": "Restart terminal",
    "terminal.clearTitle": "Clear terminal",
    "terminal.copyTitle": "Copy selection",
    "terminal.pasteTitle": "Paste from clipboard",
    "terminal.newTabTitle": "Open new terminal tab",
    "terminal.fallbackBanner": "Running in fallback mode ({backend})",
    "terminal.exitedNotice":
      "Process exited (code: {code}). Click Restart or press Enter to start a new shell.",
    "terminal.exitedNoticeNoCode":
      "Process exited. Click Restart or press Enter to start a new shell.",
    "terminal.startFailed": "Failed to start terminal.",
    "terminal.ariaLabel": "Interactive terminal: {title}",

    // Main-process TaskEvent & currentStep labels
    "taskEvent.completedReview": "Completed (Needs Review)",
    "taskEvent.completedReviewUnlanded": "Completed (Needs Review · Unlanded)",
    "taskEvent.needsInput": "Action Needed (Waiting for User)",
    "taskEvent.workerMessage": "Message from Worker",
    "taskEvent.resumeHintLabel": "How to resume",
    "taskEvent.failed": "Failed",
    "taskEvent.noOutput": "(no output)",
    "taskEvent.noChangesLabel": "(no changes)",
    "taskEvent.autoLandNoop": "✅ Auto-land completed: {target} (no changes · worktree cleaned up)",
    "taskEvent.autoLandResolved": "✅ Auto-land completed: {target} (conflict auto-resolved)",
    "taskEvent.autoLandSuccess": "✅ Auto-land completed: {target}",
    "taskEvent.autoLandFailed": "⚠️ Auto-land failed: {message}",
    "taskEvent.conflictLimitReached": "Auto conflict resolution limit reached",
    "taskEvent.conflictResolveFailed": "Auto conflict resolution failed",
    "taskEvent.autoResumeFailed": "Auto-resume failed",
    "taskEvent.autoResumedSession": "Auto-resumed after restart (session continued)",
    "taskEvent.autoResumedNew": "Auto-resumed after restart (new session)",
    "taskStep.completedReview": "Completed · Needs Review",
    "taskStep.completedNoChanges": "Completed · Needs Review (no changes)",
    "taskStep.completedLandedBranch": "Completed · Needs Review (Landed → {branch})",
    "taskStep.completedLanded": "Completed · Needs Review (Landed)",
    "taskStep.needsInput": "Action needed: {summary}",
    "taskStep.needsInputGeneric": "Waiting for user action",
    "taskStep.autoLanding": "Auto-landing changes...",
    "taskStep.autoLandError": "Completed · Auto-land error",
    "taskStep.interrupted": "Interrupted",
    "taskStep.failed": "Ended with error",

    // Voice Input & Readback (OS-standard STT & TTS)
    "voice.stopSpeaking": "Stop speaking",
    "voice.stopSpeakingTitle": "Stop voice readback",
    "voice.readbackOnTitle": "Voice Readback: ON (reads completed replies and task completion notices — click to turn OFF)",
    "voice.readbackOffTitle": "Voice Readback: OFF (click to enable automatic readback of completed replies and task notices)",
    "voice.readbackDisableAria": "Disable voice readback",
    "voice.readbackEnableAria": "Enable voice readback",
    "voice.listeningLabel": "Listening ({locale})",
    "voice.listeningHint": "Speak now... (Option+Space to stop / Esc to cancel)",
    "voice.dismissErrorAria": "Dismiss voice input error",
    "voice.autoSendShort": "Auto-send",
    "voice.autoSendOnTitle": "Auto-send on speech end: ON (hands-free send — click to turn OFF)",
    "voice.autoSendOffTitle": "Auto-send on speech end: OFF (click to auto-send immediately when speech ends)",
    "voice.micStopTitle": "Stop voice input (Option+Space / Alt+Space) — {locale}",
    "voice.micStartTitle": "Start voice input (Option+Space / Alt+Space) — {locale}",
    "voice.micStopAria": "Stop voice input",
    "voice.micStartAria": "Start voice input",
    "settings.voiceTitle": "Voice Input & Readback (OS-Standard · Free)",
    "settings.voiceDescBeforeKbd": "Use the composer mic button (or ",
    "settings.voiceDescBetweenKbdAndCode": ") for voice input, and OS-standard TTS (macOS ",
    "settings.voiceDescAfterCode": ") to automatically read aloud completed replies and task notices.",
    "settings.voiceReadbackTitle": "Voice Readback (Completed Replies & Task Notices)",
    "settings.voiceReadbackDescBeforeCode": "Automatically reads completed Conductor replies (stripped of code/URLs) and concise task completion notices (e.g., \"T48 completed\") using macOS ",
    "settings.voiceReadbackDescAfterCode": ".",
    "settings.voiceAutoSendTitle": "Auto-send on speech end",
    "settings.voiceAutoSendDesc": "When ON, sends the message immediately after speech recognition finishes (when OFF, lets you review and edit before sending).",

    // Remote Access & Android QR Setup
    "remote.title": "Remote Access / Tailscale Mobile Bridge",
    "remote.desc":
      "Control Conductor chat and tasks in real time from the Android app or mobile browser over Tailscale.",
    "remote.refreshTitle": "Redetect Tailscale network info",
    "remote.refreshBtn": "Redetect",
    "remote.toggleTitle": "Enable Remote Bridge Server",
    "remote.statusRunning": "Running · {count} SSE",
    "remote.statusError": "Error",
    "remote.statusStopped": "Stopped",
    "remote.toggleDescBeforeCode": "Listens on ",
    "remote.toggleDescAfterCode": " only while ON, requiring Bearer Token authentication on all API endpoints.",
    "remote.qrHeading": "Android Quick Setup (QR Code)",
    "remote.qrSubheading":
      "Install the Android app and pair it with this desktop in 2 quick steps.",
    "remote.step1Badge": "Step 1",
    "remote.step1Title": "Download Android App",
    "remote.step1Desc":
      "Scan with your phone camera to directly download and install the latest Android APK.",
    "remote.step1QrAria": "QR code for downloading the Android APK",
    "remote.step1CopyUrl": "Copy URL",
    "remote.step1ReleasesLink": "Open GitHub Releases page",
    "remote.step2Badge": "Step 2",
    "remote.step2Title": "Link with Desktop (Pairing)",
    "remote.step2DescActive":
      "Scan using \"Scan QR to Link\" in the Android app or your system camera to auto-save the URL & token and connect immediately.",
    "remote.step2QrAria": "QR code for pairing with desktop Conductor",
    "remote.step2EndpointSelectorAria": "Select pairing connection mode",
    "remote.step2ModeTailscale": "Tailscale",
    "remote.step2ModeLan": "LAN",
    "remote.step2TailscaleVariantAria": "Select Tailscale address format",
    "remote.step2TailscaleIpBtn": "Tailscale IP",
    "remote.step2MagicDnsBtn": "MagicDNS",
    "remote.step2CurrentUrlLabel": "Endpoint URL",
    "remote.step2TailscaleUnavailableTitle": "Tailscale is not connected",
    "remote.step2TailscaleUnavailableDesc":
      "Start and sign in to Tailscale, then click Redetect. You can also pair over LAN on the same Wi-Fi.",
    "remote.step2SwitchToLanBtn": "Show LAN QR",
    "remote.step2LanUnavailableTitle": "LAN IP not detected",
    "remote.step2LanUnavailableDesc":
      "Connect to a local network, then click Redetect.",
    "remote.step2TailscaleLanHint":
      "Tailscale is not connected — showing LAN URL. Start Tailscale and click Redetect for remote access.",
    "remote.step2TailscaleWarning":
      "Tailscale IP not detected. Turn on Tailscale on both Mac and Android, then click Redetect.",
    "remote.step2TokenHint":
      "Contains your auth token — keep private when screen sharing. Click Regenerate to invalidate older QR codes.",
    "remote.step2DisabledDesc":
      "Enable the Remote Bridge server to generate a pairing QR code for your Android device.",
    "remote.step2EnableBtn": "Enable Remote Bridge & Show QR",
    "remote.portLabel": "Port (Default: 4789)",
    "remote.applyBtn": "Apply",
    "remote.tailscaleDetection": "Tailscale / LAN Detection",
    "remote.lanIpLabel": "LAN IP",
    "remote.notDetected": "Not detected",
    "remote.urlLabel": "Connection URL (also works in Android Chrome)",
    "remote.copyBtn": "Copy",
    "remote.copiedBtn": "Copied",
    "remote.bearerTokenLabel": "Bearer Token",
    "remote.hideTokenAria": "Hide token",
    "remote.showTokenAria": "Show token",
    "remote.regenerateBtn": "Regenerate",
    "remote.connectUriLabel": "Android One-Paste Connect URI",
    "remote.copyUriBtn": "Copy URI",
    "remote.manageTailnetNodesBtn": "Connect & Manage Tailnet Nodes",

    // Tailnet Multi-Node Connection
    "settings.tailnetTabTitle": "Tailnet Nodes",
    "tailnet.title": "Tailnet Multi-Node Connection (Tailscale)",
    "tailnet.desc":
      "Register multiple Conductor hosts across your Tailnet (MagicDNS, Tailscale IP, port) and switch active targets in one click for real-time chat and task control.",
    "tailnet.activeTargetLabel": "Active Target",
    "tailnet.localNodeLabel": "This Device (Local)",
    "tailnet.localBadge": "Local",
    "tailnet.remoteBadge": "Remote",
    "tailnet.connectedBadge": "Connected",
    "tailnet.connectingBadge": "Connecting...",
    "tailnet.reconnectingBadge": "Reconnecting...",
    "tailnet.authErrorBadge": "Auth Error",
    "tailnet.offlineBadge": "Offline",
    "tailnet.onlineBadge": "Online",
    "tailnet.checkingBadge": "Checking...",
    "tailnet.unknownBadge": "Unchecked",
    "tailnet.switchToLocalBtn": "Back to Local",
    "tailnet.connectBtn": "Connect",
    "tailnet.reconnectBtn": "Reconnect",
    "tailnet.checkHealthBtn": "Health Check",
    "tailnet.checkAllBtn": "Check All",
    "tailnet.discoverBtn": "Scan Tailnet",
    "tailnet.discoveringBtn": "Scanning...",
    "tailnet.editBtn": "Edit",
    "tailnet.deleteBtn": "Delete",
    "tailnet.registeredNodesTitle": "Target Devices",
    "tailnet.noNodesHint":
      "No remote Tailnet nodes registered yet. Add a host below or scan your Tailnet peers.",
    "tailnet.discoveredPeersTitle": "Discovered Tailnet Peers",
    "tailnet.discoveredPeersEmpty":
      "Click Scan Tailnet to discover peers in your Tailnet via tailscale status.",
    "tailnet.discoveredPeersCount": "{count} peers found",
    "tailnet.peerAlreadyRegistered": "Registered",
    "tailnet.peerPrefillBtn": "Prefill Form",
    "tailnet.peerOnline": "Online",
    "tailnet.peerOffline": "Offline",
    "tailnet.formAddTitle": "Add Tailnet Node",
    "tailnet.formEditTitle": "Edit Tailnet Node",
    "tailnet.uriImportLabel": "Quick Import Connect URI / JSON (optional)",
    "tailnet.uriImportPlaceholder": "conductor://connect?url=http://100.x.x.x:4789&token=...",
    "tailnet.uriImportBtn": "Import",
    "tailnet.uriImportInvalid": "Enter a valid conductor://connect URI or JSON pairing payload.",
    "tailnet.labelField": "Display Label",
    "tailnet.labelPlaceholder": "e.g. Mac Studio (Home)",
    "tailnet.schemeField": "Scheme",
    "tailnet.hostField": "MagicDNS Hostname / Tailscale IP",
    "tailnet.hostPlaceholder": "e.g. mac-studio.tail1234.ts.net or 100.64.0.12",
    "tailnet.portField": "Port",
    "tailnet.tokenField": "Bearer Token",
    "tailnet.tokenPlaceholder": "Remote Bridge Bearer Token from the target device",
    "tailnet.tokenKeepHint": "Leave blank while editing to keep the saved token.",
    "tailnet.allowNonTailnetLabel": "Explicitly allow connecting to a host outside the Tailnet boundary",
    "tailnet.outsideBoundaryWarning":
      "This host appears outside Tailscale (100.64.0.0/10, *.ts.net) and private LAN ranges. Only allow if this destination is intentional.",
    "tailnet.saveAndCheckBtn": "Save & Check Health",
    "tailnet.updateBtn": "Update",
    "tailnet.cancelBtn": "Cancel",
    "tailnet.switcherAria": "Switch active Conductor target device",
    "tailnet.switcherManageBtn": "Manage Tailnet Nodes...",
    "tailnet.switcherLocalSubtitle": "Local Conductor instance",
    "tailnet.remoteBannerTitle": "Connected to remote device: {label}",
    "tailnet.hostKindTailscaleIp": "Tailscale IP",
    "tailnet.hostKindTailscaleIpv6": "Tailscale IPv6",
    "tailnet.hostKindMagicDns": "MagicDNS",
    "tailnet.hostKindLan": "LAN",
    "tailnet.hostKindLoopback": "Loopback",
    "tailnet.hostKindExternal": "External",
    "tailnet.tokenConfigured": "Token saved",
    "tailnet.latencyMs": "{ms}ms",

    // Usage & Quota Dashboard
    "usage.periodAria": "Usage period",
    "usage.periodToday": "Today",
    "usage.periodWeek": "This Week",
    "usage.periodMonth": "This Month",
    "usage.periodAll": "All Time",
    "usage.requestsCount": "{count} reqs",
    "usage.turnsRecorded": "{count} turns recorded",
    "usage.quotaSectionTitle": "Weekly & Monthly Quota",
    "usage.editLimitsBtn": "Edit limits",
    "usage.saveLimitsBtn": "Save",
    "usage.resetDefaultsBtn": "Reset defaults",
    "usage.weeklyLimitLabel": "Weekly Limit (This Week)",
    "usage.monthlyLimitLabel": "Monthly Limit (This Month)",
    "usage.unitUsd": "USD ($)",
    "usage.unitTokens": "Tokens",
    "usage.limitInputPlaceholderUsd": "e.g. 25",
    "usage.limitInputPlaceholderTokens": "e.g. 5000000",
    "usage.limitValidationError": "Enter a number greater than 0.",
    "usage.statusOk": "On track",
    "usage.statusWarning": "Warning (>80%)",
    "usage.statusExceeded": "Exceeded",
    "usage.remainingLabel": "{value} remaining",
    "usage.overageLabel": "Over by {value}",
    "usage.usedOfLimit": "{used} / {limit}",
    "usage.weeklyResetHint": "Local window (Mon 00:00–)",
    "usage.monthlyResetHint": "Local window (1st of month–)",
    "usage.providerQuotasTitle": "Official Provider Quotas / Rate Limits",
    "usage.refreshQuotasBtn": "Refresh",
    "usage.refreshingQuotas": "Refreshing...",
    "usage.windowWeekly": "Weekly Quota (7d)",
    "usage.windowMonthly": "Monthly Quota (30d)",
    "usage.windowFiveHour": "5-Hour Window",
    "usage.windowDaily": "Daily Window (24h)",
    "usage.windowHours": "{hours}h Window",
    "usage.windowDays": "{days}d Window",
    "usage.windowPrimary": "Primary Window",
    "usage.windowSecondary": "Secondary Window",
    "usage.remainingPercent": "{pct} left",
    "usage.usedPercent": "{pct} used",
    "usage.resetsAt": "Resets: {time}",
    "usage.creditsUnlimited": "Credits: Unlimited",
    "usage.creditsBalance": "Credits balance: {balance}",
    "usage.providerQuotaFallbackNote":
      "Providers without an official quota API (such as AGY) are tracked via the local weekly & monthly budget gauges above.",
    "usage.trendTitle": "Usage Trend",
    "usage.trendDaily": "Daily (14d)",
    "usage.trendWeekly": "Weekly (8w)",
    "usage.trendMetricCost": "Cost (USD)",
    "usage.trendMetricTokens": "Tokens",
    "usage.trendEmpty": "No recent usage data yet",
    "usage.trendMaxLabel": "Peak {value}",
    "usage.totalTokens": "Total Tokens",
    "usage.noRecordsYet": "No usage recorded yet",
    "usage.tokenBreakdown": "Input / Cached / Output",
    "usage.inputLabel": "Input",
    "usage.cachedLabel": "Cached",
    "usage.outputLabel": "Output",
    "usage.inputWithCacheCreateTitle": "Input {input} + Cache write {cacheCreate}",
    "usage.outputWithReasoningTitle": "Includes reasoning tokens: {reasoning}",
    "usage.estimatedCostTitle": "Est. API Cost",
    "usage.costTagExact": "Exact",
    "usage.costTagMixed": "Exact + Est.",
    "usage.costTagEstimated": "API Estimate",
    "usage.costDetailMixed": "Exact {exact} / Est. {estimated}",
    "usage.costDetailExact": "CLI Reported Cost (USD)",
    "usage.costDetailEstimated": "API Pay-as-you-go Est. (USD)",
    "usage.costDetailNone": "USD Equivalent",
    "usage.emptyTitle": "No token usage recorded for this period",
    "usage.emptyDesc":
      "Usage is automatically aggregated by provider, model, and project as chat replies and workers complete.",
    "usage.tableProvider": "By Provider",
    "usage.tableModel": "By Model",
    "usage.tableProject": "By Project",
    "usage.colTarget": "Target",
    "usage.colCount": "Reqs",
    "usage.colBreakdown": "Input / Cached / Output",
    "usage.colTotal": "Total",
    "usage.colShare": "Share",
    "usage.colCost": "Cost (USD)",
    "usage.generalChat": "General Chat",
    "usage.subscriptionNoteBeforeCode":
      "For Codex / AGY / Claude subscriptions & CLI plans, token counts and pay-as-you-go API cost equivalents are shown (turns where Claude CLI reports ",
    "usage.subscriptionNoteAfterCode": " use the exact reported cost).",
    "usage.resetBtn": "Reset History",
    "usage.resetConfirmBtn": "Confirm Reset",

    // Per-Chat Token & Cache Usage Indicator
    "chatUsage.pillAria": "Token usage and cache hit rate for this chat",
    "chatUsage.popoverTitle": "Chat Usage",
    "chatUsage.turnsCount": "{count} turns",
    "chatUsage.unmeasuredBadge": "{count} unmeasured",
    "chatUsage.liveBadge": "Live",
    "chatUsage.cacheHitRateLabel": "Cache Hit Rate",
    "chatUsage.totalLabel": "Total",
    "chatUsage.inputTotalLabel": "Input",
    "chatUsage.cachedLabel": "Cached",
    "chatUsage.uncachedLabel": "Uncached",
    "chatUsage.cacheWriteLabel": "Cache Write",
    "chatUsage.outputLabel": "Output",
    "chatUsage.reasoningLabel": "Reasoning",
    "chatUsage.costLabel": "Cost",
    "chatUsage.recentTurnsTitle": "Recent Turns",
    "chatUsage.turnNumber": "#{num}",
    "chatUsage.emptyUnmeasured": "Unmeasured",
    "chatUsage.emptyNoTurns": "No replies yet",
    "chatUsage.emptyLegacyHint": "No usage reported ({count} turns)",
    "chatUsage.openFullUsage": "Open Full Usage",

    // App Updates (GitHub Releases)
    "chat.settingsTitleWithUpdate": "Settings (Update {tag} available)",
    "update.title": "App Updates",
    "update.desc":
      "Check for the latest Conductor releases from GitHub Releases (goto-t-yuta/conductor), prepare updates in the background, and apply with one click.",
    "update.checkBtn": "Check for Updates",
    "update.checkingBtn": "Checking...",
    "update.currentVersionLabel": "Current Version",
    "update.latestVersionLabel": "Latest Release",
    "update.lastChecked": "Last checked: {time}",
    "update.notCheckedYet": "Not checked yet",
    "update.devModeBadge": "Dev Mode (pnpm dev)",
    "update.devModeHint":
      "Running in development mode. Automatic app replacement is disabled to prevent accidental overwrites. You can still check releases and test background download & staging; applying and restarting is only enabled in packaged builds (Conductor.app).",
    "update.statusAvailable": "Update Available",
    "update.statusUpToDate": "Up to Date",
    "update.statusDownloading": "Downloading",
    "update.statusStaging": "Preparing",
    "update.statusReadyToInstall": "Ready to Apply",
    "update.statusInstalling": "Restarting",
    "update.statusDownloaded": "Ready to Install",
    "update.statusError": "Check Error",
    "update.upToDateMessage": "You are running the latest version of Conductor.",
    "update.releaseNotesTitle": "Release Notes",
    "update.selectedAssetLabel": "Update Package",
    "update.targetAppPathLabel": "Target App Bundle",
    "update.noAssetForPlatform":
      "No matching installer asset was found for your environment ({platform}). Please download manually from the release page.",
    "update.prepareUpdateBtn": "Prepare Update Now",
    "update.prepareHintMac":
      "Downloads, extracts, and verifies in the background while you keep working. Restart whenever you are ready to apply.",
    "update.restartAndUpdateBtn": "Restart & Update Now",
    "update.restartingBtn": "Restarting to Update…",
    "update.applyOnQuitLabel": "Apply automatically when quitting Conductor",
    "update.applyOnQuitHint":
      "If you keep working now, the staged update will swap cleanly the next time you quit Conductor.",
    "update.downloadAndOpenBtn": "Download & Open",
    "update.openReleasePageBtn": "Open Release Page",
    "update.cancelDownloadBtn": "Cancel Preparation",
    "update.openInstallerBtn": "Open Installer",
    "update.showInFolderBtn": "Show in Folder",
    "update.downloadingProgress": "Downloading in background… {percent}% ({downloaded} / {total})",
    "update.downloadingProgressIndeterminate": "Downloading in background… {downloaded}",
    "update.stagingProgress": "Extracting and verifying in the background… (you can keep working)",
    "update.readyToInstallHint":
      "Version {tag} is extracted and verified. Click \"Restart & Update Now\" to swap and relaunch in a few seconds with no manual commands.",
    "update.readyToInstallDevModeHint":
      "Version {tag} was extracted and verified in staging (app replacement and restart are disabled in Dev Mode).",
    "update.downloadedOpenedHint":
      "Installer opened. Follow the prompts to finish installing the update.",
    "update.downloadedManualHint":
      "Download complete. Open the installer below or reveal it in your folder.",
    "update.macosGatekeeperHint":
      "On macOS, if Gatekeeper says the app \"is damaged\", move Conductor.app to /Applications and run:",
    "update.copyCommandAria": "Copy macOS Gatekeeper fix command",
    "update.errorNetwork":
      "Could not connect to GitHub Releases. Check your network connection or open the release page directly.",
    "update.errorRateLimit":
      "GitHub API rate limit reached. Please wait and retry, or open the release page directly.",
    "update.errorNoRelease": "No published release was found yet.",
    "update.errorDownloadFailed":
      "Failed to download the update. Your existing app was not modified. Retry or download directly from the release page.",
    "update.errorStagingFailed":
      "Failed to extract or verify the update package. Your existing app was not modified. Retry or download directly from the release page.",
    "update.errorInstallFailed":
      "Could not start applying the update. Your existing app was not modified. Check write permissions or update manually from the release page.",
    "update.errorDevModeBlocked":
      "Automatic replacement is blocked in development mode (!app.isPackaged) to prevent accidental overwrites.",
    "update.errorOpenFailed":
      "Could not open the installer automatically. Reveal it in your folder to launch it manually.",
    "update.bannerAvailable": "New version {tag} is available",
    "update.bannerDownloading": "Downloading update ({tag}) in background… {percent}%",
    "update.bannerDownloadingIndeterminate": "Downloading update ({tag}) in background…",
    "update.bannerStaging": "Preparing update ({tag}) in background…",
    "update.bannerReadyToInstall": "Update ({tag}) is ready to apply",
    "update.bannerReadyApplyOnQuitSuffix": " (applies on quit)",
    "update.bannerInstalling": "Restarting to apply update ({tag})…",
    "update.bannerDownloaded": "Update ({tag}) downloaded and ready",
    "update.bannerDetailsBtn": "Details",
    "update.bannerDismissAria": "Dismiss update notification",

    // Subagents (Autonomous Task Subagents)
    "subagentStatus.queued": "Queued",
    "subagentStatus.running": "Running",
    "subagentStatus.completed": "Done",
    "subagentStatus.failed": "Failed",
    "subagentStatus.cancelled": "Cancelled",
    "subagentStatus.timed_out": "Timed out",
    "subagentStatus.interrupted": "Interrupted",
    "sidebar.subagentsRunning": "Subagents {running} active · {completed} done / {total}",
    "sidebar.subagentsQueuedOnly": "Subagents {queued} queued · {completed} done / {total}",
    "sidebar.subagentsDone": "Subagents {completed}/{total} done",
    "sidebar.subagentsWithFailures": "Subagents {completed} done · {failed} failed / {total}",
    "sidebar.subagentsDynamicStep": "Running in parallel ({running}/{total}): {labels}",
    "inspector.subagentsTitle": "Parallel Subagents",
    "inspector.subagentsSummaryActive": "{running} active · {completed} done · {failed} failed",
    "inspector.subagentsSummaryQueuedSuffix": " · {queued} queued",
    "inspector.subagentsViewLog": "View log",
    "inspector.subagentsHideLog": "Hide log",
    "inspector.subagentsStop": "Stop",
    "inspector.subagentsStopping": "Stopping...",
    "inspector.subagentsChangedFiles": "{count} files changed",
    "inspector.subagentsReadOnly": "Read-only",
    "inspector.subagentsOwnedPaths": "Owned paths",
    "inspector.subagentsViolationWarning": "Changes outside owned paths detected: {paths}",
    "inspector.subagentsRealtimeLog": "Realtime log ({count})",
    "inspector.subagentsPromptLabel": "Subagent prompt",
    "inspector.subagentsOutputLabel": "Output preview",
    "inspector.subagentsNoLogs": "No logs yet",
    "inspector.activityFilterAll": "All",
    "inspector.activityFilterParent": "Parent worker only",
    "inspector.activityFilterSubagents": "Subagents ({count})",
    "settings.subagentsHeading": "Parallel Subagents (Autonomous Split)",
    "settings.subagentsDesc":
      "Allow parent workers to autonomously split large tasks and execute independent parts in parallel. Concurrency and budgets are unlimited by default so you can use full hardware & model capacity.",
    "settings.subagentsEnabledLabel": "Enable autonomous in-task subagents",
    "settings.subagentsEnabledDesc":
      "When OFF, Worker MCP is not injected and parent workers run single-threaded.",
    "settings.subagentsUnlimitedBadge": "Unlimited",
    "settings.subagentsUnlimitedPlaceholder": "Unlimited (blank)",
    "settings.subagentsUnlimitedHint":
      "Leave blank for unlimited. Enter a positive number only for limits you want to enforce.",
    "settings.subagentsMaxPerTask": "Max concurrent per task",
    "settings.subagentsMaxGlobal": "Max concurrent global",
    "settings.subagentsMaxTotalSpawns": "Max total spawns per task",
    "settings.subagentsBudgetSoftWarnUsd": "Soft budget warning (USD / task)",
    "settings.subagentsBudgetHardCapUsd": "Hard budget cap (USD / task)",
    "settings.subagentsTokenHardCap": "Token hard cap (tokens / task)",
    "settings.subagentsDefaultModelTier": "Default model tier",
    "settings.subagentsTierInherit": "Inherit parent (inherit)",
    "settings.subagentsTierBalanced": "Balanced (balanced)",
    "settings.subagentsTierFast": "Fast (fast)",
    "settings.subagentsTierStrong": "Strong (strong)",
    "settings.subagentsResetUnlimited": "Reset all limits to unlimited",

    // Inbox & Scheduled Agent Jobs
    "inbox.headerPillLabel": "Inbox",
    "inbox.headerPillTitle": "Open generic Inbox & Scheduled Jobs (⌘⇧I)",
    "inbox.modalTitle": "Inbox & Scheduled Jobs",
    "inbox.modalSubtitle": "Review prioritized action items and manage generic scheduled agent jobs",
    "inbox.tabInbox": "Inbox",
    "inbox.tabJobs": "Scheduled Jobs",
    "inbox.kpiOpen": "Open",
    "inbox.kpiHigh": "High Priority",
    "inbox.kpiConverted": "Converted",
    "inbox.kpiDone": "Done / Dismissed",
    "inbox.filterStatusAll": "All",
    "inbox.filterStatusOpen": "Open",
    "inbox.filterStatusConverted": "Converted",
    "inbox.filterStatusDone": "Done",
    "inbox.filterStatusDismissed": "Dismissed",
    "inbox.filterPriorityAll": "All Priorities",
    "inbox.priorityHigh": "High",
    "inbox.priorityMedium": "Medium",
    "inbox.priorityLow": "Low",
    "inbox.filterSourceAll": "All Sources",
    "inbox.searchPlaceholder": "Search by title, summary, sender, or source...",
    "inbox.addManualBtn": "Add Item",
    "inbox.runAllEnabledJobsBtn": "Run Enabled Jobs",
    "inbox.openJobsTabBtn": "Configure Scheduled Jobs",
    "inbox.emptyTitle": "No Inbox items to display",
    "inbox.emptyDesc":
      "Configure a scheduled job or call Conductor's upsert_inbox_item MCP tool from any agent to collect prioritized action items here.",
    "inbox.emptyFilteredDesc": "No items match the current filter criteria.",
    "inbox.clearFiltersBtn": "Reset Filters",
    "inbox.openOriginalUrl": "Open Source URL",
    "inbox.openInAppBrowser": "Open in Right Browser",
    "inbox.convertToTaskBtn": "Start Agent Task",
    "inbox.convertingBtn": "Starting...",
    "inbox.openLinkedTaskBtn": "Open Task {code}",
    "inbox.projectGeneral": "General (No Project)",
    "inbox.markDone": "Done",
    "inbox.markDismissed": "Dismiss",
    "inbox.reopen": "Reopen",
    "inbox.dueLabel": "Due: {due}",
    "inbox.overdueBadge": "Overdue",
    "inbox.lastSeen": "Last seen: {time}",
    "inbox.manualFormTitle": "Add Inbox Item Manually",
    "inbox.fieldTitle": "Title",
    "inbox.fieldTitlePlaceholder": "e.g. Reply to API design review",
    "inbox.fieldSource": "Source",
    "inbox.fieldSourcePlaceholder": "e.g. Slack, Teams, Outlook, GitHub",
    "inbox.fieldPriority": "Priority",
    "inbox.fieldSender": "Sender (optional)",
    "inbox.fieldChannel": "Channel / Location (optional)",
    "inbox.fieldDueAt": "Due Date (optional ISO date)",
    "inbox.fieldSourceUrl": "Source Message URL (optional)",
    "inbox.fieldSummary": "Summary / Context",
    "inbox.fieldSummaryPlaceholder": "Background details and required action",
    "inbox.fieldSuggestedPrompt": "Worker Prompt on Task Conversion (optional)",
    "inbox.fieldSuggestedPromptPlaceholder": "Instructions passed to the worker when converted to an Agent Task",
    "inbox.saveItemBtn": "Add to Inbox",

    // Scheduled Jobs
    "jobs.newJobBtn": "New Job",
    "jobs.templatesHeading": "Start from a Template",
    "jobs.templatesHint":
      "Conductor stays 100% service-agnostic with zero OAuth coupling. Prompts invoke your local skills, CLIs, or MCP servers and upsert results via upsert_inbox_item.",
    "jobs.useTemplateBtn": "Use Template",
    "jobs.emptyTitle": "No scheduled jobs yet",
    "jobs.emptyDesc":
      "Pick a starter template above or create a custom job to run an agent prompt periodically and keep your Inbox updated.",
    "jobs.statusIdle": "Idle",
    "jobs.statusRunning": "Running",
    "jobs.statusSuccess": "Success",
    "jobs.statusError": "Error",
    "jobs.scheduleEveryMin": "Every {minutes}m",
    "jobs.scheduleCron": "Cron: {expr}",
    "jobs.runNowBtn": "Run Now",
    "jobs.stopRunBtn": "Stop",
    "jobs.editBtn": "Edit",
    "jobs.duplicateBtn": "Duplicate",
    "jobs.enabledLabel": "Enabled",
    "jobs.disabledLabel": "Disabled",
    "jobs.lastRun": "Last run: {time}",
    "jobs.neverRun": "Never run",
    "jobs.nextRun": "Next run: {time}",
    "jobs.upsertedCount": "Upserted: {count}",
    "jobs.runCount": "{count} runs",
    "jobs.editorCreateTitle": "Create Scheduled Job",
    "jobs.editorEditTitle": "Edit Scheduled Job",
    "jobs.fieldName": "Job Name",
    "jobs.fieldNamePlaceholder": "e.g. Weekday Morning Message Triage",
    "jobs.fieldDescription": "Description (optional)",
    "jobs.fieldDescriptionPlaceholder": "Short note on what this job collects",
    "jobs.fieldScheduleKind": "Schedule Type",
    "jobs.scheduleKindInterval": "Interval (minutes)",
    "jobs.scheduleKindCron": "Cron Expression (5-field)",
    "jobs.fieldIntervalMinutes": "Interval (minutes)",
    "jobs.fieldCronExpression": "Cron Expression (min hour dom month dow)",
    "jobs.cronValidNext": "Next scheduled run: {time}",
    "jobs.cronInvalid": "Invalid cron expression: {error}",
    "jobs.fieldProject": "Target Project (optional)",
    "jobs.fieldProvider": "Agent Provider",
    "jobs.providerDefault": "Use default worker provider",
    "jobs.fieldPrompt": "Execution Prompt",
    "jobs.fieldPromptPlaceholder":
      "Inspect your local skills, CLIs, or MCP tools and call `upsert_inbox_item` for actionable items...",
    "jobs.mcpHint":
      "Available Inbox MCP tools: upsert_inbox_item / list_inbox_items / update_inbox_item / delete_inbox_item",
    "jobs.saveJobBtn": "Save Job",
    "jobs.preset15m": "Every 15m",
    "jobs.preset30m": "Every 30m",
    "jobs.preset60m": "Hourly",
    "jobs.presetWorkdays30m": "Weekdays 9–19h / 30m",
    "jobs.presetWeekday9am": "Weekdays 9:00 AM",
  },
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
      case "run_scheduled_job":
        return "Run scheduled job";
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
    case "run_scheduled_job":
      return "定期ジョブを実行";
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
            "Creates a conductor/<slug> branch automatically when the parent repo is on main/master, rebasing subsequent tasks onto the same branch.",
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
          "親リポジトリが main / master の場合は自動で conductor/<slug> ブランチを作成し、後続タスクも同じブランチへリベースして順次統合します。",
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
