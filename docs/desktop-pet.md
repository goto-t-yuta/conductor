# Conductor Desktop Pet (`native/desktop-pet` × Electron Main / MCP / Settings)

Conductor には macOS ネイティブ（Swift / AppKit + SwiftUI）の**ペット ＆ ドット絵ルームコンパニオン（`ConductorPet.app`）**が統合されており、`Conductor.app/Contents/Resources/ConductorPet.app`（開発時は `dist/ConductorPet.app`）として単一リポジトリ内でビルド・署名・起動連携されます。

ペットの自動起動は初期状態でオフです。「設定」→「ペット」で「Conductor 起動時に常駐」をオンにすると、その場でペットが起動し、次回以降も自動で起動します。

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
  - [`src/renderer/components/settings/DesktopPetSettingsPanel.tsx`](../src/renderer/components/settings/DesktopPetSettingsPanel.tsx): 設定モーダル内の「ペット」スタジオ UI（`⌘⇧D` で直接開閉）
  - [`scripts/build-pet.mjs`](../scripts/build-pet.mjs) / [`scripts/conductor-pet`](../scripts/conductor-pet): クロスプラットフォーム安全なビルドスクリプトと CLI ヘルパー

---

## 2. 正本データディレクトリ（FSEvents 即時ホットリロード）

```text
~/Library/Application Support/Conductor/conductor-data/desktop-pet/
├── preferences.json        # 表示モード・サイズ(2x-5x)・お散歩・速度・待機/作業中の動き・メニューバー自動退避・全スペース表示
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
- `customize_desktop_pet`（自然言語 `motion_prompt` / `room_prompt`、`room` パッチ、`character` 着せ替え・台詞、`install_sprites` / `clear_custom_sprites`）

### 動きを自然文で変更する

Conductor の「設定」→「ペット」→「動きの設定」で指示を入力し、解釈を確認して「保存」を押します。メインチャットでは同じ指示を `customize_desktop_pet` の `motion_prompt` に渡せます。

| 入力例 | 保存・反映される動作 |
| --- | --- |
| ゆっくり歩いて ／ 普通に歩いて ／ 速く歩いて | 散歩をオンにし、移動と歩行アニメの速さを変更 |
| 散歩をオフ ／ 散歩を再開して | 既存の散歩スイッチを切り替え。選んだ速度は保持 |
| 待機中にたまにジャンプ ／ 待機中はジャンプしないで | 待機ポーズで時折小さく跳ねる動作を設定・解除 |
| 作業中はじっとして ／ 作業中は普通に動いて | 作業時の自動移動と作業アニメを停止・再開。タスクの吹き出しと通知は引き続き表示 |
| 動きを元に戻して | 散歩オン・通常速度・従来の待機と作業の動きに復元 |

日本語と英語に対応しています。複数の指示は読点やカンマで区切ります。例えば `{"motion_prompt":"ゆっくり歩いて、待機中にたまにジャンプ、作業中はじっとして"}` の解釈は次のとおりです。

```json
{
  "motion_interpretation": {
    "patch": { "walkEnabled": true, "walkSpeed": "slow", "idleMotion": "occasional_jump", "workingMotion": "still" },
    "unsupported": []
  }
}
```

対応外の指示が混じると、その箇所を `unsupported` に返し、変更全体を見送ります。動作設定は既存の `preferences.json` に保存し、起動中のペットが再起動なしで読み込みます。追加項目のない旧設定は元の歩行オン・オフを引き継ぎます。

ターミナルまたはスクリプトからは `scripts/conductor-pet` CLI も利用できます：

```bash
./scripts/conductor-pet status --json
./scripts/conductor-pet set-room --theme cyberpunk --time night --weather rain --cat true --json
./scripts/conductor-pet set-character --hair-style short_bob --hair-color "#B89AF8" --outfit-style maid --accessories cat_ears,glasses --json
./scripts/conductor-pet say "タスク完了したよ！レビューよろしくね✨" --duration 6
```
