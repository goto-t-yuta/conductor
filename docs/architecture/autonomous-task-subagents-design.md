# Conductor タスク内自律サブエージェント（並行ワーカー）アーキテクチャ設計書

- **対象プロジェクト**: Conductor（Electron デスクトップ・マルチエージェントオーケストレーター）
- **ステータス**: 設計策定（Draft / Implementation Blueprint）
- **目的**: ユーザー視点の「1 成果物 = 1 タスクカード」を保ったまま、タスクオーナーである親 Worker が現場のコードベース理解に基づき自律的にサブエージェントを並列起動・制御・統合・検証し、1 つのコミット／PR として完了させる仕組みを定義する。

---

## 1. エグゼクティブサマリー

### 1.1 背景と解決したい課題

Conductor の現行アーキテクチャでは、親チャット（Orchestrator）が **Speed first** で `start_worker` を呼び出し、プロジェクトごとに隔離された Git worktree 上で単一のバックグラウンド Worker を起動する構成になっている（`src/main/conductor-controller.ts`）。この構造には以下のジレンマがある。

1. **親チャットでの細分化は不向き**: 親チャットは即応性を優先するため、コードベースを深く読み込んでオブジェクト単位・ファイル単位の実行計画を立てる責務には向いていない。
2. **タスクカードの乱立は UX を壊す**: 「木を作る」「車を作る」「建物を配置する」のように細かい作業ごとにサイドバーのタスクカードが増殖すると、進捗把握・レビュー・Land 操作の認知負荷が急増する。ユーザーにとってタスクは「3D マップのオブジェクト作り込み」「大規模リファクタ」のような**成果物単位**であるべきである。
3. **単一 Worker の直列実行がボトルネック**: 大きな成果物タスクを 1 体の Worker が直列に処理すると、本来独立して並列化できる作業（複数モデル／複数画面／フロントとバック／実装とテストなど）の所要時間が線形に膨らむ。

### 1.2 推奨アーキテクチャの結論（5 本柱）

| 設計領域 | 採用方針 | 核心となる理由 |
| --- | --- | --- |
| **1. 実行基盤** | **Conductor 自前の Worker-Scoped MCP + `SubagentManager`** を主軸採用（`agy` / `claude` / `codex` 全プロバイダ統一） | プロバイダ非依存、リアルタイム可視性、再帰禁止・コスト上限・連鎖停止の決定論的強制、および既存 `git-worktree.ts` ライフサイクルとの完全整合 |
| **2. 作業領域（Worktree）** | **2 モード戦略**: Phase 1 は **共有 Worktree + パス所有権（`PathLeaseRegistry`）** をデフォルト実装し、Phase 2 で **一時子 Worktree + `merge_subagent`** を追加 | 新規ファイル群や疎結合領域では起動・`node_modules` 共有・マージのコストがゼロ。競合リスクが高い横断リファクタのみ隔離 Worktree を選択可能にする |
| **3. UI / 可視性** | サイドバーは **1 タスクカード維持**（並行進捗ピルのみ追加）。詳細は `TaskInspectorModal` 内の **並行サブエージェントレーン** と軽量スナップショット＋オンデマンド IPC の 2 層配信で実現 | サイドバーの静けさを保ちつつ、リアルタイム並列進捗を可視化。`AppSnapshot`・`state.json`・SSE の肥大化を防止 |
| **4. 安全装置・制御** | Main Process で **同時並行数（タスク 3 / 全体 6）・深度 1 厳格強制（子に MCP 未注入）・個別/無通信タイムアウト・タスク別コスト/トークン上限** をハード制御 | プロンプト依存のソフト制約だけでは暴走・再帰・レートリミット枯渇・プロセスリークを防げないため |
| **5. 統合・検証フロー** | **Contract-First → Fan-Out → Reconciliation → 全体品質ゲート** を親 Worker が統括し、最後は既存の単一 Worktree / `landTask` に合流 | ユーザー視点では常に「1 タスク = 1 ブランチ = 1 統合コミット／PR」の体験を維持 |

---

## 2. 全体アーキテクチャ

### 2.1 コンポーネント構成図

```mermaid
flowchart TB
    User["ユーザー（デスクトップ / Remote Web・Mobile）"]
    Chat["親チャット Orchestrator\n(Speed-first / start_worker)"]

    subgraph Main["Conductor Electron Main Process"]
        CC["ConductorController"]
        MCP_O["LocalMCPServer\n/mcp (Orchestrator用)"]
        MCP_W["LocalMCPServer\n/mcp/worker (親Worker depth=0専用)"]
        SM["SubagentManager\n・Concurrency Semaphore\n・PathLeaseRegistry\n・Budget & Timeout Guard"]
        WT["git-worktree.ts\n・親Worktree管理\n・(Phase2) 一時子Worktree管理"]
        SS["StateStore / Snapshot Broadcaster\nIPC + Remote SSE"]
    end

    subgraph TaskRun["1つの AgentTask（サイドバーは常に1カード）"]
        PW["親 Worker（Task Owner / depth=0）\nCodex / AGY / Claude\n※ Worker MCP 利用可"]
        SA1["Subagent A (depth=1)\n例: 木モデル作成\n※ MCP未注入"]
        SA2["Subagent B (depth=1)\n例: 車モデル作成\n※ MCP未注入"]
        SA3["Subagent C (depth=1)\n例: テスト作成\n※ MCP未注入"]
    end

    User --> Chat
    Chat -->|"start_worker (1タスク)"| MCP_O
    MCP_O --> CC
    CC -->|"1. 親Worktree生成"| WT
    CC -->|"2. 親Worker起動 (depth=0)"| PW
    PW -->|"3. spawn_subagents / wait_subagents"| MCP_W
    MCP_W --> SM
    SM -->|"並列起動 (depth=1)"| SA1
    SM -->|"並列起動 (depth=1)"| SA2
    SM -->|"並列起動 (depth=1)"| SA3
    SA1 -.->|"進捗/ログ/Usage"| SM
    SA2 -.->|"進捗/ログ/Usage"| SM
    SA3 -.->|"進捗/ログ/Usage"| SM
    SM -->|"完了サマリー返却"| PW
    SM -->|"TaskSubagentRun更新"| SS
    SS -->|"IPC / SSE"| User
    PW -->|"4. 統合・型チェック・テスト完了"| CC
    CC -->|"5. Auto-Land / PR作成"| WT
```

### 2.2 現行 Conductor コードベースとの接続点

現行実装の調査結果から、本設計は以下の既存資産を最大限に再利用する。

