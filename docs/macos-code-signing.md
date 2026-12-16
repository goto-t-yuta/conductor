# macOS コード署名ガイド（自己署名証明書による TCC 権限維持）

Conductor.app は macOS の TCC 権限（フルディスクアクセス、書類フォルダ、マイク等）を使用します。アドホック署名（`Signature=adhoc`）のままビルド・自動アップデートを行うと、バイナリ更新ごとに `cdhash` が変わり macOS が権限を失効させます。

一定の自己署名コード署名証明書（デフォルト: `Conductor Local Signing`、10 年有効・Code Signing EKU 付き）でローカルビルドおよび GitHub Actions（CD）を毎回署名することで、Designated Requirement が次のように固定され、アップデート後も権限が維持されます。

```text
designated => identifier "com.conductor.app" and certificate root = H"<40-hex-sha1>"
```

---

## 1. クイックセットアップ（推奨）

### 1) 証明書作成・キーチェーン登録・`.p12` 生成

```bash
pnpm signing:setup
```

以下をべき等に実行します（既存の証明書がある場合は再生成せず再利用します）：

- `~/.config/conductor/signing/conductor-local-signing.{p12,pass,crt}` を生成（RSA 2048 / SHA-256 / 有効期限 3650 日 / `keyUsage=critical,digitalSignature` / `extendedKeyUsage=critical,codeSigning`、権限 `0600`）
- `~/Library/Keychains/login.keychain-db` へインポート
- 証明書 SHA-1・期待される Designated Requirement・GitHub Secrets 登録コマンドを表示

別の証明書名を使いたい場合（例: `Conductor Local Dev`）：

```bash
CONDUCTOR_CODESIGN_IDENTITY="Conductor Local Dev" pnpm signing:setup
```

`.p12` のコピーを任意の場所へ書き出す場合：

```bash
bash scripts/setup-macos-signing.sh --export-p12 ~/Desktop/conductor-signing.p12
```

### 2) キーチェーンの信頼設定（任意）

ローカル・CI ともに未信頼の自己署名証明書でも署名自体はヘッドレスで完了しますが、Keychain Access 上でも「常に信頼」にしたい場合は次を実行します（macOS の Touch ID / パスワード確認ダイアログが開きます）：

```bash
pnpm signing:trust
```

### 3) GitHub Actions Secrets への登録

現在の証明書から Secrets 登録コマンドを表示：

```bash
pnpm signing:github-secrets
```

リポジトリ管理者権限のある `gh` アカウント（`gh auth status` で確認）で以下を実行します：

```bash
base64 -i ~/.config/conductor/signing/conductor-local-signing.p12 | tr -d '\r\n ' | gh secret set MACOS_CERT_P12_BASE64
gh secret set MACOS_CERT_PASSWORD < ~/.config/conductor/signing/conductor-local-signing.pass
```

自動アップロードを使う場合：

```bash
bash scripts/setup-macos-signing.sh --apply-github-secrets
```

### 4) 状態確認

ローカル証明書、キーチェーン、GitHub Secrets、および `/Applications/Conductor.app` の署名状態を一括確認できます：

```bash
pnpm signing:status
```

---

## 2. ローカルビルドの自動署名フロー

`electron-builder.yml` の `mac.sign: ./scripts/mac-sign.mjs` が [`scripts/mac-sign.mjs`](../scripts/mac-sign.mjs) を呼び出し、次の優先順で署名証明書を自動検出します：

1. **明示キーチェーン**（`opts.keychain` / `CSC_KEYCHAIN` — CI の一時キーチェーン等）
2. **ローカル永続 `.p12`**（`~/.config/conductor/signing/conductor-local-signing.p12`、または `CONDUCTOR_SIGNING_P12_PATH`）
   - 一時キーチェーンをメモリ上でアンロックして署名するため、ローカルビルド時に macOS キーチェーンのパスワード確認ポップアップが出ません。
