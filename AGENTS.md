# AGENTS.md

## Git / GitHub アカウント規約（`goto-t-yuta` 固定）

本リポジトリ（`https://github.com/goto-t-yuta/conductor.git`）における **commit・push・PR 作成・コメント・レビュー・マージ・Secrets 更新などの Git / GitHub 操作は、必ず個人アカウント `goto-t-yuta` を使用する**。  
業務アカウント（`qLethon` / `goto-yuta@d-experts.com` 等）は使用しない。

他リポジトリ（業務リポジトリ等）への影響を防ぐため、**グローバルの `git config` や `gh auth switch`（デフォルト Active アカウント）は変更しない**こと。

### 1. ローカル `git config`（リポジトリ単位）

本リポジトリおよび配下の全 worktree で共有されるローカル `.git/config` に以下を設定して運用する（グローバル `~/.gitconfig` は変更しない）：

```bash
git config --local user.name "goto-t-yuta"
git config --local user.email "165879237+goto-t-yuta@users.noreply.github.com"
```

`git push` / `git fetch` 等の HTTPS 認証も、グローバルの `gh auth git-credential`（Active アカウント依存）をローカルで上書きし、`goto-t-yuta` のトークンを使うよう設定する：

```bash
git config --local --unset-all credential.https://github.com.helper 2>/dev/null || true
git config --local --add credential.https://github.com.helper ""
git config --local --add credential.https://github.com.helper '!f() { [ "$1" = get ] || exit 0; gh_bin="$(command -v gh || echo /opt/homebrew/bin/gh)"; tok="$(env -u GH_TOKEN -u GITHUB_TOKEN "$gh_bin" auth token --user goto-t-yuta 2>/dev/null)" || exit 1; [ -n "$tok" ] || exit 1; printf "username=goto-t-yuta\npassword=%s\n" "$tok"; }; f'
```

コミット前後の確認：

```bash
git config --get user.name
# -> goto-t-yuta
git config --get user.email
# -> 165879237+goto-t-yuta@users.noreply.github.com

# 直近コミットの Author / Committer 確認
git log -1 --format='%h %an <%ae> | %cn <%ce> | %s'
```

### 2. `gh` CLI 操作（PR 作成・マージ・Issue・Secrets 等）

グローバルの `gh auth status` で `qLethon` が Active のままでも他リポジトリを壊さないよう、**`gh` コマンドはコマンド単位で `GH_TOKEN` を明示指定して実行する**（`gh auth switch` で切り替えたまま放置しない）。

```bash
# 認証アカウント事前確認
GH_TOKEN="$(gh auth token --user goto-t-yuta)" gh api user --jq .login
# -> goto-t-yuta

# PR 作成の例
GH_TOKEN="$(gh auth token --user goto-t-yuta)" gh pr create --base main --head "$(git branch --show-current)" --title "..." --body "..."

# PR マージの例
GH_TOKEN="$(gh auth token --user goto-t-yuta)" gh pr merge <PR番号> --merge
```

複数の `gh` コマンドを連続実行する場合は、サブシェル内だけで `export` して親シェルやグローバル設定への波及を防ぐ：

```bash
(
  export GH_TOKEN="$(gh auth token --user goto-t-yuta)"
  gh api user --jq .login
  gh pr list
)
```

`scripts/setup-macos-signing.sh` 等で GitHub Secrets を操作する場合も、同様に `GH_TOKEN="$(gh auth token --user goto-t-yuta)"` を前置して実行する。

作業後にグローバルの Active アカウントが変更されていないことを確認する：

```bash
gh auth status
```

> **補足（Conductor の `per-task-pr` 自動 PR 作成機能）**:  
> `src/main/git-worktree.ts` の `runGh()` は環境変数 `GH_TOKEN` が未指定の場合、`gh` の Active アカウントを使用する。本リポジトリで PR 作成・操作を行う際は、上記の `GH_TOKEN` 明示コマンドを使用すること。

---

## 検証コマンド

コード変更時は必要に応じて以下を実行する（`package.json` 定義）：

- 型チェック: `pnpm typecheck`
- ユニットテスト: `pnpm test`
- 総合チェック（型・テスト・ビルド）: `pnpm check`