- **組み込み Streamable HTTP MCP サーバー** (`src/main/local-mcp-server.ts`): 現在 `/mcp` で Orchestrator 向けツール群を公開中。ルーティングと認証を拡張し、`/mcp/worker` として親 Worker 専用エンドポイントを追加できる。
- **3 プロバイダ実行基盤**:
  - `CodexAppServerClient` (`src/main/codex-client.ts`): `orchestratorClient` は MCP 付き、`workerClient` は現在 MCP なしで起動（`src/main/conductor-controller.ts` L1040-1047）。
  - `AgyAcpClient` (`src/main/agy-acp-client.ts`): `agy acp --dangerously-skip-permissions` 常駐クライアント。`session/new` でセッション単位に `cwd`・`mcpServers`・`systemPromptAppend` を注入可能（L504-537）。
  - `runAgyTurn` / `runClaudeTurn` (`src/main/cli-agent-runner.ts`): `stream-json` パーサおよび `terminateProcessTree` によるプロセスツリー終了を実装済み。
- **Worktree & パス重複検査** (`src/main/git-worktree.ts`): `createTaskWorktree`, `removeTaskWorktree`, `pathsOverlap`（L258）, `commitWorktreeChangesIfDirty`, `landTask` が既に整備されている。
- **使用量・予算・クォータ管理** (`src/shared/usage.ts`, `src/main/conductor-controller.ts` L1606): `UsageRecord`, `UsageBudgetSettings`, `ProviderQuotaSnapshot` をそのままサブエージェント集計・制御へ接続可能。
- **UI・スナップショット最適化**: `TaskSidebar.tsx`, `TaskInspectorModal.tsx`, `src/renderer/lib/activity-log.ts`, `src/renderer/lib/snapshot-reconcile.ts`, `src/main/remote-server.ts` の既存パイプラインに自然に組み込める。

---

## 3. 設計項目 1: サブエージェント実行基盤と作業領域の設計

### 3.1 実行基盤アプローチの比較選定

| 評価軸 | 案 A: `agy` CLI Native サブエージェント開放<br/>(`invoke_subagent` / `run_workflow` / `parallel`) | 案 B: Conductor 自前の Worker-Scoped MCP + `SubagentManager`（**推奨**） |
| --- | --- | --- |
| **プロバイダ対応** | `agy` のみ。`codex` / `claude` ワーカーでは動作不可 | **全プロバイダ（`codex` / `agy` / `claude`）で統一動作**。親と子で異種モデル／軽量ティア選択も可能 |
| **リアルタイム可視性** | `runAgyTurn` の `stream-json` は親の `step_update` 単位の粗いイベントのみで、子内部の進捗は別 transcript ファイルに分離されブラックボックス化しやすい | Main Process の `SubagentManager` が全サブエージェントの stdout/RPC イベントを直接購読し、**ツール実行・現在ステップ・経過時間・エラーを即時可視化** |
| **安全装置・ハード制御** | 同時並行数・ネスト深度・トークン/USD 上限を Conductor 側から決定論的に強制不可 | セマフォ、深度 1 強制（MCP 未注入）、タイムアウト、`terminateProcessTree` による連鎖停止、コスト Hard Cap を **100% Main Process で強制** |
| **Worktree 整合性** | `agy` 独自の `workspace: "share" / "branch"` が生成され、Conductor の `worktreesDir` や `landTask` / `cleanupTaskWorktree` と乖離するリスク | `git-worktree.ts` 配下で親・子 Worktree とブランチを一元管理。削除・終了・クラッシュ復旧まで整合 |
| **実装コスト** | 低（プロンプト調整＋`stream-json` パーサ拡張のみ） | 中（Worker MCP エンドポイント・`SubagentManager`・UI パネル実装が必要） |

#### 結論と `agy` Native との共存ルール

- **本命として案 B（Conductor 自前 `SubagentManager` + Worker-Scoped MCP）を採用する。**
- **二重並列化の防止**: `agy` 親 Worker に対しては `buildWorkerDeveloperInstructions` で「タスク内の並列分担には必ず Conductor MCP の `spawn_subagents` / `wait_subagents` を使用し、CLI 組み込みの `invoke_subagent` / `run_workflow` と併用しないこと」を明示する。
- **補助的観測（フェイルセーフ）**: 万一 `agy` ワーカーが組み込みの `invoke_subagent` や `run_workflow` を呼び出した場合でも UI が無言にならないよう、`cli-agent-runner.ts` の `handleAgyLine` で該当ツール名を検知して `activities` に分かりやすいタイトル・詳細を残す軽量対応も併設する。

### 3.2 プロバイダ別 Worker MCP 注入と再帰防止の仕組み

親 Worker（`depth=0`）にだけタスク専用の Worker MCP を接続し、**Git Worktree を一切汚さず**、かつサブエージェント（`depth=1`）には物理的に MCP を渡さない設計とする。

| プロバイダ | 親 Worker (`depth=0`) の起動と MCP 注入 | サブエージェント (`depth=1`) の起動 | Worktree 汚染 |
| --- | --- | --- | --- |
| **AGY** | **`AgyAcpClient("worker")` を採用（推奨）**。<br/>`agy acp --dangerously-skip-permissions` の `session/new` でセッションごとに `cwd`・`mcpServers: [{ name: "conductor_worker", url: ".../mcp/worker?taskId=...&gen=...&token=..." }]`・`systemPromptAppend` を直接注入する（`src/main/agy-acp-client.ts` L504-537 で検証済みの仕組み）。<br/>※注: `agy --print` の `--settings` フラグ経由で MCP サーバーを動的注入できるかは**未確認（要動作検証）**のため、既存の ACP 経路を標準とする。 | 同一 `AgyAcpClient("worker")`（または独立した `--process-per-session`）上で **`mcpServers: []`** で `session/new`。プロセス起動オーバーヘッドなし。 | **ゼロ**（`.agents/plugins/` をリポジトリ内に書かない） |
| **Claude** | `runClaudeTurn` に **`--mcp-config <userData>/worker-mcp/task-<taskId>.json`** を渡す（`src/main/cli-agent-runner.ts` L711 で既に対応済み）。ファイル内にタスク固有 URL・短命 Bearer トークンを記載し、タスク終了時に削除。 | `runClaudeTurn` を **`mcpConfigPath: null`** で起動。 | **ゼロ**（`userData` 配下のみに一時配置） |
| **Codex** | `this.workerClient`（親 Worker 専用 `CodexAppServerClient`）を `mcpConfig` 付きで `/mcp/worker` へ接続。親の `developerInstructions` にタスク固有の **`worker_token`** を埋め込み、ツール引数で送信させサーバー側で `(taskId, generation, depth=0)` を検証。 | サブエージェント専用の **`subagentCodexClient`**（`CodexAppServerClient("subagent")`、オンデマンド起動）を **`mcpConfig` なし**で起動。 | **ゼロ** |

