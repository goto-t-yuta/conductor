# Conductor 別コンテキスト・エージェントコードレビュー機能（レビュワー機能）アーキテクチャ設計書

- **対象プロジェクト**: Conductor（Electron デスクトップ・マルチエージェントオーケストレーター）
- **ステータス**: 設計策定（Draft / Implementation Blueprint — 本番コード未変更）
- **目的**: 実装担当 Worker とは独立したフレッシュコンテキスト・Read-Only 権限のレビューエージェントを Conductor のタスクライフサイクル（自動・手動）に組み込み、Auto-Land や PR 作成前に重大な欠陥を検出し、安全な境界のもとで自動修正ループおよび人間の最終判断を支援する仕組みを定義する。

---

## 1. エグゼクティブサマリー

### 1.1 背景と課題

Conductor の現行アーキテクチャでは、親チャット（Orchestrator）が `start_worker` で隔離された Git Worktree 上に実装 Worker を起動し、Worker のターン完了と同時に `autoLandOnComplete` が有効であれば即座に `runAutoLandForCompletedTask()` を実行して対象ブランチへ Land し、Worktree を削除した後に `needs_review` へ遷移する（`src/main/conductor-controller.ts` L8536-8565, L11876-11898, L7939-8178）。

この高速なフローには、品質保証上の 3 つの構造的ギャップがある。

1. **自己レビューの確証バイアス**: 実装 Worker 自身に「最後に自分の変更を確認して」と指示しても、実装時の試行錯誤や正当化が同一コンテキストに残っているため、自分の見落としや仕様解釈の誤りを追認しやすい。
2. **Auto-Land 前の独立品質ゲート不在**: 現状は Worker 完了直後に無条件で Auto-Land が走るため、仕様漏れ・エッジケースのバグ・セキュリティ欠陥がそのまま親ブランチへ取り込まれ、Worktree も削除されてしまう。
3. **人間レビューの認知負荷**: 複数タスクを並列実行できる Conductor の強みが増すほど、人間が全タスクの生の差分をゼロから精査するコストがボトルネックになる。

### 1.2 推奨アーキテクチャの結論（6 本柱）

| 設計領域 | 採用方針 | 核心となる理由 |
| --- | --- | --- |
| **1. コンテキスト分離と権限** | **完全フレッシュコンテキスト＋MCP 未注入＋3 層 Read-Only 強制**（プロバイダ別サンドボックス／ツール制限＋実行前後 `git status` フィンガープリント検証） | 実装者の確証バイアスを遮断し、レビュー中の意図しないファイル改変・再帰起動を物理的に防止する。 |
| **2. 入力設計（ノイズ抑制）** | **2 段階・最小高シグナル入力**（タスク要件＋変更差分＋規約ファイル参照＋テスト実行結果のみ渡し、実装者の思考・試行錯誤ログは渡さない） | 大量コンテキスト投入による Attention Dilution（SWE-PRBench の知見）と自己正当化バイアスの持ち込みを防ぐ。 |
| **3. ステータス・データモデル** | **直交サブステート `reviewStatus` の導入**（既存 `AgentTaskStatus` 6 値は維持し、既存 `landStatus` と同じ直交パターンで `review` 状態を管理） | `task-status.ts`・`task-sidebar.ts`・`task-auto-resume.ts`・既存テストとの互換性を保ちつつ、`running` 中のガードや `needs_review`（人間確認待ち）の意味を一貫させる。 |
| **4. ライフサイクル統合** | **Worker 完了 → レビューゲート → Auto-Land** の順序で挿入（Worktree 生存中に実行） | 欠陥がある状態で親ブランチを汚さず、差し戻し修正も同一 Worktree 上でシームレスに継続できる。 |
| **5. 修正ループと安全境界** | **高確信・根拠付き `blocker` のみ自動差し戻し**（最大反復 2 回・非収束早期打ち切り・上限到達時は Auto-Land 保留で人間エスカレーション） | 偽陽性・スタイル指摘での無限ループとトークン浪費を防ぎ、最終的な Land / マージ判断権を人間に保持する。 |
| **6. モデル選択** | **グローバル既定 → プロジェクト設定（UI / `.conductor.json`）→ 実行時指定**の 3 階層＋**クロスモデル選択オプション** | 単一プロバイダ利用者とマルチプロバイダ利用者の双方に最適化しつつ、モデルバイアス偽陽性を規約・テスト根拠で抑制する。 |

---

## 2. エージェント／LLM コードレビューのベストプラクティス調査

信頼できる公開ドキュメント・エンジニアリング報告・査読／プレプリント論文をもとに、別コンテキストレビューの有効性と設計上の要点を整理する。

### 2.1 なぜ「別コンテキスト」のレビューが有効なのか

