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

   Sandbox / 本番の Application ID・Location ID は `コード.gs` の `SQUARE_IDS` に記入済み
   （`SQUARE_APP_ID` / `SQUARE_LOCATION_ID` プロパティで上書きも可）。

4. エディタで `doGet` を1回実行して権限（Drive / スプレッドシート / 外部サービスへの接続）を承認する
5. 「デプロイ」→「新しいデプロイ」→ 種類「ウェブアプリ」、実行ユーザー「自分」、アクセス「全員」でデプロイ
6. 表示された `https://script.google.com/macros/s/…/exec` を `index.html` の `ENDPOINT_URL` に貼る

clasp を使う場合は、リポジトリのルートで `npx @google/clasp login` → `create --rootDir gas` → `push` → `deploy`（Script Properties は上の 3 と同じく画面から設定）。

## 本番に切り替える

Script Properties の `SQUARE_ENV` を `production` にし、`SQUARE_ACCESS_TOKEN` を本番の値に差し替えます。デプロイ済みのバージョンに本番 ID が入っていない場合は、`SQUARE_APP_ID` / `SQUARE_LOCATION_ID` プロパティにも本番の ID を入れてください（これなら再デプロイ不要）。ページ側は GAS から環境を受け取って、本番用の SDK を自動で読み込みます。

## 設定項目（`コード.gs` 冒頭）

- `OPEN_FROM` / `OPEN_UNTIL` … 受付期間（期間外は送信も決済も拒否）
- `PREORDER_UNTIL` … この時刻までは事前受付（カード払いのみ、メールアドレスか X アカウントのどちらかが必須）
- `PICKUP_NOTE` … 事前受付の受付完了メールに書く、受け取り方
- `EVENT_NAME` … いまのイベント名（例 `新宿`）。記録は全イベントで1つのスプレッドシート「画像受付_Square決済ログ」（ID は Script Properties の `LOG_SHEET_ID`。無ければ同じ名前のシートを探す）にまとめ、「イベント」列にこの名前を入れる。印刷アプリの一覧（`admin_list`）はイベントで絞り込まず全件を返す（各行の `event` でどのイベントか分かる）。画像も1つのフォルダ「画像受付_Square決済」に保存する（以前のイベント別フォルダ `LEGACY_EVENT_SUFFIXES` の画像も印刷アプリから読める）
- `PRICES` … 商品ごとの金額（円）。キーホルダー 1000 / 缶バッジ 500 / ステッカー 200。ステッカーはキーホルダーの表面と同じ 54×72mm の画像1枚で、フチあり・なしを選べる（裏面・NFC URL はなし）
- `FOLDER_ID` / `SHEET_ID` … 空なら自動作成

## 記録されるもの

スプレッドシート列：イベント / 日時 / 受付番号 / お名前 / BOOTH注文番号 / メール / 備考 / 表URL / 裏URL / フチ設定 / NFC URL / 商品タイプ / 支払い方法 / 金額 / Square決済ID / 決済ステータス / Squareレシート / Xアカウント / 受付区分

列は見出しの名前で探して書き込みます。見出しに無い列（古いシートの「Xアカウント」「受付区分」など）は右端に足します。
Xアカウントは `@ユーザー名` にそろえて記録します（`akun`、`https://x.com/akun` などの入力も受け付けます）。受付区分は「事前受付」か「当日受付」です。

現金払いは「未収」と記録されるので、会場で受付番号と照らし合わせて受け取ってください。

## ARキャラとの連携（任意）