### 3.3 Worker-Scoped MCP ツール仕様（`/mcp/worker`）

親 Worker（`depth=0`）に公開するツールは最小・明確な 5 ツールに絞る。

1. **`spawn_subagents`**（単発・バッチ並列起動を統合）
   ```json
   {
     "subagents": [
       {
         "role": "木モデル作成",
         "title": "Tree3Dコンポーネント実装",
         "prompt": "src/scene/objects/Tree.tsx と Tree.test.ts を作成せよ。インターフェースは src/scene/types.ts の SceneObjectProps に準拠すること。",
         "workspace_mode": "shared",
         "owned_paths": ["src/scene/objects/Tree.tsx", "src/scene/objects/Tree.test.ts"],
         "read_only": false,
         "model_tier": "balanced",
         "timeout_sec": 600
       }
     ],
     "worker_token": "(Codex用・AGY/ClaudeはURL/Headerから自動付与)"
   }
   ```
   - **戻り値**: 各サブエージェントの `subagent_id`、初期状態（`running` または並行数上限により `queued`）、割り当てパス、適用された `model`、残りタスク予算（USD / tokens）。
   - **起動前バリデーション**: `depth !== 0`、トークン不一致、予算超過、総スポーン上限超過、`shared` モードでの `owned_paths` 重複を検出した場合は即座に構造化エラーを返す。

2. **`wait_subagents`**（同期・部分待機）
   - 入力: `{ subagent_ids?: string[], mode?: "all" | "any", timeout_sec?: number }`（デフォルト `mode: "all"`, `timeout_sec: 600`）
   - 挙動: 指定サブエージェント群の完了（`completed` / `failed` / `timed_out` / `cancelled`）を待機し、各サブエージェントの **ステータス、所要時間、変更ファイル一覧、構造化サマリー（最終出力）、エラー詳細、使用トークン/コスト** をまとめて返す。
   - **重要**: `mode: "all"` でも 1 体の失敗で他を自動キャンセルしない（`fail_fast: false` をデフォルト）。成功した成果物を活かしつつ、失敗分だけ親がリカバリできるようにする。

3. **`get_subagent_status`**（非ブロッキング状態確認）
   - 入力: `{ subagent_id?: string }`（省略時は親タスク配下の全サブエージェント一覧）
   - 挙動: 稼働中サブエージェントの `currentStep`・経過時間・直近アクティビティ・部分出力を即座に返す。親 Worker が子と並行して自身の作業（例: ドキュメントや別ファイル編集）を進めた後に状況確認したい場合に使用。

4. **`cancel_subagent`**（個別キャンセル）
   - 入力: `{ subagent_id: string, reason?: string }`
   - 挙動: 対象サブエージェントのプロセスツリー／セッションを即座に停止し、確保していた `PathLease` を解放する（`isolated` モード時は一時 Worktree の破棄可否を選択可能）。

5. **`merge_subagent`**（Phase 2: `isolated` モード専用）
   - 入力: `{ subagent_id: string, strategy?: "merge" | "squash", cleanup?: boolean }`
   - 挙動: 完了した子 Worktree の変更を自動コミットしたうえで親 Worktree へ取り込む。コンフリクト発生時は競合ファイル一覧と diff 抜粋を返し、親 Worker 自身が親 Worktree 上で解消できるようにする。

### 3.4 作業領域（Worktree）の扱い: 2 モード設計

#### Mode A: 共有 Worktree + パス所有権（`workspace_mode: "shared"` — Phase 1 デフォルト）

- **仕組み**:
  - サブエージェントは親タスクと同じ `worktreePath`（例: `<worktreesDir>/conductor/task-54675c2a`）を `cwd` として実行される。
  - `SubagentManager` 内の **`PathLeaseRegistry`** が、各サブエージェントの `owned_paths` を正規化し、既存の `pathsOverlap(pathA, pathB, caseInsensitive)`（`src/main/git-worktree.ts` L258）を用いて稼働中／キュー中の他サブエージェントとのパス重複を厳格に拒否する。
  - `read_only: true` の調査・レビュー用サブエージェントはリース不要で並列実行可能。
  - **越境変更の検知**: サブエージェント開始前に親 Worktree のファイルごとの `mtime` / ハッシュ（または `git status --porcelain=v1 -z` スナップショット）を記録し、完了時に差分ファイルが `owned_paths` の範囲内か検証。範囲外の書き込みがあれば `violationPaths` として親 Worker に警告返却し、アクティビティにも記録する。
- **長所**:
  - Worktree 作成時間ゼロ・ディスク消費ゼロ。
  - **`node_modules` / `.venv` / `target/` 等の依存やビルドキャッシュをそのまま共有**できるため、TypeScript 型チェックや単体テストが即座に走る。
  - 完了時点で親 Worktree に成果物が集約されておりマージ手間が不要。
- **適用例**: 3D オブジェクト群の並列制作、複数コンポーネント／画面の新規作成、複数テストファイル追加、調査＋実装の並列化。

#### Mode B: 一時子 Worktree + 親マージ（`workspace_mode: "isolated"` — Phase 2 拡張）

- **仕組み**:
  - 親 Worktree の最新状態（未コミット変更がある場合は一時ベースコミットまたは `git stash create` でベース SHA を確定）から、子専用の Worktree と一時ブランチを作成する。
    - パス: `<worktreesBaseDir>/<projectSlug>/task-<taskShortId>-subs/sub-<subShortId>`
    - ブランチ: `conductor/sub-<taskShortId>-<subShortId>`
  - サブエージェント完了後、子 Worktree の変更を自動コミットし、親 Worker が `merge_subagent` を呼ぶことで親 Worktree（`conductor/task-<taskShortId>`）へ順次取り込む。
  - 取り込み完了後（または失敗破棄時・タスク削除時）、一時子 Worktree と `conductor/sub-*` ブランチを確実に削除する。
- **長所**:
  - ファイルシステム単位で完全隔離され、共有ファイルへの同時書き込みによる上書き事故が発生しない。
  - 失敗したサブエージェントの成果物を親 Worktree を一切汚さずにロールバックできる。
- **課題と対策**:
  - `node_modules` が子 Worktree に存在しない問題 → 読み取り専用シンボリックリンク（macOS/Linux）または「子では軽量編集に専念し、依存を使うフルテストは親の統合フェーズで実行する」運用を明示。
