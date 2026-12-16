<!-- sweeper（sinoda1114/ci-standard）が配布した骨格。自由に編集してよい（sweeper は無いときに置くだけで、以後は触らない） -->
# AGENTS.md — AI エージェント向けプロジェクト指示

Claude Code / Codex / Cursor 共通の入口です。運用ルールの詳細は作者のグローバル設定にあり、
ここには他ツールでも守れる最小限の要約と、このリポ固有の値だけを置きます。
このリポに既に `CLAUDE.md` や他の指示ファイルがある場合は、そちらを正とします（この骨格は後から自動で置かれたものです）。

## 運用ルール（要約）

- 既定ブランチ（`origin/HEAD`。多くは main）に直接 commit / push しない。`feat|fix|chore/<topic>` ブランチ → PR → squash マージ。
- ブランチは `git fetch origin` の後に既定ブランチ（`origin/HEAD`）起点で切る。並行作業は 1 エージェント = 1 worktree。
- 計画・設計・テスト・検証・レビューの進め方は作者のグローバル設定（pstack）に従う。他ツールでは、テストで振る舞いを固めてから実装し、push 前に差分のレビューを通す。
- CI がある場合は緑になってからマージする。デプロイがある場合は git 駆動（既定ブランチへのマージ = 本番）で、手動デプロイしない。
- タスクと PR の状態は GitHub（Issue / Project / `gh pr view`）を正とし、記憶で語らない。
- 検証は AI 自身が実行して PASS / FAIL を示す。ユーザーをテスターにしない。
- lockfile をコミットし、依存は lockfile どおりに入れる（`npm ci` / `pnpm install --frozen-lockfile` / `uv sync --frozen` 等）。秘密情報をログ・出力・コミットに出さない。

## このプロジェクト固有の値（TODO: 埋める）

| 項目 | 値 |
|---|---|
| 目的 | |
| 技術スタック | |
| デプロイ先 / 本番 URL | |
| タスク管理（Project 板） | |

# Chrome Web Store の運用

- このプロジェクトのストア更新では、既存の「AI Usage Monitor」を使用する。
- 正式な編集URLは https://chrome.google.com/webstore/devconsole/9bd5043d-f83c-4fe7-8ddf-80dda05ab1fe/ifioneilgbldbkbdhagahemiehhdfoin/edit 。ユーザーに管理画面を表示・案内するときは、このURLを使う。
- 正式な商品IDは `ifioneilgbldbkbdhagahemiehhdfoin` 。商品名だけで判断せず、商品IDを確認する。
- 更新は既存商品の「パッケージ」から「新しいパッケージをアップロード」でZIPを差し替え、審査へ送信する。
- ユーザーが別商品としての新規登録を明示しない限り、「New item／新しいアイテム」は使用しない。
- `omiljnmibhbfpmnijagaoffgbbhkaaac` は、このプロジェクトの更新先として使用しない。
- 掲載情報が空欄の場合は、入力を案内する前に正式な商品IDと一致しているか確認する。
- 詳細な申請メモは `STORE_LISTING.md` を参照する。
