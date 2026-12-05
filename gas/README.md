# GAS（受け取り＋Square決済サーバー）

`index.html` から届く画像を Google Drive に保存し、カード払いなら Square で決済して、スプレッドシートに記録します。

## 1. Square の情報を用意する

<https://developer.squareup.com/apps> でアプリを開き、使う環境（Sandbox / Production）の値を控えます。

| 値 | 場所 | 公開してよいか |
| --- | --- | --- |
| Application ID | Credentials | ○（ブラウザに渡す） |
| Access token | Credentials | **×（GAS にだけ置く）** |
| Location ID | Locations | ○ |

Sandbox で試すときはテストカード `4111 1111 1111 1111`（有効期限は未来の日付、CVV `111`）が使えます。

## 2. GAS プロジェクトを作ってデプロイ

ブラウザだけでやる場合：

1. <https://script.google.com/> で新しいプロジェクトを作る
2. `コード.gs` の中身を貼り付ける。「プロジェクトの設定」で「appsscript.json をエディタで表示」をオンにし、`appsscript.json` も貼り付ける
3. 「プロジェクトの設定」→「スクリプト プロパティ」に次を追加する

   | プロパティ | 値 |
   | --- | --- |
   | `ACCESS_PASSWORD` | 入口と同じパスワード |
   | `SQUARE_ACCESS_TOKEN` | Access token |

   Sandbox の Application ID / Location ID は `コード.gs` の `SQUARE_IDS` に記入済み。
   本番にするときは `SQUARE_ENV` を `production` にして、`SQUARE_IDS.production` を埋める
   （または `SQUARE_APP_ID` / `SQUARE_LOCATION_ID` プロパティで上書き）。

4. エディタで `doGet` を1回実行して権限（Drive / スプレッドシート / 外部サービスへの接続）を承認する
5. 「デプロイ」→「新しいデプロイ」→ 種類「ウェブアプリ」、実行ユーザー「自分」、アクセス「全員」でデプロイ
6. 表示された `https://script.google.com/macros/s/…/exec` を `index.html` の `ENDPOINT_URL` に貼る

clasp を使う場合は、リポジトリのルートで `npx @google/clasp login` → `create --rootDir gas` → `push` → `deploy`（Script Properties は上の 3 と同じく画面から設定）。

## 本番に切り替える

Script Properties の `SQUARE_ENV` を `production` にし、`SQUARE_ACCESS_TOKEN` を本番の値に、`SQUARE_APP_ID` / `SQUARE_LOCATION_ID` プロパティに本番の ID を入れるだけです（再デプロイは不要）。ページ側は GAS から環境を受け取って、本番用の SDK を自動で読み込みます。

## 設定項目（`コード.gs` 冒頭）

- `OPEN_FROM` / `OPEN_UNTIL` … 受付期間（期間外は送信も決済も拒否）
- `PRICES` … 商品ごとの金額（円）
- `FOLDER_ID` / `SHEET_ID` … 空なら自動作成

## 記録されるもの

スプレッドシート列：日時 / 受付番号 / お名前 / BOOTH注文番号 / メール / 備考 / 表URL / 裏URL / フチ設定 / NFC URL / 商品タイプ / 支払い方法 / 金額 / Square決済ID / 決済ステータス / Squareレシート

現金払いは「未収」と記録されるので、会場で受付番号と照らし合わせて受け取ってください。