- **使い分け基準（親 Worker 向けガイドライン）**:
  - ファイルが綺麗に分離できる（新規ファイル中心・ディレクトリ別分担）→ **`shared`**（高速・低コスト）
  - 同一ファイルや共通モジュールを複数観点で変更する可能性がある／試験的変更を安全に破棄したい → **`isolated`**

---

## 4. 設計項目 2: UI / 可視性・データ構造・イベント通信の設計

### 4.1 UI 設計方針: 「サイドバーは静かに 1 枚、詳細モーダルで並列を解剖」

#### A. 左サイドバー（`TaskSidebar.tsx`）— タスクカード非増殖

- サブエージェントは `this.tasks` に**絶対に追加しない**。常に親の `AgentTask` 1 枚のみを表示する。
- サブエージェントが 1 体以上存在するタスクカードには、既存バッジ行（`TaskSidebar.tsx` L1251-1316）の直下にコンパクトな **Subagent Progress Pill** を 1 行だけ表示する。
  - 稼働中例: `⚡ 並行ワーカー 2稼働 · 1完了 / 計3`（パルスインジケータ付き）
  - 全完了後: `✓ 並行ワーカー 3/3 完了`（控えめなニュートラル表示）
  - 一部失敗あり: `⚠ 並行ワーカー 2完了 · 1失敗`
- カード下部の `currentStep`（`subtitle`）は、サブエージェント稼働中に自動で動的要約を生成する：
  - 例: `並列実行中 (2/3): 木モデル作成 / 車モデル作成`

#### B. タスク詳細ビュー（`TaskInspectorModal.tsx`）— 並行レーンパネル

`TaskInspectorModal` 内の `Git Worktree & Integration` パネル直下に、**`Parallel Subagents` セクション**を新設する（サブエージェントが存在するタスクのみ表示）。

```text
┌─────────────────────────────────────────────────────────────────────────┐
│ T12  [my-3d-app]  3Dマップのオブジェクト作り込み         [実行中 ▾] [×] │
├─────────────────────────────────────────────────────────────────────────┤
│ Git Worktree & Integration  (conductor/task-54675c2a)                   │
├─────────────────────────────────────────────────────────────────────────┤
│ ⚡ 並行サブエージェント  2 稼働中 · 1 完了 · 0 失敗   合計 $0.42 · 48k tok │
│ ┌────────────────────────┐ ┌────────────────────────┐ ┌───────────────┐ │
│ │ ● 木モデル作成   00:34 │ │ ● 車モデル作成   00:31 │ │ ✓ 建物モデル  │ │
│ │ AGY · flash            │ │ AGY · flash            │ │ 00:28 · $0.11 │ │
│ │ 編集: Tree.tsx         │ │ 実行中: vitest         │ │ 2 files 変更  │ │
│ │ [src/objects/Tree.*]   │ │ [src/objects/Car.*]    │ │ [ログを見る ▸]│ │
│ │ [ログを見る ▸]  [停止] │ │ [ログを見る ▸]  [停止] │ │               │ │
│ └────────────────────────┘ └────────────────────────┘ └───────────────┘ │
│  ▼ 展開中: 車モデル作成 — リアルタイムログ                              │
│    #1 read_file (src/scene/types.ts)                                    │
│    #2 write_file (src/scene/objects/Car.tsx)                            │
│    #3 run_command (pnpm vitest run src/scene/objects/Car.test.ts)       │
├─────────────────────────────────────────────────────────────────────────┤
│ 最新の出力 (親 Worker 統合レポート)                                      │
├─────────────────────────────────────────────────────────────────────────┤
│ アクティビティログ  [すべて] [親Workerのみ] [サブエージェント別 ▾]       │
│  • [System] サブエージェント 3 体を並列起動 (shared)                    │
│  • [Subagent: 建物モデル] 完了 (28s, 2 files)                           │
│  • ▸ ツール実行ログ（親 Worker: 全 14件）                               │
└─────────────────────────────────────────────────────────────────────────┘
```

#### C. アクティビティログ統合（`src/renderer/lib/activity-log.ts`）

- `WorkerActivityEntry` にオプショナルな `subagentId?: string` / `subagentLabel?: string` を追加。
- 親タスクの `task.activities` には、サブエージェントの**高シグナルな節目イベントのみ**を記録する（起動・完了・失敗・タイムアウト・越境警告・マージ完了）。
- 各サブエージェントの細かいツール呼び出し（`read_file`, `edit_file`, `run_command` 等）はサブエージェント自身のログバッファに分離保持し、親のタイムラインが並列ノイズで埋もれるのを防ぐ。

### 4.2 TypeScript データモデル設計（`src/shared/types.ts`）

```ts
export type TaskSubagentStatus =
  | "queued"
  | "running"
  | "completed"
  | "failed"
  | "cancelled"
  | "timed_out"
  | "interrupted";

export type SubagentWorkspaceMode = "shared" | "isolated";
export type SubagentModelTier = "inherit" | "strong" | "balanced" | "fast";

export interface TaskSubagentUsageSummary {
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  costUsd: number;
  isEstimated: boolean;
}

/**
 * AppSnapshot / state.json に含める軽量サマリーモデル。
 * 大容量の全文出力や全ツールログはここには載せず、オンデマンド IPC で取得する。
 */
export interface TaskSubagentRun {
  id: string;
  parentTaskId: string;
  depth: 1; // 常に 1（再帰禁止を型レベルでも明示）
  role: string;
  title: string;
  status: TaskSubagentStatus;
  provider: AgentProvider;
  model: string | null;
  modelTier: SubagentModelTier;
  workspaceMode: SubagentWorkspaceMode;
  readOnly: boolean;
  ownedPaths: string[];
  worktreePath?: string | null;
  worktreeBranch?: string | null;
  merged?: boolean;
  currentStep: string | null;
  /** 末尾最大 1,000 文字の軽量プレビュー */
  outputPreview: string;
  changedFiles: string[];
  violationPaths?: string[];
  /** 直近最大 10 件の軽量リングバッファ */
  recentActivities: WorkerActivityEntry[];
  activityCount: number;
  usage?: TaskSubagentUsageSummary;
  errorMessage?: string | null;
  createdAt: string;
  startedAt?: string | null;
  finishedAt?: string | null;
  updatedAt: string;
}

/** オンデマンド取得用の完全詳細モデル */
export interface TaskSubagentDetail extends TaskSubagentRun {
  prompt: string;
  fullOutput: string;
  activities: WorkerActivityEntry[];
}
```

既存型への最小追加：