1. **確証バイアスとコンテキスト汚染の遮断**:
   - Anthropic の *Building Effective Agents* では、生成者と評価者を分離してフィードバックを反復する **Evaluator-Optimizer パターン** が、明確な評価基準があるタスク（コード品質・仕様適合）で有効であることが示されている（[Anthropic: Building Effective Agents](https://www.anthropic.com/research/building-effective-agents)）。
   - Claude Code 公式ドキュメントでも、コードレビューを独立コンテキストのサブエージェントに切り出すことで、実装セッションの試行錯誤履歴を引き継がず客観的に評価でき、かつメインセッションのコンテキスト消費を抑えられることが推奨されている（[Claude Code Best Practices](https://code.claude.com/docs/en/best-practices), [Subagents in Claude Code](https://claude.com/resources/articles/subagents-in-claude-code)）。
2. **Read-Only 権限の分離**:
   - レビューエージェントには読み取り・検索・`git diff` のみを許可し、ファイル編集や破壊的コマンドを禁止することで、「レビュー中に勝手に書き換えて検証と修正の境界が曖昧になる事故」を構造的に防げる（[Subagents in Claude Code](https://claude.com/resources/articles/subagents-in-claude-code), [Claude Code Permission Modes](https://code.claude.com/docs/en/permission-modes)）。
3. **人間ボトルネックの解消（Harness Engineering）**:
   - OpenAI の *Harness Engineering* および Codex Code Review の実践では、エージェントが高速にコードを生成する時代には「人間の注意力」が最大のボトルネックになるため、エージェント間レビューと `AGENTS.md` に基づくリポジトリ固有ルール検証を人間レビューの前段に置く設計が有効とされる（[OpenAI: Harness Engineering](https://openai.com/index/harness-engineering/), [OpenAI: Custom Code Review Rules for Codex](https://developers.openai.com/blog/custom-code-review-rules-for-codex)）。

### 2.2 実証研究から得られた設計上の重要知見（2025–2026）

| 観点 | 調査で得られたエビデンス | Conductor 設計への反映 |
| --- | --- | --- |
| **入力コンテキスト量（Attention Dilution）** | **SWE-PRBench**（350 件の実 PR 評価、2026 年 3 月）では、フロンティア LLM でも標準 diff での人間指摘検出率は 15%〜31% に留まり、さらに**ファイル全文やインポートグラフ等を無差別に大量投入すると注意希薄化（Attention Dilution）で精度が単調低下する**ことが示された（[arXiv:2603.26130](https://arxiv.org/abs/2603.26130)）。 | 差分＋受け入れ条件＋規約ファイル参照の**最小高シグナル入力**を基本とし、周辺コードはレビュワーが必要箇所だけ Read / Grep ツールでオンデマンド取得する 2 段階設計にする。 |
| **決定論的検証の先行と偽陽性削減** | 産業界の実証研究（2026 年 1 月）では、静的解析やテストなど決定論的シグナルを前段に置き、狭いコード文脈とデータフロー根拠を LLM に検証させるハイブリッド構成により、偽陽性を 94%〜98% 削減できることが報告されている（[arXiv:2601.18844](https://arxiv.org/abs/2601.18844)）。また GitHub Copilot Code Review 公式ガイドも、厳格に強制すべき規則は Linter/CI に任せ、カスタム指示は曖昧語を避け具体的に書くべきと明記している（[GitHub Docs: Customize Copilot Code Review](https://docs.github.com/en/copilot/tutorials/customize-code-review)）。 | スタイル・フォーマット・単純な型エラーは実装側の型チェック／テスト／Linter に委ね、LLM レビュワーには**ロジック欠陥・仕様漏れ・エッジケース・セキュリティ・並行性**に集中させる。 |
| **根拠付き構造化指摘と False Consensus 対策** | *Adversarial Review*（2026 年 8 月）では、素朴なマルチエージェントレビューは根拠のない同意（False Consensus）や追従的な指摘生成に陥るため、**具体的な行番号・再現条件に基づく構造化された反証プロトコル**が有効であることが示されている（[arXiv:2608.18167](https://arxiv.org/abs/2608.18167)）。 | 全指摘に `severity`, `confidence`, `file`, `startLine..endLine`, `evidence`（再現シナリオ・コード根拠）を必須化し、`evidence` 欠落や低確信の `blocker` を機械的に降格・フィルタする。 |
| **クロスモデルレビュー（XMR）の利点と罠** | *When Does a Second Model Help?*（2026 年 10 月）の実証評価では、別モデルによるレビューは同一モデルとは部分的に異なる欠陥を検出する（Jaccard 重複率 約 41.2%）一方、別モデル固有の訓練分布の違いから**「相手の正当なイディオムやツールチェーンを誤って誤りと断じるモデルバイアス偽陽性（Cross-Model 偽陽性の約 9.4%）」**が生じることも判明した（[arXiv:2610.01471](https://arxiv.org/abs/2610.01471)）。 | クロスモデルは**有用だが万能ではない**前提でオプトイン／設定可能とし、モデルバイアス偽陽性を抑えるため `AGENTS.md` 規約・テスト実行結果・実コード根拠の提示を必須化する。 |
| **修正ループと人間承認の境界** | Cursor Bugbot 等の商用実運用でも、PR 単位の自動指摘＋カスタムルール適用＋ワンクリック修正ハンドオフが主流であり（[Cursor Bugbot](https://cursor.com/bugbot)）、自動修正ループは必ず上限回数で打ち切り、破壊的変更や最終マージ判断は Human-in-the-Loop に残すのが標準指針。 | 自動差し戻しは `blocker` のみ・最大 2 回（設定上限 3 回）＋非収束検知で打ち切り、上限到達や Land/PR マージの最終決定は必ず人間に委ねる。 |

---

## 3. Conductor 現行アーキテクチャの精査

設計の前提として、本リポジトリの現行実装を確認した結果をファイルパス・行番号とともに整理する。

### 3.1 タスクライフサイクルとステータスガード

- **タスクステータス型**: `AgentTaskStatus` は `"queued" | "running" | "needs_input" | "needs_review" | "done" | "failed"` の 6 値（`src/shared/types.ts` L262-268）。
- **直交する Land 状態**: `TaskLandStatus` は `"unlanded" | "landing" | "landed" | "pushed" | "pr_created" | "conflict" | "error"` であり、`AgentTask` 上で `status` と直交して管理されている（`src/shared/types.ts` L224-231, L457-465）。
- **完了ガード (`src/shared/task-status.ts`)**:
  - `validateManualTaskStatusTransition`（L151-186）と `getMarkTaskDoneBlockedReason`（L93-124）が、`status === "running"`（またはアクティブワーカー稼働中）や `requiresLandBeforeDone(task)`（未 Land の Worktree 残存）のタスクを直接 `done` にすることを禁止している。
- **サイドバー表示順とグルーピング**:
  - `src/shared/task-order.ts`（L1-41）は `createdAt` 降順固定で、`status` 変化によるカード並び替えを行わない。
  - `src/renderer/lib/task-sidebar.ts`（L52, L420, L529）は非 `done` タスクを `activeTasks` として扱い、`needs_review` を「人間の確認待ち」としてカウントする。

### 3.2 Worker 完了〜Auto-Land〜コンフリクト自動解消の現行フロー

Worker 完了処理は現在 2 箇所（Codex 経路と AGY/Claude CLI 経路）に分岐している。

1. **Codex Worker 完了**: `handleWorkerNotification` の `case "turn/completed"`（`src/main/conductor-controller.ts` L8470-8615）
2. **AGY / Claude Worker 完了**: `launchCliProjectWorker` 内の `onComplete` コールバック（`src/main/conductor-controller.ts` L11790-11940）

両経路とも、以下の共通順序で動作する：

1. `requestedUserAction` が立っていれば `status = "needs_input"` で停止（Auto-Land しない）。
2. `failed` / `interrupted` ならそれぞれ `failed` / `needs_review` で終了（コンフリクト解消ターン中なら `finalizeConflictResolutionFailure`）。
3. 正常完了時、`shouldAutoLand = (this.autoLandOnComplete || wasConflictResolveTurn) && this.isTaskEligibleForAutoLand(task)` を評価（L8536-8538, L11876-11879）。
4. `shouldAutoLand === true` の場合、**`status = "running"` のまま `landStatus = "landing"` にして即座に `runAutoLandForCompletedTask()` を起動**（L8540-8564, L11881-11898）。
5. `runAutoLandForCompletedTask()`（L7939-8178）はリポジトリ単位ロック `withRepoLandLock` を取り、`landTaskWorktree()`（`src/main/git-worktree.ts` L1920）で親ブランチへ統合・**Worktree 削除**を行い、成功後は **`status = "needs_review"`**（人間の最終確認待ち）へ遷移する（L8042）。
6. コンフリクト発生時は、既に有限ループの前例として `MAX_AUTO_CONFLICT_RESOLVE_ATTEMPTS` 回まで `launchConflictResolutionWorker()`（L7718-7770, L8127-8146）を自動実行し、上限到達時に `needs_review` + `landStatus = "conflict"` で人間へエスカレーションしている。

> [!IMPORTANT]
> **最重要のアーキテクチャ発見**: Auto-Land が実行されると Worktree が削除され、変更が親ブランチへ統合される。したがって、**自動コードレビューは「Worker 正常完了」と「`runAutoLandForCompletedTask()`」の間の共通ゲート関数に挿入し、必ず Worktree が存在する状態で実行する**必要がある。また、Codex 経路（L8536）と AGY/Claude 経路（L11876）の完了後処理は共通メソッド（例: `handleWorkerTurnSucceeded()`）に統合すべきである。

### 3.3 プロバイダ実行基盤・Read-Only 制御の現状とギャップ

Conductor には既に、タスク内サブエージェントを 3 プロバイダ統一・MCP なしで起動する仕組み（`SubagentManager`: `src/main/subagents/subagent-manager.ts`, `executeSubagentInternal`: `src/main/conductor-controller.ts` L12646-12810）が実装されている。これは独立レビュワーの実行基盤として極めて高い再利用性を持つ一方、**厳格な Read-Only 実行には以下のギャップ**がある。

| プロバイダ | 現行サブエージェント実行経路 | 現行の権限設定 | レビュワー向け Read-Only 強化方針 |
| --- | --- | --- | --- |
| **Codex** | `this.subagentCodexClient`（MCP なし専用 `CodexAppServerClient`、`conductor-controller.ts` L12741-12770） | `startThread` が `sandbox: "danger-full-access"` をハードコード（`src/main/codex-client.ts` L595-596） | `startThread` に任意引数 `sandbox?: "read-only" \| "workspace-write" \| "danger-full-access"` を追加し、レビュワーでは **`sandbox: "read-only"`** を指定（`codex --help` で公式サポート確認済み）。 |
| **Claude** | `this.cliWorkerRunner.runClaudeTurn(..., sessionId: null, mcpConfigPath: null)`（`conductor-controller.ts` L12691-12735） | `--permission-mode auto` をハードコード（`src/main/cli-agent-runner.ts` L1569-1577） | `runClaudeTurn` に `readOnly?: boolean` と `jsonSchema?: string` を追加。Read-Only 時は **`--permission-mode dontAsk`**＋**`--allowedTools "Read" "Grep" "Glob" "Bash(git diff:*)" "Bash(git status:*)" "Bash(git log:*)" "Bash(git show:*)"`**＋**`--disallowedTools "Edit" "Write" "NotebookEdit"`** を指定（[Claude Code CLI Docs](https://code.claude.com/docs/en/permission-modes), [Headless Mode](https://code.claude.com/docs/en/headless)）。 |
| **AGY** | `this.cliWorkerRunner.runAgyTurn(..., conversationId: null)`（`conductor-controller.ts` L12650-12689） | `--dangerously-skip-permissions` をハードコード（`src/main/cli-agent-runner.ts` L1415-1420） | `agy --help` では `--sandbox` と `--settings` の存在を確認済みだが、**`--settings` による書込ツール単体無効化の正確なスキーマは未確認（実装前検証が必要）**。プロンプト強制＋`--sandbox` 検証に加え、**全プロバイダ共通の実行前後ワークスペース差分検知**（`defaultCaptureWorkspaceSnapshot` / `defaultComputeWorkspaceDiff`: `src/main/subagents/subagent-manager.ts` L122-151）で書込違反を 100% 検知・警告する多層防御とする。 |

### 3.4 設定・永続化・UI の現行接続点

- **モデル設定**: `PersistedState` / `AppSnapshot` に `chatProvider/chatModel/chatEffort` と `workerProvider/workerModel/workerEffort` が分離保存され（`src/shared/types.ts` L802-808, L865-870）、`src/main/controller/settings-ops.ts`（L268-295）経由で MCP (`get_settings` / `update_settings`) からも操作できる。
- **プロジェクト別設定の優先順位**: `src/main/git-worktree.ts`（L328-355）が `Project` UI 設定 → `<projectPath>/.conductor.json` → グローバル既定の 3 階層解決を既に実装している（`src/renderer/components/settings/PerProjectIntegrationSection.tsx` L42）。
- **スナップショット軽量化とアーカイブ**: `src/main/state-store.ts`（L114-160）の `compactCompletedTaskForSnapshot` が `done` タスクの重いログを `task-archives/<taskId>.json` へオフロードし、`getTaskDetail` でオンデマンド復元する仕組みを持つ。
- **使用量計測**: `UsageSource`（`src/shared/usage.ts` L3）は `"chat" | "worker" | "subagent"`。ここに `"reviewer"` を追加すれば既存の使用量パネル・予算監視・タスク別コスト集計へそのまま統合できる。
- **UI コンポーネント**:
  - `TaskCard.tsx`（`src/renderer/components/sidebar/TaskCard.tsx`）: ステータスアイコン、タスクコード、`needs_input` バッジ、Worktree バッジ、サブエージェント進捗ピルを表示。
  - `TaskInspectorModal.tsx`（`src/renderer/components/TaskInspectorModal.tsx` L556-710）: `InspectorUserActionBanner` → `InspectorWorktreeSection` → `ParallelSubagentsPanel` → `InspectorOutputSection` → `InspectorActivitySection` の縦構成。`onOpenCodeFile` により右ペインの `CodeViewerPane` を直接開ける。
  - `SettingsModal.tsx`（`src/renderer/components/SettingsModal.tsx` L1-250）: `IntegrationModeSettingsSection`、`PerProjectIntegrationSection`、`SubagentGuardrailsSettingsSection` 等がモジュラーに分割されている。
- **自動再開（再起動耐性）**: `src/main/task-auto-resume.ts`（L1-160）がシャットダウン時・クラッシュ起動時に `running` タスクと `landStatus === "landing"` を安全に復旧する。

---

## 4. Conductor レビュワー機能の設計案

### 4.1 起動トリガー設計（自動・手動・MCP）

レビュワーは以下の 4 経路から統一エンジン `TaskReviewManager` を呼び出す。

| トリガー種別 | 発火条件 | 既定設定 | 挙動・スキップ条件 |
| --- | --- | --- | --- |
| **1. 自動: Worker 完了時（Auto-Land 前ゲート）** | Worker ターン正常完了（`!requestedUserAction && ok`）かつ `effectiveReviewConfig.autoReviewOnComplete === true` | MVP は `false`（オプトイン）、Phase 2 安定後に推奨設定として案内 | ・差分ファイル 0 件（no-op）なら自動スキップ（`reviewStatus: "skipped"`）<br/>・`skipDocsOnly: true`（既定 `false`）時は `.md`/画像のみ変更をスキップ可能<br/>・コンフリクト解消後ターンも `reviewAfterConflictResolve`（既定 `true`）で再チェック可能<br/>・`needs_input` / `failed` / `interrupted` では起動しない |
| **2. 自動/警告: 手動 Land・PR 作成前チェック** | ユーザーまたは MCP が `landTask()` を呼んだ時点 | `landGatePolicy: "warn"`（選択肢: `"off" \| "warn" \| "block_on_blocker"`） | ・未レビューまたは最新コミットから差分更新済みなら確認プロンプト／警告<br/>・`block_on_blocker` 時、未却下の `blocker` が残っていれば通常 Land を拒否し、UI には「ブロッカーを無視して Land（Override）」を明示操作として提供 |
| **3. 手動: UI ボタン** | `TaskInspectorModal` の「レビュー実行 / 再レビュー」ボタン（`needs_review` / `done` 以外かつ Worker 非稼働時） | 常時利用可能 | ・実行時にプロバイダ／モデル／重点観点（例: セキュリティ重視・仕様確認重視）を一時選択可能<br/>・Land 済み（Worktree 削除済み）タスクでも `landedCommit` と `baseCommit` があれば commit diff ベースで事後レビュー可能 |
| **4. 手動: Orchestrator MCP / チャット指示** | Main Chat で「`@T12` を別モデルでレビューして」等と依頼 | 常時利用可能 | ・新規 MCP ツール `review_task`, `get_task_review`, `apply_review_fixes`, `dismiss_review_finding` を公開（非同期起動し、チャットは即答してブロックしない） |

### 4.2 コンテキスト分離と入力設計（何を渡し、何を渡さないか）

#### コンテキスト分離ルール（厳格）

- **セッション非共有**: 実装 Worker の `workerThreadId` / `conversationId` / `sessionId` を一切使用せず、レビュー 1 ラウンドごとに必ず新規スレッド／新規プロセスで起動する。
- **Worker MCP 未注入**: レビュワーには `/mcp/worker` および `/mcp` を接続しない（他タスク操作・サブエージェント再帰・ブラウザ操作・設定変更を物理遮断）。
- **Read-Only 多層防御**:
  1. **OS / CLI レベル**: Codex は `sandbox: "read-only"`、Claude は `--permission-mode dontAsk` + Read 系ツール許可 + Write 系ツール禁止、AGY は `--sandbox` 検証 + プロンプト強制。
  2. **ホスト側事後監査**: レビュー実行直前と直後に `defaultCaptureWorkspaceSnapshot` / `defaultComputeWorkspaceDiff` を比較し、もし 1 ファイルでも変更が発生していたら `violationPaths` として異常検知・アクティビティ記録・（未追跡/差分変化の）警告を行う。

#### 入力パッケージ設計（何を渡し、何を渡さないか）

SWE-PRBench の Attention Dilution 知見に基づき、**「小さい高シグナル入力＋オンデマンド Read」の 2 段階構成**とする。

```text
┌─────────────────────────────────────────────────────────────────────────┐
│ Reviewer Input Packet (初回プロンプトに注入する固定上限付きコンテキスト) │
├─────────────────────────────────────────────────────────────────────────┤
│ 1. [Task Goal & Acceptance Criteria]                                    │
│    - task.title, task.summary, task.workerPrompt (最大 4,000 文字トリム)│
│ 2. [Repository Guidelines Pointer]                                      │
│    - AGENTS.md / CLAUDE.md / GEMINI.md のパス（存在時）                 │
│    - .conductor.json の review.customInstructions（最大 2,000 文字）    │
│ 3. [Verification Evidence (Deterministic First)]                        │
│    - Worker 最終レポートから抽出した「実行済みテスト/型チェック/ビルド  │
│      コマンドと成否サマリー」（未実行項目も明示）                        │
│ 4. [Change Set & Budgeted Diff]                                         │
│    - 変更ファイル一覧 (`git diff --stat` + untracked 一覧)              │
│    - 差分本文（上限例: 40,000 文字 / 約 10k tokens）                    │
│      ※ 上限超過時は lockfile・生成物を除外し、残りはファイル一覧のみ    │
│        提示して「Read/Grep で必要ファイルを確認せよ」と指示             │
│ 5. [Previous Round Context (Round >= 2 のみ)]                           │
│    - 前回ラウンドの未解消 blocker 一覧（id / file:line / title / 根拠） │
│    - 前回レビュー時点 SHA からの増分 diff（修正確認の焦点化）           │
└─────────────────────────────────────────────────────────────────────────┘
```

**意図的に渡さないもの（除外リスト）**:

| 除外対象 | 除外理由 |
| --- | --- |
| 実装 Worker の会話履歴・思考ログ（`reasoning`）・ツール実行生ログ | 実装時の試行錯誤や誤った前提に引きずられる「確証バイアス」を防ぐため。 |
| 実装 Worker の中間進捗（`progressMessages`）や長文の自己評価・弁明 | レビュワーが「実装者が大丈夫と言っているから大丈夫」と追認（False Consensus）するのを防ぐため。 |
| リポジトリ全体のファイルダンプ・未変更の巨大ファイル群 | Attention Dilution による検出率低下とトークン浪費を防ぐため（必要時のみレビュワー自身が Read/Grep で参照）。 |
| `pnpm-lock.yaml` / `package-lock.json` / minified bundle / バイナリ差分 | ノイズ削減（ファイル変更の事実のみ `--stat` に残す）。 |
| 機密トークン・認証情報 | 既存の `redactSensitiveToolDetail` 相当のマスキングを適用してからプロンプト生成する。 |

### 4.3 レビュープロバイダ／モデル設定

#### 3 階層設定解決（既存 `.conductor.json` パターンを踏襲）

優先順位: **実行時明示指定（手動レビューダイアログ / MCP 引数）** ＞ **プロジェクト設定（UI `Project.reviewConfig` → `<projectPath>/.conductor.json` の `review`）** ＞ **グローバル既定（`PersistedState.reviewConfig`）**。

#### モデル選択戦略（`ReviewModelStrategy`）

```ts
export type ReviewModelStrategy =
  | "fixed"               // 指定した provider / model / effort を常に使用
  | "cross_provider_auto" // 実装 Worker とは別の利用可能プロバイダを自動選択
  | "same_provider_fresh";// 実装 Worker と同一プロバイダ・別コンテキストで実行
```

- **`cross_provider_auto` の解決アルゴリズム**:
  1. 実装タスクの `workerProvider`（例: `codex`）を除外し、設定された優先順位（既定: `["claude", "codex", "agy"]`）から `this.providers[p].available === true` かつクォータ枯渇（`usedPercent >= 95`）していない最初のプロバイダを選択する。
  2. 選択されたプロバイダの強モデル（例: Claude `opus` / `sonnet`、Codex 既定モデル `effort: "high"`、AGY `strongestAgyModel(models)`）を割り当てる。
  3. 他プロバイダが 1 つも利用不可の場合は、エラーで止めず同一プロバイダ・別コンテキスト（`same_provider_fresh`）へフォールバックし、レビュー結果に `fallbackReason: "no_alternate_provider"` を記録して UI に明示する。
- **クロスモデルバイアス偽陽性への対策**:
  - 異種モデル実行時はレビュワーシステムプロンプトに「実装は別モデルが行った可能性がある。言語・フレームワークの正当な慣用句や本リポジトリで採用済みのライブラリ仕様を推測で否定せず、実際のファイル・型定義・テストを確認して事実に基づく不具合のみ指摘すること」を明記する（[arXiv:2610.01471](https://arxiv.org/abs/2610.01471) のモデルバイアス対策）。

### 4.4 ステータス遷移・データモデル設計

#### 設計判断: `AgentTaskStatus` を増やすか、直交 `reviewStatus` にするか

| 比較項目 | 案 A: 直交 `reviewStatus` 導入（**推奨**）<br/>（`AgentTaskStatus` は現行 6 値維持） | 案 B: `AgentTaskStatus` に `reviewing` / `review_failed` を追加 |
| --- | --- | --- |
| **既存ガードとの整合** | 自動レビュー・自動修正中は `status: "running"` のまま維持されるため、`canMarkTaskDone`・`landTask` ブロック・`stopTaskWorker`・`task-auto-resume.ts` の全保護が自動で効く。 | `task-status.ts`, `task-sidebar.ts`, `TaskCard.tsx`, `TaskStatusControls.tsx`, `task-auto-resume.ts`, Remote API, 既存テスト全体の分岐追加が必要。 |
| **`needs_review` との意味整理** | `needs_review` = **常に「人間のレビュー・最終判断待ち」** で一貫。AI レビューの結果は `reviewStatus`（`approved` / `changes_requested` / `escalated` / `error`）で表現。 | `needs_review` と `review_failed` の境界が曖昧になり、サイドバーの件数集計やフィルタが複雑化する。 |
| **既存設計との一貫性** | 既存の `landStatus`（`unlanded \| landing \| landed \| conflict \| error`）と**完全に同一の直交サブステート設計**。 | 他のサブ状態（`landStatus`）と設計方針が不統一になる。 |

**結論**: **案 A（直交 `TaskReviewStatus` モデル）を採用する。** UI 表示上は `status === "running" && reviewStatus === "running"` のとき専用アイコン（例: 虫眼鏡スピナー）と `AIレビュー中 (Round 1/2)` ステップ文言を表示することで、ユーザーには「今レビュー中である」ことが一目で伝わる。

#### 状態遷移図（Worker 完了 → 自動レビュー → 修正ループ → Auto-Land）

```mermaid
stateDiagram-v2
    [*] --> WorkerRunning: start_worker (status=running, reviewStatus=idle)

    WorkerRunning --> NeedsInput: request_user_action (status=needs_input)
    WorkerRunning --> Failed: turn failed (status=failed)
    WorkerRunning --> ReviewGate: Worker 正常完了

    ReviewGate --> AutoLandOrWait: autoReview=OFF または 変更なし (reviewStatus=skipped)
    ReviewGate --> Reviewing: autoReview=ON & 差分あり (status=running, reviewStatus=running)

    Reviewing --> ReviewApproved: verdict=approve / blocker=0 (reviewStatus=approved)
    Reviewing --> FixDecision: verdict=request_changes / blocker>0
    Reviewing --> ReviewError: タイムアウト / CLI・パース障害 (reviewStatus=error)

    FixDecision --> WorkerFixing: autoFix=ON & round < maxFixIterations & 収束見込み (status=running, reviewStatus=fixing)
    FixDecision --> Escalated: 上限到達 / 非収束 / autoFix=OFF (status=needs_review, reviewStatus=escalated)

    WorkerFixing --> Reviewing: 修正ターン完了 → 次ラウンド再レビュー (round+1)
    WorkerFixing --> NeedsInput: 修正中に request_user_action
    WorkerFixing --> Failed: 修正ターン失敗

    ReviewApproved --> AutoLandOrWait: Auto-Land 判定へ合流

    ReviewError --> Escalated: onReviewError=block_autoland (既定: Auto-Land 保留)
    ReviewError --> AutoLandOrWait: onReviewError=warn_and_continue

    AutoLandOrWait --> Landing: autoLandOnComplete=ON & ローカルモード (landStatus=landing)
    AutoLandOrWait --> HumanReview: autoLandOnComplete=OFF または per-task-pr (status=needs_review)

    Landing --> HumanReview: Land 成功 (landStatus=landed, status=needs_review)
    Landing --> ConflictFix: コンフリクト発生 (既存 MAX_AUTO_CONFLICT_RESOLVE_ATTEMPTS)
    ConflictFix --> ReviewGate: 解消成功 (reviewAfterConflictResolve=ON なら再レビュー)

    Escalated --> WorkerFixing: 人間が「修正指示」ボタン押下
    Escalated --> Landing: 人間が「ブロッカー却下 / Override Land」
    HumanReview --> Done: 人間が最終承認して Done
```

#### TypeScript データモデル（`src/shared/types.ts` 追加案）

```ts
export type TaskReviewStatus =
  | "idle"              // 未実行
  | "running"           // AI レビュワー実行中
  | "fixing"            // ブロッカー指摘に基づき実装 Worker が修正中
  | "approved"          // AI レビュー承認（未却下 blocker = 0）
  | "changes_requested" // ブロッカーあり（自動修正 OFF 時の待機状態）
  | "escalated"         // 反復上限到達または非収束により人間エスカレーション
  | "error"             // レビュワー実行障害（タイムアウト／出力不正等）
  | "skipped";          // 差分なし・対象外によりスキップ

export type ReviewFindingSeverity = "blocker" | "warning" | "nit";
export type ReviewFindingConfidence = "high" | "medium" | "low";
export type ReviewFindingCategory =
  | "bug"
  | "security"
  | "spec_gap"
  | "edge_case"
  | "concurrency"
  | "performance"
  | "test_gap"
  | "maintainability";

export interface ReviewFinding {
  id: string; // 安定ID（例: "F-r1-01"）
  severity: ReviewFindingSeverity;
  /** 偽陽性ガードにより blocker から降格された場合 true */
  downgradedFromBlocker?: boolean;
  category: ReviewFindingCategory;
  confidence: ReviewFindingConfidence;
  file: string; // リポジトリ相対パス
  startLine: number | null;
  endLine: number | null;
  title: string;
  description: string;
  /** 必須: 該当コード引用・具体的破綻シナリオ */
  evidence: string;
  suggestedFix?: string | null;
  /** AGENTS.md / 規約ファイル等の参照根拠 */
  ruleRef?: string | null;
  /** 人間による却下（偽陽性・仕様上許容） */
  dismissed?: boolean;
  dismissReason?: string | null;
  dismissedAt?: string | null;
  /** 次ラウンドで解消確認されたか */
  resolvedInRound?: number | null;
}

export interface TaskReviewRound {
  round: number; // 1-indexed
  trigger: "auto_post_worker" | "auto_post_fix" | "auto_post_conflict" | "manual_ui" | "manual_mcp";
  status: "running" | "completed" | "failed" | "cancelled" | "timed_out";
  verdict: "approve" | "request_changes" | null;
  provider: AgentProvider;
  model: string | null;
  effort: string | null;
  crossModel: boolean; // 実装 Worker と別プロバイダ/別モデルか
  fallbackReason?: string | null;
  baseCommit: string | null;
  reviewedCommit: string | null; // レビュー時点の worktree HEAD / diff ハッシュ
  summary: string;
  checkedCriteria: string[];
  findings: ReviewFinding[];
  counts: {
    blocker: number;
    warning: number;
    nit: number;
    dismissedBlocker: number;
  };
  violationPaths?: string[]; // Read-Only 違反検知時のみ
  usage?: TaskSubagentUsageSummary;
  errorMessage?: string | null;
  startedAt: string;
  finishedAt?: string | null;
}

/** AppSnapshot / state.json に載せる軽量サマリー（完了アーカイブ時は findings 詳細を task-archives へオフロード） */
export interface TaskReviewSummary {
  status: TaskReviewStatus;
  latestRound: number;
  fixIterationsUsed: number;
  maxFixIterations: number;
  activeBlockerCount: number; // 未却下の blocker 件数
  warningCount: number;
  nitCount: number;
  lastVerdict: "approve" | "request_changes" | null;
  lastReviewerProvider?: AgentProvider | null;
  lastReviewerModel?: string | null;
  lastReviewedCommit?: string | null;
  escalationReason?: "max_iterations" | "stalled" | "error" | "auto_fix_disabled" | null;
  updatedAt: string;
}

export interface CodeReviewConfig {
  enabled: boolean;                           // 既定: false (MVP), 有効化で自動/手動運用
  autoReviewOnComplete: boolean;              // 既定: false (enabled 時に自動起動するか)
  reviewAfterConflictResolve: boolean;        // 既定: true
  skipDocsOnly: boolean;                      // 既定: false
  modelStrategy: ReviewModelStrategy;         // 既定: "cross_provider_auto"
  crossProviderPriority: AgentProvider[];     // 既定: ["claude", "codex", "agy"]
  reviewerProvider: AgentProvider | null;     // strategy === "fixed" 時に使用
  reviewerModel: string | null;               // strategy === "fixed" 時に使用
  reviewerEffort: string | null;              // 既定: "high"
  autoFixBlockers: boolean;                   // 既定: true (自動レビュー時)
  maxFixIterations: number;                   // 既定: 2 (範囲 0..3)
  landGatePolicy: "off" | "warn" | "block_on_blocker"; // 既定: "warn"
  onReviewError: "block_autoland" | "warn_and_continue"; // 既定: "block_autoland"
  inactivityTimeoutMs: number;                // 既定: 180_000 (3 分)
  customInstructions?: string | null;         // プロジェクト固有の追加レビュー指針
}
```

既存型への最小追加：

- `AgentTask` (`src/shared/types.ts`): `reviewSummary?: TaskReviewSummary | null;` と `reviewRounds?: TaskReviewRound[];`（進行中・直近タスクのみ保持、`done` 時は `state-store.ts` の `compactCompletedTaskForSnapshot` で `task-archives/<taskId>.json` へオフロードし、`reviewSummary` のみスナップショットに残す）。
- `Project` (`src/shared/types.ts`): `reviewConfig?: Partial<CodeReviewConfig> | null;`
- `UsageSource` (`src/shared/usage.ts` L3): `"chat" | "worker" | "subagent" | "reviewer"`

### 4.5 指摘の構造化スキーマ・偽陽性抑制・修正ループ制御

#### 構造化出力 JSON Schema（レビュワー返却契約）

```json
{
  "type": "object",
  "required": ["verdict", "summary", "checked_criteria", "findings"],
  "properties": {
    "verdict": { "type": "string", "enum": ["approve", "request_changes"] },
    "summary": { "type": "string", "maxLength": 1200 },
    "checked_criteria": { "type": "array", "items": { "type": "string" } },
    "findings": {
      "type": "array",
      "items": {
        "type": "object",
        "required": ["severity", "category", "confidence", "file", "title", "description", "evidence"],
        "properties": {
          "severity": { "type": "string", "enum": ["blocker", "warning", "nit"] },
          "category": { "type": "string", "enum": ["bug", "security", "spec_gap", "edge_case", "concurrency", "performance", "test_gap", "maintainability"] },
          "confidence": { "type": "string", "enum": ["high", "medium", "low"] },
          "file": { "type": "string" },
          "start_line": { "type": ["integer", "null"] },
          "end_line": { "type": ["integer", "null"] },
          "title": { "type": "string", "maxLength": 140 },
          "description": { "type": "string" },
          "evidence": { "type": "string", "minLength": 20 },
          "suggested_fix": { "type": ["string", "null"] },
          "rule_ref": { "type": ["string", "null"] }
        }
      }
    }
  }
}
```

#### 偽陽性抑制パイプライン（ホスト側決定論的フィルタ）

レビュワーの JSON 出力をそのまま鵜呑みにせず、`TaskReviewManager` 内で以下の検証・正規化を行う。

1. **実在パス検証**: `finding.file` が Worktree 内に実在する（または diff に含まれる）ファイルか確認。存在しないファイルへのハルシネーション指摘は除外し、警告ログへ記録。
2. **Blocker 昇格ゲート**:
   - `severity === "blocker"` を維持できるのは **`confidence === "high"`** かつ **`evidence.trim().length >= 20`** かつ **`category !== "maintainability"`**（純粋な命名・スタイル好みはブロッカー不可）の場合のみ。
   - 条件を満たさない `blocker` は自動的に `warning` へ降格（`downgradedFromBlocker: true`）し、自動差し戻しトリガーから除外する。
3. **判定再計算**: モデルが `verdict: "request_changes"` を返しても、正規化後の有効 `blocker` が 0 件なら `verdict = "approve"` に整合させる（逆も同様に `blocker > 0` なら `request_changes`）。
4. **パース耐性**: Claude は `--json-schema` を優先使用。Codex / AGY は最終出力から JSON フェンスを抽出し、スキーマ違反時のみ軽量な JSON 整形リトライを最大 1 回実施。それでも失敗したら `reviewStatus: "error"` として安全側に倒す。

#### 修正ループの停止条件と人間エスカレーション

1. **ブロッカー限定差し戻し**: `warning` と `nit` は修正ループのトリガーにしない（UI に参考情報として表示し、人間が望めば手動で修正指示可能）。
2. **反復上限**: `fixIterationsUsed >= maxFixIterations`（既定 `2`、最大 `3`）で強制終了。
3. **非収束（ストール）早期検知**:
   - 前回ラウンドと今回ラウンドで、未解消 `blocker` の指紋（`file + category + 正規化済み title/行近傍`）が 1 件も減っていない、または `activeBlockerCount` が横ばい／増加した場合は、残回数を消費せず即座に `escalationReason: "stalled"` で打ち切る。
4. **人間エスカレーション時の挙動**:
   - Auto-Land を保留し、Worktree をそのまま保全する。
   - `status = "needs_review"`, `reviewStatus = "escalated"` に遷移。
   - Main Chat に `appendTaskEventMessage` で「未解消ブロッカー件数・各指摘の `file:line` とタイトル・次アクション案内」を通知する。
5. **人間の最終承認境界**:
   - AI レビューが `approved` であっても、`runAutoLandForCompletedTask` 完了後のタスクは現行通り `done` ではなく `needs_review` に留まる（`conductor-controller.ts` L8042）。最終的な `done` 確定、PR マージ、および `escalated` タスクの Override Land は常に人間の責務とする。

### 4.6 UI / UX 設計

Conductor 既存の「サイドバーは静かに 1 カード維持・詳細モーダルで深く確認・右ペインでコード確認」という体験を壊さずに統合する。

#### A. サイドバー（`TaskCard.tsx`）

- サブエージェント進捗ピル（`TaskCard.tsx` L86-125）と同じ軽量フォーマットで、レビュー状態を持つタスクにだけ 1 行のコンパクトバッジを表示する。
  - `running`: `🔍 AIレビュー中 (R1)`（パルス表示）
  - `fixing`: `🔧 指摘修正中 (1/2)`
  - `approved`: `✓ AIレビュー承認`（控えめなエメラルド）
  - `changes_requested` / `escalated`: `⚠ Blocker 2件 · Land保留`（アンバー／ローズ）
  - `error`: `✕ AIレビューエラー`

#### B. タスク詳細モーダル（`TaskInspectorModal.tsx` — 新設 `InspectorReviewSection`）

`InspectorWorktreeSection` の直下、`ParallelSubagentsPanel` の上（または同列）に配置する。

```text
┌─────────────────────────────────────────────────────────────────────────┐
│ 🔍 AI Code Review   [✓ Approved / ⚠ 2 Blockers]   Claude · opus (Cross) │
│    Round 2/2 ▾   · 42s · $0.18         [再レビュー ↻]  [修正を指示 ▸]   │
├─────────────────────────────────────────────────────────────────────────┤
│ フィルタ: [すべて (4)] [Blocker (2)] [Warning (1)] [Nit (1)]            │
│                                                                         │
│ ┌─ [BLOCKER · High · bug] ────────────────────────────────────────────┐ │
│ │ 状態遷移競合: Land 実行中に再レビューが重複起動される可能性         │ │
│ │ 📄 src/main/conductor-controller.ts:8542  [Diff/コードを開く ↗]     │ │
│ │ 根拠: landStatus === "landing" のチェック前に...                    │ │
│ │ 修正案: withTaskReviewLock で排他制御し...                          │ │
│ │                        [この指摘だけ修正指示]   [却下 (偽陽性等)]   │ │
│ └─────────────────────────────────────────────────────────────────────┘ │
└─────────────────────────────────────────────────────────────────────────┘
```

- **Diff / Code 連携**: 指摘カードの `file:line` をクリックすると、Worktree 内の実ファイルパスへ解決し、既存の `onOpenCodeFile`（`TaskInspectorModal.tsx` L450-459）を拡張した `onOpenCodeFile(filePath, { line: startLine, endLine })` で右ペインの `CodeViewerPane` を該当行スクロール＆ハイライト付きで開く（Phase 3 でインライン Diff ビューを追加）。
- **ワンクリック修正指示**:
  - 「ブロッカーをすべて修正させる」「この指摘だけ修正させる」ボタンは、対象指摘の構造化一覧から修正プロンプトを組み立てて既存の `sendToTaskWorker(taskId, prompt)` を即座に実行する。
- **却下（Dismiss）と Land ブロック解除**:
  - 偽陽性や意図的な設計判断に対してユーザーが「却下」を押すと `dismissed: true`（任意メモ可）となり、`activeBlockerCount` を即再計算する。未却下 `blocker` が 0 になれば、Land ボタンのブロックが自動解除される。
- **補足説明の最小化**: ラベルやバッジを見れば分かる説明文は常時表示せず、クロスモデルのフォールバック理由や降格理由は情報アイコン／ツールチップ（キーボード・タッチ対応）に集約する。

#### C. 設定画面（`SettingsModal.tsx`）

1. **General タブ (`CodeReviewSettingsSection`)**: `IntegrationModeSettingsSection` 直下に配置。
   - 自動レビュー ON/OFF（Worker 完了時・Auto-Land 前）
   - レビュワーモデル戦略（自動クロスプロバイダ / 固定プロバイダ・モデル / 同一プロバイダ別コンテキスト）
   - ブロッカー自動修正ループ ON/OFF・最大反復回数（0〜3）
   - Land 前ゲート方針（Off / 警告のみ / ブロッカー残存時ブロック）
   - レビューエラー時の挙動（Auto-Land 保留 / 警告して続行）
2. **プロジェクト別設定 (`PerProjectIntegrationSection` 拡張 + `.conductor.json`)**:
   - プロジェクト単位で自動レビューの ON/OFF・モデル上書き・カスタムレビュー指示（`review.customInstructions`）を上書き可能にする。

---

## 5. 新規 MCP / IPC インターフェース設計

### 5.1 Orchestrator MCP ツール（`src/main/local-mcp-server.ts`）

| ツール名 | 入力（主要フィールド） | 挙動 |
| --- | --- | --- |
| `review_task` | `{ task_id, provider?, model?, effort?, focus?, auto_fix? }` | 対象タスクに対して独立レビュワーを非同期起動し、即座に `{ ok, taskId, round, status: "running" }` を返す（Main Chat をブロックしない）。 |
| `get_task_review` | `{ task_id, round? }` | 最新（または指定ラウンド）のレビュー要約・指摘一覧・判定を構造化返却。既存の `get_task_detail` にも `reviewSummary` を含める。 |
| `apply_review_fixes` | `{ task_id, finding_ids?, extra_instruction? }` | 指定した指摘（省略時は未却下の全 `blocker`）を構造化プロンプト化し、`sendToTaskWorker` で実装 Worker に修正を実行させる。 |
| `dismiss_review_finding` | `{ task_id, finding_id, reason? }` | 指定指摘を却下扱いにして `activeBlockerCount` を再計算する。 |

また、既存の `get_settings` / `update_settings`（`src/main/controller/settings-ops.ts` L44-56）に `section: "code_review"` を追加し、チャットからもレビュー設定を照会・変更できるようにする。

### 5.2 Electron IPC / Preload（`src/shared/types.ts`, `src/preload/index.ts`, `src/main/ipc/task-and-inbox-ipc.ts`）

- `runTaskReview(taskId, options?): Promise<{ ok: boolean; round?: number; error?: string }>`
- `cancelTaskReview(taskId): Promise<{ ok: boolean; error?: string }>`
- `getTaskReviewDetail(taskId, round?): Promise<TaskReviewRound | null>`
- `applyReviewFixes(taskId, options?: { findingIds?: string[]; extraInstruction?: string }): Promise<{ ok: boolean; error?: string }>`
- `dismissReviewFinding(taskId, findingId, reason?): Promise<{ ok: boolean; error?: string }>`
- `setCodeReviewConfig(patch: Partial<CodeReviewConfig>): Promise<CodeReviewConfig>`
- `setProjectReviewConfig(projectId: string, config: Partial<CodeReviewConfig> | null): Promise<void>`

---

## 6. 段階的実装ロードマップ

### Phase 1: MVP（手動レビュー＋Read-Only 隔離基盤＋UI 表示）

**ゴール**: 任意の完了／確認待ちタスクに対し、別コンテキスト・別モデルでコードレビューを実行し、構造化指摘の確認とワンクリック修正指示ができる状態を作る。

1. **共有型・設定基盤**: `src/shared/types.ts`, `src/shared/usage.ts` (`"reviewer"` 追加), `src/shared/i18n.ts`, `src/main/state-store.ts`（アーカイブ対応）, `src/renderer/lib/snapshot-reconcile.ts`。
2. **Read-Only 実行強化**:
   - `src/main/codex-client.ts`: `startThread` に `sandbox` 引数追加（`"read-only"` 対応）。
   - `src/main/cli-agent-runner.ts`: `runClaudeTurn` に `readOnly` / `jsonSchema` オプション追加。AGY の Read-Only オプション（`--sandbox` / `--settings`）のローカル実機検証。
3. **レビュー実行エンジン新設**: `src/main/review/` 配下に `review-manager.ts`, `review-prompt-builder.ts`, `review-schema.ts`, `review-diff-collector.ts` を新設。
4. **Controller / IPC / MCP 接続**: 手動トリガー（`runTaskReview`, `cancelTaskReview`, `applyReviewFixes`, `dismissReviewFinding`）と `review_task` 系 MCP ツールを配線。
5. **UI 実装**: `InspectorReviewSection.tsx`（指摘一覧・フィルタ・`file:line` ジャンプ・ワンクリック修正・却下）、`TaskCard.tsx` レビューバッジ、`CodeReviewSettingsSection.tsx`。

### Phase 2: 自動ゲート＆有限修正ループ＆プロジェクト設定

**ゴール**: Worker 完了 → 自動レビュー → ブロッカー自動差し戻し → 承認後に Auto-Land、の閉ループを安全に稼働させる。

1. **Worker 完了経路の統一**: `conductor-controller.ts` の Codex 完了（L8536）と AGY/Claude 完了（L11876）を共通メソッド `finalizeSucceededWorkerTurn()` へ統合し、その先頭に自動レビューゲートを挿入。
2. **修正ループ制御**: `maxFixIterations`、非収束検知、Worktree 排他制御（レビュー中・修正中にユーザーからステア指示が来たらレビューを安全キャンセル）、`task-auto-resume.ts` でのシャットダウン／再起動復旧対応。
3. **Land ゲートと `.conductor.json`**: `landTask()` での `landGatePolicy` 検証＋Override オプション、`.conductor.json` の `review` セクション読み込み、`PerProjectIntegrationSection` の拡張。

### Phase 3: Diff 連携深化・品質最適化・Remote 対応

**ゴール**: レビュー体験の磨き込みと高精度化。

1. **Diff ビューア統合**: 右ペインの `CodeViewerPane` に行ハイライトおよび Worktree 差分表示モードを追加し、指摘カードから該当 hunk へ直接遷移。
2. **決定論的プリチェック任意実行**: `.conductor.json` で指定された軽量チェックコマンド（例: `pnpm typecheck`）をレビュー前段で自動実行し、その結果をレビュー入力へ構造化注入。
3. **偽陽性フィードバック蓄積**: 人間が「却下」したパターンを任意でプロジェクトのレビュー指示ファイルへ追記できる補助フロー。
4. **Remote / Mobile UI & Usage 内訳**: `src/main/remote-server.ts` の SSE 軽量投影と `UsagePanel.tsx` での `"reviewer"` コスト分離表示。
5. **オプションの Critic 検証**: 変更行数が大きいタスク（例: 500 行超）でのみ、初回指摘の `blocker` を第 2 パスで反証検証（Adversarial Validator）して偽陽性をさらに圧縮する高度モード。

---

## 7. リスク・トレードオフと対策

| リスク／トレードオフ | 具体的な影響 | 設計上の緩和策 |
| --- | --- | --- |
| **トークンコスト増大** | 全タスクで自動レビュー＋最大 2 回修正ループを回すと、1 タスクあたりのコストが 1.5〜3 倍に膨らむ可能性。 | ・デフォルトは手動またはオプトイン自動レビュー<br/>・差分なし／ドキュメントのみ変更のスキップ<br/>・`UsageSource: "reviewer"` でコスト可視化し、既存の `usageBudgets` / クォータ監視と連動<br/>・2 段階入力（40k 文字上限＋オンデマンド Read）で入力トークン膨張を抑制 |
| **完了までの待ち時間（Latency）増加** | Auto-Land 前に 30 秒〜数分のレビュー時間が挟まり、体感完了が遅くなる。 | ・Worker 完了時点の進捗とレビュー実行中ステップをサイドバーにリアルタイム表示<br/>・小規模変更向けに軽量モデル／`effort: "medium"` 選択を許可<br/>・ユーザーはいつでも「レビューをキャンセルして手動確認へ」を選択可能 |
| **偽陽性とアラート疲労（＋モデルバイアス偽陽性）** | 誤検知が `blocker` になると無意味な修正ループや Land ブロックが発生し、開発者が機能ごと OFF にする。 | ・`blocker` の厳格ゲート（`high` 確信＋`evidence` 必須＋スタイル系禁止）<br/>・`AGENTS.md` / テスト結果の根拠付け<br/>・ワンクリック「却下（Dismiss）」で即座に Land ブロック解除可能<br/>・非収束時の早期打ち切り |
| **AGY CLI のハード Read-Only 制約の未確認点** | Codex（`sandbox: "read-only"`）や Claude（`--disallowedTools` + `dontAsk`）に比べ、AGY CLI 単体での書込ツール完全遮断オプションは現時点で未検証。 | ・Phase 1 着手前に `agy --settings` / `--sandbox` の挙動を実機検証する<br/>・全プロバイダ共通で実行前後のワークスペース差分検証を行い、万一ファイル変更が起きた場合は即座に違反警告＋該当変更を保護／ロールバック検討 |
| **並行操作との競合（ステア／停止／削除／終了）** | レビュー稼働中にユーザーが `send_to_worker` や `stopTaskWorker`、`deleteTask`、アプリ終了を実行すると、古いレビュー結果がタスク状態を上書きする恐れ。 | ・既存の `cliWorkerGeneration`（`conductor-controller.ts` L11282）と同等の `reviewGeneration` 世代管理を導入し、キャンセル・ステア・削除・終了時に全レビュワーを即時停止して古いコールバックを破棄する |
| **`state.json` / IPC スナップショット肥大化** | 全タスクの全ラウンド指摘・出力を `AppSnapshot` に載せると起動・描画が遅くなる。 | ・`AppSnapshot` には `reviewSummary` と進行中タスクの要約のみ保持し、完了タスクの詳細ラウンドデータは既存の `task-archives/<taskId>.json` へオフロードする |

---

## 8. 変更予定ファイル一覧（実装フェーズ向けマップ）

| ファイルパス | 種別 | 役割 |
| --- | --- | --- |
| `src/main/review/review-manager.ts` | 新規 | レビュー実行・世代管理・修正ループ制御・非収束検知・Read-Only 違反監査 |
| `src/main/review/review-prompt-builder.ts` | 新規 | 2 段階入力パケット生成・規約参照・クロスモデル指示・修正差し戻しプロンプト生成 |
| `src/main/review/review-diff-collector.ts` | 新規 | `baseCommit`〜Worktree 差分／増分差分収集・lockfile 除外・サイズ上限トリム |
| `src/main/review/review-schema.ts` | 新規 | JSON Schema 定義・パース・実在パス検証・`blocker` 偽陽性降格フィルタ |
| `src/shared/types.ts`, `src/shared/usage.ts` | 変更 | `TaskReviewStatus`, `ReviewFinding`, `TaskReviewRound`, `TaskReviewSummary`, `CodeReviewConfig`, `UsageSource` 追加 |
| `src/main/codex-client.ts` | 変更 | `startThread` の `sandbox` 引数対応（`"read-only"`） |
| `src/main/cli-agent-runner.ts` | 変更 | `runClaudeTurn` の `readOnly` / `jsonSchema` 対応、AGY Read-Only オプション対応 |
| `src/main/conductor-controller.ts` | 変更 | `TaskReviewManager` 統合、Worker 完了共通ゲート化、Auto-Land 前フック、`landTask` ゲート、世代キャンセル |
| `src/main/git-worktree.ts` | 変更 | `.conductor.json` の `review` セクション読み込み対応 |
| `src/main/local-mcp-server.ts`, `src/main/controller/settings-ops.ts` | 変更 | `review_task` / `get_task_review` / `apply_review_fixes` / `dismiss_review_finding` と `code_review` 設定セクション追加 |
| `src/main/state-store.ts`, `src/main/task-auto-resume.ts` | 変更 | レビュー詳細のアーカイブ退避、再起動時の進行中レビュー復旧 |
| `src/main/ipc/task-and-inbox-ipc.ts`, `src/preload/index.ts` | 変更 | レビュー操作 IPC チャンネル追加 |
| `src/renderer/components/inspector/InspectorReviewSection.tsx` | 新規 | レビュー結果・指摘フィルタ・Diff/コードジャンプ・ワンクリック修正・却下 UI |
| `src/renderer/components/settings/CodeReviewSettingsSection.tsx` | 新規 | グローバルレビュー設定 UI |
| `src/renderer/components/TaskInspectorModal.tsx`, `src/renderer/components/sidebar/TaskCard.tsx`, `src/renderer/components/SettingsModal.tsx` | 変更 | レビューセクション・レビューバッジ・設定セクション組み込み |

---

## 9. 参考文献・根拠一覧

### 外部一次資料・研究論文

1. Anthropic, *Building Effective Agents* (Evaluator-Optimizer パターン): https://www.anthropic.com/research/building-effective-agents
2. Anthropic, *Best Practices for Claude Code*: https://code.claude.com/docs/en/best-practices
3. Anthropic, *Subagents in Claude Code* (独立コンテキスト・Read-Only レビュー): https://claude.com/resources/articles/subagents-in-claude-code
4. Anthropic, *Claude Code Permission Modes* (`dontAsk`, `--allowedTools`, `--disallowedTools`): https://code.claude.com/docs/en/permission-modes
5. Anthropic, *Run Claude Code Programmatically / Headless Mode* (`--json-schema`): https://code.claude.com/docs/en/headless
6. OpenAI, *Harness Engineering: Leveraging Codex in an Agent-First World*: https://openai.com/index/harness-engineering/
7. OpenAI, *Custom Code Review Rules for Codex* (`AGENTS.md` 連携): https://developers.openai.com/blog/custom-code-review-rules-for-codex
8. GitHub Docs, *Customize Copilot Code Review*: https://docs.github.com/en/copilot/tutorials/customize-code-review
9. Cursor, *Bugbot*: https://cursor.com/bugbot
10. *Reducing False Positives in Static Bug Detection with LLMs: An Empirical Study in Industry* (arXiv:2601.18844): https://arxiv.org/abs/2601.18844
11. *SWE-PRBench: Benchmarking AI Code Review Quality Against Pull Request Feedback* (arXiv:2603.26130): https://arxiv.org/abs/2603.26130
12. *Adversarial Review: Structured Disagreement for Grounded Agentic Code Review* (arXiv:2608.18167): https://arxiv.org/abs/2608.18167
13. *When Does a Second Model Help? Cross-Model Review in LLM Verification* (arXiv:2610.01471): https://arxiv.org/abs/2610.01471

### Conductor リポジトリ内の参照箇所

- タスク型・設定型: `src/shared/types.ts` (L224-270, L320-480, L800-885)
- タスク完了ガード: `src/shared/task-status.ts` (L48-186)
- タスク並び順: `src/shared/task-order.ts` (L1-41)
- 使用量ソース定義: `src/shared/usage.ts` (L1-15)
- タスク完了・Auto-Land・コンフリクト自動解消・サブエージェント実行: `src/main/conductor-controller.ts` (L825-880, L7243-7385, L7718-7770, L7939-8178, L8470-8615, L11234-11380, L11790-11940, L12646-12810)
- サブエージェント実行管理・ワークスペース差分検知: `src/main/subagents/subagent-manager.ts` (L122-215, L450-650)
- Codex クライアントのサンドボックス設定: `src/main/codex-client.ts` (L589-625)
- AGY / Claude CLI 起動オプション: `src/main/cli-agent-runner.ts` (L1410-1435, L1560-1595)
- Git Worktree・`.conductor.json` 設定読込: `src/main/git-worktree.ts` (L328-355, L1920)
- 差分サマリー取得: `src/main/task-inspection.ts` (L59-215)
- MCP サーバー定義: `src/main/local-mcp-server.ts` (L75-260, L559-825)
- 設定 MCP 操作: `src/main/controller/settings-ops.ts` (L44-60, L240-300)
- 状態アーカイブ・軽量化: `src/main/state-store.ts` (L114-160)
- 再起動自動再開: `src/main/task-auto-resume.ts` (L1-160)
- サイドバー・タスク詳細・設定 UI: `src/renderer/components/sidebar/TaskCard.tsx` (L1-320), `src/renderer/components/TaskInspectorModal.tsx` (L361-760), `src/renderer/components/inspector/InspectorWorktreeSection.tsx` (L1-250), `src/renderer/components/inspector/TaskStatusControls.tsx` (L1-222), `src/renderer/components/SettingsModal.tsx` (L1-250), `src/renderer/components/settings/IntegrationModeSettingsSection.tsx` (L1-124), `src/renderer/components/settings/PerProjectIntegrationSection.tsx` (L1-125), `src/renderer/components/chat/ChatHeaderMenus.tsx` (L200-377)
- 既存設計書（構成参考）: `docs/architecture/autonomous-task-subagents-design.md`