キーホルダーの注文で「ARキャラ（任意）」を選ぶと、注文が済んだあとにこの GAS が [keychain-ar](https://github.com/fukuda-A-HU/keychain-ar)（非公開）の GAS にキーホルダーを登録し、その返事の URL（`…/keychain-ar/?u=ユーザーID`）を「NFC URL」に記録します。登録に失敗しても注文は成功のままで、「AR連携」列に理由が残ります。

1. keychain-ar 側の GAS をデプロイし、その Script Properties に `LINK_SECRET`（長い乱数）を入れる
2. この GAS の Script Properties に `AR_LINK_URL`（keychain-ar の `/exec`）と `AR_LINK_SECRET`（`LINK_SECRET` と同じ値）を入れる
3. `index.html` 冒頭の `AR_API_URL`（keychain-ar の `/exec`）と `AR_APP_URL`（keychain-ar のページ、末尾 `/`）を入れる。どちらかが空のあいだは、フォームに ARキャラ欄は出ない

ARキャラを選んだ注文だけ、スプレッドシートに「ARユーザーID」「ARキャラ」「AR連携」列が足されます。

## 印刷アプリとの連携（管理 API）

[photo-layout-web-print](https://github.com/fukuda-A-HU/photo-layout-web-print) の Android アプリ `qx20_print_app` が、受付一覧と画像を取り、SELPHY QX20 で印刷したら記録用スプレッドシートの「印刷状況」列に書き戻します。

1. Script Properties に `ADMIN_PASSWORD` を追加する（受付ページの `ACCESS_PASSWORD` とは別の値）
2. 「デプロイ」→「デプロイを管理」→ 既存のデプロイを編集 →「バージョン：新バージョン」でデプロイする（`/exec` の URL は変わらない）
3. アプリの設定に `/exec` の URL と `ADMIN_PASSWORD` を入れる

管理 API は受付期間に関係なく使えます。`ADMIN_PASSWORD` が未設定なら、すべて拒否します。

| action | 入力 | 返すもの |
| --- | --- | --- |
| `admin_list` | — | 受付一覧（行番号、受付番号、お名前、備考、商品タイプ、フチ設定、支払い、表・裏の Drive ファイル ID、印刷状況、`nfcUrl`＝NFC タグに書く URL（無ければ空）、`xAccount`、`phase`＝受付区分）。メールアドレスと決済 ID は返さない。`xAccount` と `phase` は新宿から足した項目で、古い記録では空。各行の `paid`（支払い済みか）は Square の支払いを受付番号（`reference_id`）で照合して決める（完了して全額返金されていないもの。BOOTH は常に `true`）。Square を確認できないときは `paid: null`、`squareOk: false`、`squareError` に理由。シートの「決済ステータス」は使わない |
| `admin_image` | `fileId` | 画像の base64。受付フォルダの中のファイルだけ |
| `admin_mark` | `row`, `receiptNo`, `text` | 「印刷状況」列に書き込む。受付番号が行と一致しないときは書かない |
| `admin_payment` | `row`, `receiptNo`, `paid: true` | 会場払い（現金）の受け取りを Square に記録する（`source_id: CASH`、`reference_id` は受付番号、冪等キーは受付番号から作るので二重記録しない）。シートには書かない。すでに Square に支払いがあれば記録しない。取り消しは `admin_refund`（または Square のダッシュボードで返金）|
| `admin_refund` | `row`, `receiptNo` | 注文の Square の支払い（カード・現金）を、残りの全額で返金する（RefundPayment。冪等キーは支払い ID から作るので二重に返金しない）。返金すると一覧で未収になる。返金した現金の注文は「現金を受け取った」で記録し直せる |

どれも `{"action": "...", "adminPassword": "..."}` を POST します。「印刷状況」列は、初めて使ったときに見出しを足します。

## 自動デプロイ（GitHub Actions）

`main` に `gas/` 配下の変更を push すると、GitHub Actions（`.github/workflows/deploy-gas.yml`）が clasp で既存のデプロイを新しいバージョンに差し替えます。`/exec` の URL は変わりません。Actions タブの「Deploy GAS」から手動で実行することもできます。

リポジトリの Secrets に次の 3 つを登録しておきます。

- `CLASPRC_JSON` … clasp の認証ファイル（`.clasprc.json`）の中身
- `GAS_SCRIPT_ID` … Apps Script のスクリプト ID
- `GAS_DEPLOYMENT_ID` … 更新する Web アプリのデプロイ ID

安全のため、次のように動きます。

- 今のデプロイの `appsscript.json`（スコープ・Web アプリの設定・ランタイム）と、今回の `gas/appsscript.json` が違うときは、何も送らずに止まります。エディタで承認し、手動でデプロイしてください
- 新しいバージョンを出したあとに `/exec` の疎通確認（`status` が `ok`）が通らなければ、直前のバージョンに自動で戻します。ジョブは失敗のままなので、ログを確認してください