- `WorkerActivityEntry`: `subagentId?: string; subagentLabel?: string;` を追加。
- `AgentTask`: `subagents?: TaskSubagentRun[];` および `subagentSummary?: { total: number; queued: number; running: number; completed: number; failed: number; totalCostUsd: number; totalTokens: number };` を追加。
- `UsageSource` (`src/shared/usage.ts`): `"chat" | "worker" | "subagent"` に拡張し、`UsageRecord` に `subagentId?: string | null` を追加（`taskId` は常に親タスク ID を格納することで既存のタスク別集計と完全互換）。

### 4.3 イベント通信とパフォーマンス設計（IPC / SSE / MCP）

Conductor は `broadcastSnapshot()` で `AppSnapshot` 全体を Electron IPC（`conductor:snapshot`）および Remote Bridge SSE（`RemoteBridgeServer.publishSnapshot`）へ配信する設計のため、並列サブエージェント導入時の帯域・CPU 負荷を抑える **2 層イベント配信** を採用する。

1. **Layer 1: 既存 `AppSnapshot`（スロットリング付き軽量サマリー）**
   - サブエージェントのステータス遷移（`queued → running → completed/failed`）や `currentStep` 更新は `AgentTask.subagents`（軽量フィールドのみ）を更新し、既存の `scheduleBroadcast()`（デバウンス幅を並列稼働中は 100〜150ms に調整）で配信。
   - **ディスク永続化 (`this.persist()`) はライフサイクル境界のみ**（起動・完了・失敗・キャンセル・マージ時）に限定し、トークンデルタや中間ツールイベントごとに `state.json` を書き換えない。
   - `src/renderer/lib/snapshot-reconcile.ts` の `areAgentTasksEqual()` に `areSubagentsEqual(a.subagents, b.subagents)` を追加し、変更のないタスク・他コンポーネントの不要な React 再描画を完全に抑制する。

2. **Layer 2: オンデマンド詳細取得 & 細粒度サブエージェントイベント**
   - ユーザーが `TaskInspectorModal` で特定のサブエージェントのアコーディオンを開いたときだけ：
     - `window.conductor.getSubagentDetail(taskId, subagentId)`（IPC: `conductor:getSubagentDetail`）で完全なログ・プロンプト・出力を取得。
     - `window.conductor.onSubagentEvent(listener)`（IPC: `conductor:subagentEvent`）で、モーダル表示中のサブエージェントのツール進捗・出力デルタだけをリアルタイム受信。
     - `window.conductor.cancelSubagent(taskId, subagentId)`（IPC: `conductor:cancelSubagent`）で UI から個別停止可能。

3. **Remote Bridge（SSE / REST）および親チャット透過連携**
   - `src/main/remote-server.ts`:
     - `buildRemoteSnapshot()` で各タスクの `subagents` をさらに軽量化（`id`, `role`, `title`, `status`, `currentStep`, `provider`, `startedAt`, `finishedAt` のみ）して SSE 配信。
     - `computeSnapshotPriorityKey()` に `subagents` の状態シグネチャ（`id:status:activityCount`）を追加し、進捗変化が確実に SSE 反映されるようにする。
     - `GET /api/tasks/:id/subagents/:subId` エンドポイントを追加し、モバイル／Web UI からも詳細ログを閲覧可能にする。
   - 親チャット MCP (`get_task_detail` in `src/main/conductor-controller.ts` L6010):
     - 返却 JSON に `subagents` サマリー配列を追加。ユーザーが親チャットで「T12 今どこまで進んだ？」と聞いた際、Orchestrator が一切ブロックせず「現在 3 体中 2 体完了、車モデル作成のテスト実行中です」と即答できる。

---

## 5. 設計項目 3: 安全装置とリソース制御（Guardrails）

並列化は暴走時の被害も並列に拡大するため、**すべての制限をプロンプト任せにせず Main Process（`SubagentManager`）でハード強制**する。

### 5.1 リソース制御パラメータ一覧

```ts
export interface SubagentGuardrailConfig {
  enabled: boolean;                    // デフォルト: true（設定画面で ON/OFF 可）
  maxConcurrentPerTask: number;        // デフォルト: 3（設定範囲: 1〜5）
  maxConcurrentGlobal: number;         // デフォルト: 6（アプリ全体での同時上限）
  maxTotalSpawnsPerTask: number;       // デフォルト: 12（1タスク内の累計起動上限）
  maxNestingDepth: 1;                  // 固定: 1（再帰禁止）
  defaultTimeoutMs: number;            // デフォルト: 600_000 (10分)
  maxTimeoutMs: number;                // デフォルト: 1_200_000 (20分)
  inactivityTimeoutMs: number;         // デフォルト: 300_000 (5分間イベント無応答で停止)
  taskBudgetSoftWarnUsd: number | null;// デフォルト: null（無制限・ユーザー指定時のみ警告）
  taskBudgetHardCapUsd: number | null; // デフォルト: null（無制限・ユーザー指定時のみ停止）
  taskTokenHardCap: number | null;     // デフォルト: null（無制限・ユーザー指定時のみ制限）
  defaultModelTier: SubagentModelTier; // デフォルト: "balanced"
}
```

> [!NOTE]
> **コスト・予算ポリシー（ユーザー要望反映）**:
> サブエージェントの利用にあたり、タスクを途中で勝手にキャップして中断させないため、**コスト・トークン上限はデフォルトで「無制限（`null`）」** とします。ユーザーが設定画面で明示的に上限値を指定した場合のみガードレールを作動させます。

### 5.2 各安全装置の動作仕様

1. **同時並行数制御と FIFO 待機キュー**
   - 親 Worker が `spawn_subagents` で 5 体同時に要求し、`maxConcurrentPerTask = 3` の場合、エラーで落とさず先頭 3 体を即 `running`、残り 2 体を `queued` に積む。1 体終了するたびにセマフォが解放され、次の `queued` が自動昇格する。
   - 複数タスクが同時に動いて `maxConcurrentGlobal = 6` に達した場合も同様にグローバル待機キューでフェアにスケジューリングし、CPU・メモリ・API 429 を防ぐ。
   - 累計起動数が `maxTotalSpawnsPerTask (12)` を超えた場合は新規起動を拒否し、親 Worker に「上限到達のため残作業は親自身で完遂せよ」と明示エラーを返す。

2. **最大ネスト深度（Depth = 1）の 3 層防御**
   - **第 1 層（物理的遮断）**: サブエージェント（`depth = 1`）起動時、プロバイダを問わず Worker MCP サーバーを一切マウントしない。ツール一覧に `spawn_subagents` が存在しないため、モデルが再帰呼び出しを試みる余地がない。
   - **第 2 層（認証トークン検証）**: `/mcp/worker` は `SubagentManager` が親 Worker 起動時に発行した `(taskId, generation, depth=0)` 紐づきの短命トークンを必須とする。親 Worker が終了・ステア中断・世代更新されると即座に失効し、古いプロセスや誤った呼び出しは HTTP 403 / MCP Error で遮断される。
   - **第 3 層（プロンプト規範）**: サブエージェント用インストラクションに「単一担当の実行専用ワーカーであり、他エージェントの起動は禁止」と明記。

