# Privacy Policy for AI Usage Monitor

AI Usage Monitor is a Chrome extension that displays usage information from Cursor, Codex, and Claude in a browser popup.

## Information handled by this extension

This extension reads usage metrics from the supported services' usage pages and usage JSON responses in your logged-in session. Claude weekly and Fable usage is requested by the background service worker without opening a usage page; other metrics may be read from their pages.

- Cursor usage / spending pages
- ChatGPT Codex usage overview page
- Claude usage and billing settings pages, the same-origin `/api/organizations` list (organization ID and name, used to choose the organization), and the `/api/organizations/.../usage` response when available
- Devin organization usage settings page (`app.devin.ai/org/{slug}/settings/usage`), when configured in extension settings

The extension may process the following information locally:

- Usage metrics from those pages or same-origin usage responses
- Reset times
- Remaining credit or usage limit information
- Included session credit balances and expiry dates, usage credit balances, monthly spending, and monthly API credit grant amounts and next grant dates when displayed
- Page URL and page title, for diagnostic and display purposes

## Local storage

The extracted information is stored only in the user's Chrome browser using Chrome local storage.

The extension also stores local preferences only in the browser, including popup display order, which providers are shown, whether automatic refresh is paused, the automatic refresh interval (in minutes), UI language choice, your Devin organization slug when you enable Devin collection, and the Claude organization ID you choose when you belong to several Claude organizations.

## No external transmission

AI Usage Monitor does not send collected information to any external server.

The extension does not:

- Sell user data
- Share user data with third parties
- Use user data for advertising
- Use user data for analytics
- Collect passwords
- Collect authentication tokens
- Collect payment information

## Purpose of data usage

The information is used only to display AI service usage metrics inside the extension popup.

## Contact

For questions about this privacy policy, please contact the developer through the GitHub repository:

https://github.com/sinoda1114/AI-Usage-Monitor

For support, bug reports, or feature requests, please use GitHub Issues:

https://github.com/sinoda1114/AI-Usage-Monitor/issues

---

# AI Usage Monitor プライバシーポリシー

AI Usage Monitor は、Cursor・Codex・Claude の使用量情報を Chrome のポップアップに表示するための拡張機能です。

## この拡張が扱う情報

この拡張は、対応サービスの使用量画面やログイン済みセッションの使用量 JSON から情報を読み取ります。Claude の週間使用率と Fable は、使用量ページを開かず拡張のバックグラウンドから取得します。その他の項目は画面から読み取る場合があります。

- Cursor の使用量 / spending ページ
- ChatGPT Codex の使用状況の概要ページ
- Claude の使用量・請求の設定ページ、組織を選ぶための同一オリジンの `/api/organizations` 一覧（組織 ID と組織名）、取得できる場合は `/api/organizations/.../usage` レスポンス
- Devin の組織ごとの使用量ページ（`app.devin.ai/org/{スラッグ}/settings/usage`。拡張の設定で組織スラッグを指定した場合）

この拡張は、以下の情報をブラウザ内で処理する場合があります。

- 使用量メトリクス（ページ表示または同一オリジンの使用量レスポンス）
- リセット時刻
- 残りクレジットや使用制限に関する情報
- 画面に表示される付属セッションクレジットの残高・有効期限、使用クレジットの残高、月間支出、月間APIクレジット付与額・次回付与日
- 診断・表示目的のページ URL とページタイトル

## 保存先

取得した情報は、Chrome ブラウザ内のローカルストレージにのみ保存されます。

ポップアップの表示順・表示するプロバイダー・自動更新の一時停止状態・自動更新の間隔（分）・表示言語・Devin を使う場合の組織スラッグ・複数の Claude 組織に所属する場合に選んだ組織 ID などの設定も、同様にブラウザ内にだけ保存されます。

## 外部送信について

AI Usage Monitor は、取得した情報を外部サーバーへ送信しません。

この拡張は、以下を行いません。

- ユーザーデータの販売
- 第三者への提供
- 広告利用
- 分析利用
- パスワードの取得
- 認証トークンの取得
- 支払い情報の取得

## 利用目的

取得した情報は、拡張機能のポップアップ内に AI サービスの使用量を表示する目的にのみ使用します。

## お問い合わせ

プライバシーポリシーに関するお問い合わせは、以下の GitHub リポジトリからお願いします。

https://github.com/sinoda1114/AI-Usage-Monitor

サポート、不具合報告、機能要望は、GitHub Issues からお願いします。

https://github.com/sinoda1114/AI-Usage-Monitor/issues