3. **ログインキーチェーン**（`security find-identity -p codesigning`）
   - 信頼済み `Developer ID Application:` → `Conductor Local Signing` → `Conductor Local Dev` の順で自動選択します。
   - 無関係な他アプリの自己署名証明書は選択しません。
4. **フォールバック**
   - 該当証明書が無い場合は `Identifier=com.conductor.app` 付きのアドホック署名（`-`）へフォールバックし、ローカルビルドを失敗させません（明示的に証明書を必須にする場合は `CONDUCTOR_REQUIRE_CERT_SIGNING=true` を指定）。

環境変数による制御：

| 環境変数 | 用途 |
| --- | --- |
| `CONDUCTOR_CODESIGN_IDENTITY` / `CSC_NAME` | 署名する証明書名を指定（`"-"` 指定で強制アドホック署名） |
| `CONDUCTOR_SIGNING_P12_PATH` / `CONDUCTOR_SIGNING_P12_PASSWORD` | 任意の `.p12` とパスワードを指定 |
| `CSC_KEYCHAIN` | 事前にインポート済みの一時キーチェーンパスを指定 |
| `CONDUCTOR_REQUIRE_CERT_SIGNING=true` | 証明書が見つからない場合にフォールバックせず失敗させる |
| `CONDUCTOR_CODESIGN_TIMESTAMP=true` | Apple タイムスタンプサーバー（RFC 3161）を明示有効化 |

---

## 3. GitHub Actions（CD）の署名フロー

[`.github/workflows/release.yml`](../.github/workflows/release.yml) の `Build (macos)` ジョブは以下の手順で動作します：

1. **macOS 専用シークレット解決**（Windows / Linux ジョブには一切渡さない）
   - 推奨: `MACOS_CERT_P12_BASE64` + `MACOS_CERT_PASSWORD`（任意で `MACOS_CERT_IDENTITY`）
   - 後方互換フォールバック: `CSC_LINK` + `CSC_KEY_PASSWORD`
2. **一時キーチェーンの生成と `.p12` インポート**
   - Secrets が設定されている場合、`${RUNNER_TEMP}/conductor-macos-signing.keychain-db` をランダムパスワードで作成し、`.p12` をインポートして `security set-key-partition-list -S apple-tool:,apple:,codesign:` を設定します。
   - インポート直後に一時 `.p12` ファイルを削除し、`CSC_KEYCHAIN` と `CONDUCTOR_REQUIRE_CERT_SIGNING=true` を設定します。
   - Secrets が未設定（フォーク等）の場合は一時キーチェーンを作成せず `CSC_IDENTITY_AUTO_DISCOVERY=false` とし、従来どおりアドホック署名へフォールバックします。
3. **ビルド・署名後の厳格検証**
   - `Conductor.app` の `Identifier=com.conductor.app`、バインド済み `Info.plist`、非アドホック署名（`Authority=` あり）、`cdhash` 非依存の Designated Requirement、および同梱 `Contents/Resources/ConductorPet.app`（`Identifier=com.conductor.app.pet`）の署名を検証し、`codesign --verify --deep --strict --verbose=2` を実行します。
4. **クリーンアップ**
   - `if: always() && matrix.platform == 'macos'` ステップで一時キーチェーンを検索リストから除外し削除します。

---

## 4. 手動検証コマンド

ビルド済みアプリや `/Applications/Conductor.app` の署名と TCC 判定用 Designated Requirement を確認するコマンド：

```bash
codesign -dv --verbose=4 /Applications/Conductor.app
codesign -d -r- /Applications/Conductor.app
codesign --verify --deep --strict --verbose=2 /Applications/Conductor.app
```

アップデート前後で `designated => identifier "com.conductor.app" and certificate root = H"..."` が一致していれば、macOS TCC の権限は維持されます。

> **注意**: アドホック署名版から証明書署名版へ**初回のみ**入れ替える際は、Designated Requirement が `cdhash` から `certificate root` へ切り替わるため、その 1 回だけシステム設定の TCC 権限を再付与する必要があります。それ以降の同一証明書アップデートでは権限が維持されます。