3. **タイムアウト・ストール検知・連鎖停止**
   - 各サブエージェント起動時に **全体タイマー（`timeoutMs`）** と **無通信ウォッチドッグ（`inactivityTimeoutMs`、ツール／テキストイベントごとにリセット）** の 2 本を張る。
   - タイムアウト発火時は `terminateProcessTree`（`src/main/platform.ts`）または `AgyAcpClient.cancelSession` / `CodexAppServerClient.interruptTurn` で確実にプロセスツリーごと停止し、`status: "timed_out"` と途中までの変更ファイル一覧を親へ返す。
   - **親との運命共同体（Cascading Cancellation）**:
     - `stopTaskWorker(taskId)`（ユーザーによる停止）
     - `deleteTask(taskId)`（タスク削除）
     - `sendToTaskWorker(taskId, ...)`（稼働中親 Worker へのステア中断）
     - `QuitGuard` / `controller.shutdown()`（アプリ終了）
     - 親 Worker プロセスの異常終了・クラッシュ
     これらすべての経路で **`await subagentManager.cancelAllForTask(taskId)` を必ず実行**し、孤立プロセス・孤立子 Worktree の残留をゼロにする。

4. **トークン／コスト上限 & プロバイダクォータ連動**
   - サブエージェント 1 体完了ごとに `recordTurnUsage({ source: "subagent", taskId: parentTaskId, subagentId, ... })` を記録し、親タスク単位の累計コスト・トークンを更新する。
   - **Soft Warning**（例: `$2.00` 超過）: `spawn_subagents` / `wait_subagents` の返却 JSON に `budget_warning` を付与し、UI にも警告バッジを表示。
   - **Hard Cap**（例: `$5.00` または `2.5M tokens` 超過）: 新規サブエージェント起動を即拒否し、未着手の `queued` サブエージェントをキャンセル。親 Worker に「予算上限到達。現在の成果物を統合・検証して完了せよ」と通知。
   - **プロバイダレートリミット連動**: `this.providerQuotas[provider]` のウィンドウ使用率が 90% を超えている場合、`maxConcurrentPerTask` を自動で `1` にスロットリングする。
   - **モデルティア解決**: 親 Worker が `model_tier` を指定した場合、プロバイダ別にコスト最適なモデルへマッピングする。
     - `agy`: `fast` → `fastestAgyModel()` (`gemini-3.8-flash-low` 等)、`strong` → `strongestAgyModel()` (`gemini-4-neon-high` 等)、`inherit` → 親と同一
     - `claude`: `fast` → `haiku`、`balanced` → `sonnet`、`strong` → `opus`、`inherit` → 親と同一
     - `codex`: `fast` → `effort: "low"`、`balanced` → `effort: "medium"`、`strong` → `effort: "high"`、`inherit` → 親と同一

5. **アプリ再起動・自動再開（`task-auto-resume.ts`）との整合**
   - シャットダウン時（`markTasksForAutoResumeOnShutdown`）およびクラッシュ後起動時（`prepareTasksForStartupAutoResume`）に、`running` / `queued` だったサブエージェントを `interrupted` にマークし、孤立した一時子 Worktree が残っていれば安全に記録・整理する。
   - 再起動後の親 Worker への再開プロンプト（`buildSessionResumePrompt` / `buildFallbackRerunPrompt`）に「前回中断前のサブエージェント結果一覧（完了済み・中断済み）」を自動添付し、完了済みの作業を重複実行しないようにする。

---

## 6. 設計項目 4: 統合（Reconciliation / Test）フロー

### 6.1 4 フェーズ実行シーケンス

```mermaid
sequenceDiagram
    actor User as ユーザー
    participant Orch as 親チャット (Orchestrator)
    participant Parent as 親 Worker (depth=0)
    participant SM as SubagentManager (Main)
    participant SubA as Subagent A (depth=1)
    participant SubB as Subagent B (depth=1)
    participant Git as git-worktree.ts

    User->>Orch: 「3Dマップに木・車・建物を作り込んで」
    Orch->>Parent: start_worker (1タスク / 1 Worktree)
    Orch-->>User: タスク T12 を開始しました（即答）

    rect rgb(235, 245, 255)
        Note over Parent: Phase 1: Discovery & Contract-First
        Parent->>Parent: AGENTS.md 読込・コードベース調査
        Parent->>Parent: 共通型/インターフェース定義を先行作成
    end

    rect rgb(235, 255, 242)
        Note over Parent,SubB: Phase 2: Parallel Fan-Out
        Parent->>SM: spawn_subagents([木, 車, 建物], mode="shared", owned_paths=...)
        SM->>SM: PathLease重複検査 & セマフォ確保
        par 並列実行 (リアルタイムUI更新)
            SM->>SubA: 起動 (depth=1, MCPなし)
            SM->>SubB: 起動 (depth=1, MCPなし)
        end
        Parent->>SM: wait_subagents(mode="all")
        SubA-->>SM: 完了 (Tree.tsx, Tree.test.ts)
        SubB-->>SM: 完了 (Car.tsx, Car.test.ts)
        SM-->>Parent: 統合サマリー（変更ファイル・越境検査・Usage）
    end

    rect rgb(255, 248, 232)
        Note over Parent,Git: Phase 3: Reconciliation & Integration
        Parent->>Parent: git status / git diff 確認・失敗分があれば補完
        Parent->>Parent: シーン登録・index.ts 結合配線（Glue Code）
    end

    rect rgb(245, 238, 255)
        Note over Parent,Git: Phase 4: Verification & Single Commit/PR
        Parent->>Parent: pnpm typecheck && pnpm test && pnpm build
        Parent->>Parent: UI視覚検証（スクショ/動画撮影）
        Parent-->>Orch: 統合完了レポート返却
        Git->>Git: commitWorktreeChangesIfDirty → Auto-Land / PR
    end
```

### 6.2 親 Worker 向け標準プロトコル（`buildWorkerDeveloperInstructions` 追加仕様）

親 Worker（`depth=0`）のシステムインストラクションに以下のルールを組み込む（サブエージェント `depth=1` には絶対に付与しない）：

