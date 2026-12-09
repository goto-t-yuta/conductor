# Conductor Desktop Pet (`native/desktop-pet` × Electron Main / MCP / Settings)

Conductor には macOS ネイティブ（Swift / AppKit + SwiftUI）の**デスクトップペット ＆ ドット絵ルームコンパニオン（`ConductorPet.app`）**が統合されており、`Conductor.app/Contents/Resources/ConductorPet.app`（開発時は `dist/ConductorPet.app`）として単一リポジトリ内でビルド・署名・起動連携されます。

---

## 1. アーキテクチャとディレクトリ構成

- **ネイティブ描画・ウィンドウエンジン**: [`native/desktop-pet/`](../native/desktop-pet/)
  - `Sources/ConductorPetCore`: `state.json` 軽量読み取り、FSEvents ホットリロード監視、自然言語ルームプロンプト解析、ドット絵パレット置換・髪型/衣装/アクセサリ合成、つまみ上げ＆重力着地物理エンジン
  - `Sources/ConductorPetApp`: 3表示モード（フル壁紙ルーム / ガジェットルーム / 前面モード）、Finder アイコンを妨げない透過ヒット枠、デスクトップ遮蔽検知＆メニューバー自動移動ステージ、サマリーポップオーバー、ネイティブ模様替えウィンドウ
  - `Tests/ConductorPetCoreTests`: Swift 単体テストスイート（`pnpm test:pet`）
- **Conductor 本体連携**:
  - [`src/shared/desktop-pet.ts`](../src/shared/desktop-pet.ts): 共通型・バリデーション・プロンプトパーサー・プリセット定義
  - [`src/main/desktop-pet-manager.ts`](../src/main/desktop-pet-manager.ts): プロセス起動/終了ライフサイクル管理、`preferences.json` / `room_config.json` / `character_config.json` / `custom_sprites/` のアトミック更新と監視
  - [`src/main/controller/desktop-pet-ops.ts`](../src/main/controller/desktop-pet-ops.ts): Orchestrator MCP ツール（`get_desktop_pet_status`, `control_desktop_pet`, `customize_desktop_pet`）
  - [`src/renderer/components/settings/DesktopPetSettingsPanel.tsx`](../src/renderer/components/settings/DesktopPetSettingsPanel.tsx): 設定モーダル内の「デスクトップペット」スタジオ UI（`⌘⇧D` で直接開閉）
  - [`scripts/build-pet.mjs`](../scripts/build-pet.mjs) / [`scripts/conductor-pet`](../scripts/conductor-pet): クロスプラットフォーム安全なビルドスクリプトと CLI ヘルパー

---

## 2. 正本データディレクトリ（FSEvents 即時ホットリロード）

```text
~/Library/Application Support/Conductor/conductor-data/desktop-pet/
├── preferences.json        # 表示モード・サイズ(2x-5x)・お散歩・メニューバー自動退避・全スペース表示
├── room_config.json        # 部屋のテーマ・時間帯・天候・照明・家具・カスタム配色・カスタム背景PNGパス
├── character_config.json   # 名前・髪型・髪色・目の色・衣装・リボン色・アクセサリ・カスタムセリフ
├── custom_sprites/         # 差し替えドット絵PNG配置ディレクトリ（最優先で描画）
├── status.json             # ConductorPet.app が自動出力する稼働状態・PID・ホットリロード履歴
└── command.json            # 即時アクション用ワンショットIPCファイル（実行後自動削除）
```

環境変数オーバーライド：
- `CONDUCTOR_PET_DIR`: 指定時はそのディレクトリを `desktop-pet/` ルートとして使用
- `CONDUCTOR_DATA_DIR`: `CONDUCTOR_PET_DIR` 未指定時、`$CONDUCTOR_DATA_DIR/desktop-pet/` を使用

---

## 3. エージェント向け MCP ツール & CLI

Conductor のメインチャット（Orchestrator）から以下の MCP ツールで直接操作・ホットリロード編集できます：

- `get_desktop_pet_status` / `get_settings(section: "desktop_pet")`
- `control_desktop_pet`（`start` / `stop` / `restart` / `reload` / `say` / `update_preferences` / `open_popover` / `open_room_customizer` / `capture_snapshot`）
- `customize_desktop_pet`（自然言語 `room_prompt`、`room` パッチ、`character` 着せ替え、`install_sprites` / `clear_custom_sprites`）

ターミナルまたはスクリプトからは `scripts/conductor-pet` CLI も利用できます：

```bash
./scripts/conductor-pet status --json
./scripts/conductor-pet set-room --theme cyberpunk --time night --weather rain --cat true --json
./scripts/conductor-pet set-character --hair-style short_bob --hair-color "#B89AF8" --outfit-style maid --accessories cat_ears,glasses --json
./scripts/conductor-pet say "タスク完了したよ！レビューよろしくね✨" --duration 6
```