1. **分割判断基準（過剰並列化の防止）**:
   - **サブエージェントを使うべきケース**: 独立した 2 つ以上のファイル／モジュール／画面／オブジェクトの実装、並列調査＋設計、実装と独立テスト作成など、並列化で明確な短縮が見込める場合。
   - **使わずに親が直接やるべきケース**: 変更が 1〜2 ファイルで済む小修正、強い逐次依存があるデバッグ、所要 2〜3 分未満の軽微な作業。
2. **Contract-First（事前契約の確立）**:
   - サブエージェントを起動する前に、親が共通の型定義・インターフェース・定数・ディレクトリ構成を確定・配置する。
   - 共有ファイル（`package.json`, `index.ts`, ルーター定義, 共通型ファイル等）はサブエージェントの `owned_paths` に含めず、**親 Worker が専任で編集する**。
3. **部分失敗時のリカバリ**:
   - 一部のサブエージェントが `failed` / `timed_out` でも、他サブエージェントの成功成果物は保持する。親が原因を確認し、単体リトライまたは親自身での補完を行う。
4. **必須の最終品質ゲートと単一統合**:
   - サブエージェント全員の完了・統合配線が終わった後、**必ず親 Worker が最終状態で型チェック・テスト・ビルド（およびフロントエンド変更時は視覚検証）を実行**してから完了報告を返す。
   - これにより、タスク完了後の `commitWorktreeChangesIfDirty` → `landTask` / `runAutoLandForCompletedTask` は現行ロジックのまま 1 ブランチ・1 統合コミット（または 1 PR）として安全に Land できる。
   - ※ Phase 2 の `isolated` モードで複数子コミットをマージした場合、親 Worktree 上の履歴を綺麗に保つため、`merge_subagent` のデフォルトを `strategy: "squash"`（親 Worktree のステージ／作業ツリーに統合し、最終検証後に親が 1 コミットにまとめる）とする。

---

## 7. 設計項目 5: 具体的な実装ステップと変更対象ファイル

### 7.1 段階的実装ロードマップ

#### Phase 1（MVP — 最短で価値を届けるコア実装）
- **ゴール**: `shared` Worktree + `PathLeaseRegistry` による並列サブエージェント実行、全プロバイダ（AGY ACP / Claude / Codex）対応、深度 1・並行数・タイムアウトの基本安全装置、`TaskSidebar` 進捗ピル + `TaskInspectorModal` 並列レーン UI。
- **ステップ**:
  1. **型と状態基盤**: `src/shared/types.ts`, `src/shared/usage.ts`, `src/shared/i18n.ts`, `src/renderer/lib/snapshot-reconcile.ts`, `src/main/state-store.ts`, `src/main/task-auto-resume.ts` に `TaskSubagentRun` 等を追加。
  2. **Worker MCP 拡張**: `src/main/local-mcp-server.ts` に `/mcp/worker` ルーティング・短命トークン検証・5 つの Worker MCP ツール定義を追加。
  3. **SubagentManager 新設**: `src/main/subagent-manager.ts` を新規作成（セマフォ・FIFO キュー・`PathLeaseRegistry`・越境検知・タイムアウト・コスト集計・連鎖キャンセル・軽量サマリー生成）。
  4. **ランナー＆コントローラ接続**:
     - `src/main/cli-agent-runner.ts` に per-task Claude MCP config 生成・削除、および AGY `stream-json` のネイティブサブエージェント観測補助を追加。
     - `src/main/conductor-controller.ts` に `AgyAcpClient("worker")`（または `workerClient` + `subagentCodexClient`）の配線、`SubagentManager` 統合、`buildWorkerDeveloperInstructions` 拡張、`get_task_detail` 拡張、`stopTaskWorker` / `deleteTask` / `shutdown` での連鎖キャンセルを追加。
  5. **IPC & UI**:
     - `src/main/index.ts`, `src/preload/index.ts` に `getSubagentDetail`, `cancelSubagent`, `onSubagentEvent` を追加。
     - `src/renderer/components/TaskSidebar.tsx` に進捗ピル追加、`src/renderer/components/TaskInspectorModal.tsx` に並行サブエージェントパネル＋フィルタ付きアクティビティを追加、`src/renderer/lib/activity-log.ts` を拡張。

#### Phase 2（隔離 Worktree & 高度なコスト・設定制御）
- **ゴール**: `workspace_mode: "isolated"`（一時子 Worktree + `merge_subagent`）、タスク別コスト Hard Cap、プロバイダクォータ連動スロットリング、設定モーダルでの上限カスタマイズ。
- **ステップ**:
  1. `src/main/git-worktree.ts` に `createSubagentWorktree`, `mergeSubagentIntoParentWorktree`, `removeSubagentWorktree`, `cleanupAllSubagentWorktreesForTask` を追加。
  2. `src/main/subagent-manager.ts` に `isolated` モード制御、コスト Soft/Hard Cap 監視、プロバイダクォータ連動スロットリングを追加。
  3. `src/renderer/components/SettingsModal.tsx` と `PersistedState` に `subagentSettings`（有効/無効、タスク同時上限、予算上限、デフォルトモデルティア）を追加。

#### Phase 3（Remote/Mobile UI 追従 & 運用最適化）
- **ゴール**: `src/main/remote-server.ts` の SSE 軽量投影・`GET /api/tasks/:id/subagents/:subId`・モバイル Web UI での並行進捗表示、および `UsagePanel.tsx` での親 Worker / サブエージェント別コスト内訳表示。

---

### 7.2 変更対象ファイル一覧

| ファイルパス | 種別 | 主な変更内容 |
| --- | --- | --- |
| `src/main/subagent-manager.ts` | **新規** | 並行制御セマフォ、FIFO キュー、`PathLeaseRegistry`（`pathsOverlap` 再利用）、越境変更チェック、タイムアウト／無通信検知、コスト上限監視、全プロバイダ実行ディスパッチ、連鎖キャンセル |
| `src/shared/types.ts` | 修正 | `TaskSubagentRun`, `TaskSubagentDetail`, `TaskSubagentStatus`, `SubagentWorkspaceMode`, `SubagentGuardrailConfig` 追加。`AgentTask`, `WorkerActivityEntry`, `ConductorAPI`, `PersistedState` 拡張 |
| `src/shared/usage.ts` | 修正 | `UsageSource` に `"subagent"` 追加、`UsageRecord` に `subagentId?: string \| null` 追加、タスク単位累計コスト集計ヘルパー追加 |
| `src/shared/i18n.ts` | 修正 | 並行サブエージェント関連の日本語／英語ラベル（ステータス、ピル、タイムアウト、予算警告、停止確認）追加 |
| `src/main/local-mcp-server.ts` | 修正 | `/mcp/worker` エンドポイント分離、`workerSubagentMCPTools()` 定義追加、短命トークン＋`(taskId, generation, depth=0)` 認証コンテキスト追加 |
| `src/main/cli-agent-runner.ts` | 修正 | `writeWorkerClaudeMcpConfig` / クリーンアップ追加、サブエージェント用軽量 `runAgyTurn` / `runClaudeTurn` 呼び出しサポート、AGY `stream-json` の `invoke_subagent` / `run_workflow` 観測ラベル改善 |
| `src/main/agy-acp-client.ts` | 修正 | 親 Worker 用 `AgyAcpClient("worker")` での複数並行セッション・`session/new` の per-session `mcpServers` 注入と `session/cancel` 信頼性強化（必要に応じて `--process-per-session` 対応） |
| `src/main/codex-client.ts` | 修正 | 親 Worker 用 `workerClient` への Worker MCP 接続対応、サブエージェント専用 MCP なし `subagentCodexClient` のオンデマンド起動 |
| `src/main/conductor-controller.ts` | 修正 | `SubagentManager` インスタンス統合、`start_worker` 時の親 Worker MCP 配線、`buildWorkerDeveloperInstructions` へ自律並列化プロトコル追加、`stopTaskWorker` / `deleteTask` / `sendToTaskWorker` / `shutdown` での連鎖キャンセル、`get_task_detail` への `subagents` サマリー組み込み |
| `src/main/git-worktree.ts` | 修正 | （Phase 2）一時子 Worktree の作成・マージ/スカッシュ・コンフリクト検出・親タスク削除時の一括クリーンアップ関数群を追加 |
| `src/main/state-store.ts` | 修正 | `mergeTasks` / `pickPreferredTask` で `subagents` 配列の整合マージ、永続化時のリングバッファ上限トリミング |
| `src/main/task-auto-resume.ts` | 修正 | シャットダウン・起動時に稼働中サブエージェントを `interrupted` 化し、再開プロンプトへ完了済みサブエージェント要約を注入 |
| `src/main/index.ts` & `src/preload/index.ts` | 修正 | `conductor:getSubagentDetail`, `conductor:cancelSubagent`, `conductor:subagentEvent` の IPC 登録・公開 |
| `src/main/remote-server.ts` | 修正 | `buildRemoteSnapshot` への超軽量 `subagents` 投影、`computeSnapshotPriorityKey` 更新、`GET /api/tasks/:id/subagents/:subId` 追加 |
| `src/renderer/lib/snapshot-reconcile.ts` | 修正 | `areAgentTasksEqual` に `areSubagentsEqual` を追加し不要再描画を防止 |
| `src/renderer/lib/activity-log.ts` | 修正 | `subagentId` / `subagentLabel` を考慮したフィルタ・グループ化ヘルパー追加 |
| `src/renderer/components/TaskSidebar.tsx` | 修正 | タスクカード増殖なしでコンパクトな「並行サブエージェント進捗ピル」を表示 |
| `src/renderer/components/TaskInspectorModal.tsx` | 修正 | 「並行サブエージェント」レーン UI、個別ログアコーディオン、個別停止ボタン、アクティビティフィルタ追加 |
| `src/renderer/components/SettingsModal.tsx` & `UsagePanel.tsx` | 修正 | （Phase 2/3）サブエージェント上限設定 UI・サブエージェント別コスト内訳表示 |

---

### 7.3 テスト・検証計画

Conductor 既存の Vitest スイート（`test/`）の慣習に従い、以下の自動テストを追加する。

1. **`test/subagent-manager.test.ts`（新規・ユニット）**
   - 同時並行数セマフォ（タスク上限 3・グローバル上限 6）と FIFO 昇格
   - `PathLeaseRegistry` による重複パス拒否（ネストディレクトリ・大文字小文字差含む）と完了後リース解放
   - ネスト深度 1 強制（`depth !== 0` / 無効トークン / 世代ズレでの拒否）
   - 個別タイムアウト・無通信タイムアウト時の `cancel()` 発火と部分結果返却
   - タスク予算 Soft Warning / Hard Cap の発火
   - 親停止・ステア中断・シャットダウン時の連鎖キャンセル
2. **`test/worker-mcp-server.test.ts`（新規・統合）**
   - `/mcp`（Orchestrator）と `/mcp/worker`（親 Worker）のトークン・ツール分離検証
   - `spawn_subagents` → `wait_subagents` → `get_subagent_status` → `cancel_subagent` の E2E モック検証
3. **`test/subagent-worktree.test.ts`（新規・Phase 2）**
   - 実一時 Git リポジトリを使った子 Worktree 作成、`squash` / `merge` 取り込み、コンフリクト検出・安全な abort、一括クリーンアップ
4. **`test/subagent-ui.test.tsx`（新規・UI）**
   - `TaskSidebar` でサブエージェント数が増えてもタスクカードが 1 枚のまま維持され、進捗ピルが正しく更新されること
   - `TaskInspectorModal` で並行サブエージェントカード、展開ログ、個別停止アクションが正しく動作すること
   - `snapshot-reconcile.ts` の `areAgentTasksEqual` がサブエージェント更新を検知し、未変更タスクは参照維持すること
5. **既存テストへの追従**
   - `test/ipc-parity.test.ts`: 新規 IPC チャネルの preload / main パリティ検証
   - `test/quit-and-auto-resume.test.ts`: サブエージェント稼働中のシャットダウン・再起動時の `interrupted` 遷移検証
   - `test/remote-server.test.tsx`: `buildRemoteSnapshot` の `subagents` 軽量投影と `GET /api/tasks/:id/subagents/:subId` 検証

---

## 8. 事前検証チェックリスト（未確認事項の明確化）

Phase 1 着手前に以下 3 点を短時間のスパイクで実機確認する。

1. **`agy acp` での並列ワーカーセッション挙動（未確認）**:
   - 単一 `agy acp` プロセスで 3〜5 セッション同時 `session/prompt` した際の安定性と、`--process-per-session` フラグ有無によるメモリ／並列性能差を実測する。
2. **`agy --print` の `--settings` 経由 MCP 注入可否（未確認）**:
   - `agy --help` 上で `--settings` の存在は確認済みだが、print モードでインライン JSON により `mcpServers` を動的に注入できるかは未確認。不可であれば予定通り `AgyAcpClient("worker")` を標準経路とする。
3. **Codex `app-server` での 2 インスタンス同時運用負荷（未確認）**:
   - 現行は `orchestratorClient` と `workerClient` の 2 インスタンスが常駐している。ここに `subagentCodexClient` をオンデマンド起動（一定アイドル時間後に自動終了）する方式でメモリ消費と初回起動レイテンシが許容範囲内か確認する。
