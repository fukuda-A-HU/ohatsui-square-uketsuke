# 画像受付＋Square決済フォーム（期間限定・パスワード付き）

[ohatsui-uketsuke](https://github.com/fukuda-A-HU/ohatsui-uketsuke) をもとに、Square でのカード決済を追加した版です。
キーホルダー／缶バッジ／ステッカーの画像をトリミングして登録し、その場で支払いまで済ませられます。

**Cloudflare Workers（D1・R2）で動きます。** 以前の GitHub Pages ＋ Google Apps Script 版（`gas/`）は、切り替え後しばらく予備として残しています。

- **公開期間**：2026-12-10 〜 2026-12-19 18:00（日本時間）— VketReal 2026 Winter（新宿）12/19 出展用
  - **事前受付**（〜12/19 10:00 開場まで）：クレジットカード払いのみ。メールアドレスか X アカウントのどちらかが必須。前日までに印刷して当日ブースで渡す
  - **当日受付**（10:00〜18:00）：カード・現金・BOOTH。連絡先は任意
- **入口パスワード**：Worker の秘密 `ACCESS_PASSWORD`
- **URL**：https://print-form.a-kun-xr.com/

## 支払い方法

| 方法 | 動き |
| --- | --- |
| クレジットカード | Square Web Payments SDK でカードをトークン化 → Worker が Square Payments API で決済 → 失敗したら画像を消す |
| 現金（会場） | 決済はせず「未収」として記録。完了画面の**受付番号**を会場で伝えて支払う（印刷アプリで Square に現金として記録） |
| BOOTH注文済み | BOOTH の注文番号を入力（決済なし） |

金額は `worker/config.js` の `PRICES` で決まります（ブラウザ側の金額は使いません）。

## 商品と画像

| 商品 | 画像 | 金額 |
| --- | --- | --- |
| キーホルダー | 表・裏の2枚 | `PRICES` の額 |
| ステッカー | 1〜`MAX_QUANTITY` 枚（枚数を選ぶ） | 1枚あたりの額 × 枚数 |
| 写真入れ替え（キーホルダーの写真入れ替え） | 1〜`MAX_QUANTITY` 枚（枚数を選ぶ） | 1枚あたりの額 × 枚数 |

フチあり／フチなしは**画像1枚ごと**に選びます（キーホルダーは表と裏で別々）。
枚数を選べる商品は `MULTI_PRODUCTS`、上限は `MAX_QUANTITY`（どちらも `worker/config.js`）。
記録は `orders.images`（JSON：`[{ id, label, mode }]`）と `orders.quantity`。`border_mode` には全体のまとめ（全部同じならその値、違えば「表：フチあり／裏：フチなし」）を入れます。

## BOOTH 受付モード（プリントキーホルダーだけ・お支払いは BOOTH のみ）

BOOTH の商品ページ（https://booth.pm/ja/items/8560048 【NFC機能付き！】プリントキーホルダー）で購入したお客さんが、注文番号と表裏 2 枚の画像を送る入稿フォームとして使う設定です。
カード決済・現金・クーポン・事前受付などのコードは消さず、`worker/config.js` の設定で無効にしています。

お客さんの流れ：BOOTH で購入 → 購入完了画面の「注文番号」を控える → フォームで表面・裏面の画像と注文番号を送る（フチあり／フチなしを選ぶ）。
スタッフは /admin の注文詳細の「BOOTH注文番号」で、BOOTH の注文と照合します。製作後は BOOTH から発送します。

`worker/config.js` の切り替え箇所：

| 設定 | BOOTH 受付 | イベント（元に戻すとき） |
| --- | --- | --- |
| `SALES_MODE` | `'booth'`（`currentPhase()` が `'booth'`。事前受付・カード必須の判定に入らない） | `'event'` |
| `ALLOWED_PAYMENT_METHODS` | `['booth']`（それ以外の支払い方法は送信を断る。Square の欄・SDK も出さない） | `['card', 'cash', 'booth', 'coupon']` |
| `HIDDEN_PRODUCTS` | キーホルダー以外すべて | `['缶バッジ']` |
| `OPEN_FROM` / `OPEN_UNTIL` | 開始は過去、終わりは `2099-12-31T23:59:59+09:00`（期限なし） | イベントの期間（`PREORDER_UNTIL` で事前受付と当日受付が切り替わる） |
| `EVENT_NAME` | `'BOOTH'`（新しい注文の「イベント」欄。既存の行は変わらない） | イベント名（例：`'新宿'`） |

- **受付を止めるとき**：`OPEN_UNTIL` を過去の日時にしてデプロイすると、受付終了ページ（closed.html）になります。
- **BOOTH の商品ページ**：`wrangler.jsonc` の vars `BOOTH_ITEM_URL_KEYHOLDER`。フォームの案内リンクに使います（空ならリンクを出さない）。
- **注文番号**：全角数字は半角に、前後の空白と先頭の `#` を除き、数字だけ（1〜20 桁）でなければ断ります。正規化した値を `booth_order` に保存します。
- 既存の注文・D1 のスキーマ・R2・印刷アプリ用 API・/admin・/yurukuru・返金や現金記録の処理は変わりません。
- 設定を変えたあとは `npm test` を通してからデプロイします（デプロイは GitHub Actions 経由）。

## 守り方

| 仕組み | 場所 | 効き方 |
| --- | --- | --- |
| パスワード入口 | `gate.html` → `POST /api {action:'page'}` | パスワードが合ったときだけ、サーバーがフォーム本体（`index.html`）を返す |
| パスワード照合 | `worker/index.js` | 送信・決済のたびにサーバーでも照合 |
| 公開期間 | `worker/config.js` の `OPEN_FROM` / `OPEN_UNTIL` | 期間外の送信・決済は拒否。期限後は `/` が終了ページ（`closed.html`）になる |
| 事前受付の制限 | `PREORDER_UNTIL` | この時刻までは、カード以外の支払いと、メール・X アカウントが両方空の送信を拒否 |
| 管理 API・Gmail 接続 | `ADMIN_PASSWORD` | 印刷アプリと `/gmail` だけが使う |
| クーポン | secret `COUPON_CODES`（カンマか改行区切り） | 合うコードを入れた注文は Square を通さず 0 円で記録（支払い方法「クーポン（無料）」）。未設定ならどのコードも通らない |

> このリポジトリは Public なので、`index.html` のソース自体は GitHub 上で読めます（秘密情報は入っていません）。
> Square のアクセストークンなどの秘密は Worker の secret にだけ置きます。

## ファイル構成

- `index.html` — 受付フォーム本体（商品選択・トリミング・支払い方法・送信）
- `gate.html` — パスワード入口
- `closed.html` — 期限後に出す終了ページ
- `worker/` — サーバー（`index.js` 受付・管理 API、`square.js` 決済、`mail.js` 受付完了メールと `/gmail`、`config.js` 期間・価格）
- `migrations/` — D1 の表（`orders` が注文の記録。`id` が印刷アプリの row）。**列を足したときは、デプロイの前に `npm run db:migrate`**（先にデプロイすると、注文は通るのに記録に失敗する）
- `gas/` — 以前の Google Apps Script 版（予備。福岡の記録はそちらのスプレッドシートに残っている）

## 印刷アプリ用の管理 API

`POST /api` に `{ action, adminPassword, ... }`。GAS 版と同じ形で返すので、印刷アプリは接続先の URL を変えるだけで使えます。

- `admin_list` … 受付一覧（このサーバーに来た注文だけ。福岡の注文は出ない）。支払い済みかは Square の受付番号（reference_id）で照合。
  注文ごとに `images`（印刷する順の `[{ fileId, label, mode }]`。`label` は「表」「裏」「1枚目」…、`mode` は「フチあり」「フチなし」）と `quantity` を返す。
  `frontId` / `backId` / `mode` は以前の印刷アプリ向けに残してある
- `admin_image` … `fileId`（R2 のキー。キーホルダーは `受付番号-F` / `受付番号-B`、枚数を選べる商品は `受付番号-1` `受付番号-2` …）の画像を base64 で返す
- `admin_payment` … 現金の受け取りを Square に記録（`row`・`receiptNo`・`paid: true`）
- `admin_refund` … Square の支払いを返金（残りの全額）

## 注文管理画面（/admin）

`https://print-form.a-kun-xr.com/admin/` で、注文の一覧・詳細・画像の確認と、返金・現金の受け取りの記録ができます。詳細では連絡先（メール・X・Discord）も出します（印刷アプリの「注文と印刷」画面から印刷まわりを除いたもの）。

- Cloudflare Access の内側に置きます（Zero Trust の Access アプリケーションで `print-form.a-kun-xr.com/admin` を守る）。Worker でも Access の JWT（`Cf-Access-Jwt-Assertion`）を確かめ、通らなければ 403 を返します。
- 入れる人は secret `ADMIN_EMAILS`（メールアドレスをカンマ区切り）で決めます。入れていない間は誰も入れません。変えたらすぐ効きます。

  ```
  npx wrangler secret put ADMIN_EMAILS
  ```

- `wrangler.jsonc` の vars `ACCESS_TEAM`（チーム名）と `ACCESS_AUD`（Access アプリケーションの AUD タグ）が JWT の確認に使われます。
- 手元の `wrangler dev` では、`.dev.vars` に `DEV_ADMIN_EMAIL=自分のアドレス` を書くと、localhost だけ Access なしで入れます（本番のホスト名では効きません）。
- 返金・現金の記録は、印刷アプリが使う `/api` の `admin_*`（`ADMIN_PASSWORD`）と同じ処理です。こちらの経路もそのまま残しています。

## セットアップ（Cloudflare）

1. D1 と R2 を作る：
   ```
   npx wrangler d1 create print-form          # 出てきた database_id を wrangler.jsonc に入れる
   npx wrangler r2 bucket create print-form-images
   npm run db:migrate
   ```
2. 秘密を入れる（値は本人が入力する）：
   ```
   cf workers secrets update ACCESS_PASSWORD --worker print-form      # 受付ページのパスワード
   cf workers secrets update ADMIN_PASSWORD --worker print-form       # 印刷アプリ・/gmail 用（受付ページとは別の値）
   cf workers secrets update SQUARE_ACCESS_TOKEN --worker print-form          # Square 本番のアクセストークン
   cf workers secrets update SQUARE_SANDBOX_ACCESS_TOKEN --worker print-form  # Square sandbox のアクセストークン（sandbox で試すときだけ）
   cf workers secrets update GMAIL_CLIENT_ID --worker print-form      # 下の「受付完了メール」
   cf workers secrets update GMAIL_CLIENT_SECRET --worker print-form
   cf workers secrets update COUPON_CODES --worker print-form         # クーポンコード（任意。消せばクーポンは使えなくなる）
   cf workers secrets update YURUKURU_PASSWORD --worker print-form    # ゆるくる工房さん向けページ（/yurukuru）。ADMIN_PASSWORD とは別の値
   ```
3. `npx wrangler deploy`

### 受付完了メール（Gmail）

Google Cloud で OAuth クライアントを作り、送信元にする Google アカウントをつなぎます。

1. Google Cloud コンソールでプロジェクトを作り、**Gmail API** を有効にする
2. OAuth 同意画面：外部、テストユーザーに送信元のアカウントを追加
   （「テスト」のままだとつないでから 7 日で切れるので、切れたら `/gmail` でつなぎ直す）
3. 認証情報 → OAuth クライアント ID（ウェブアプリケーション）。承認済みのリダイレクト URI に
   `https://print-form.a-kun-xr.com/gmail/callback`
4. クライアント ID とシークレットを `GMAIL_CLIENT_ID` / `GMAIL_CLIENT_SECRET` に入れる
5. `https://<ドメイン>/gmail` を開き、管理用パスワードを入れて「Gmail をつなぐ」→「見本を自分に送る」で確認
6. 差出人をつないだアカウントと別のアドレスにするときは、Gmail の設定「他のメールアドレスを追加」でそのアドレスを確認してから、`wrangler.jsonc` の `MAIL_FROM` に入れる（空ならつないだアカウントから送る）

つないでいないときはメールを送りません（注文は受け付けます）。

## ゆるくる工房さん向けの注文状況ページ（/yurukuru）

`https://print-form.a-kun-xr.com/yurukuru` で、むにゅっとキーホルダーと名刺入れの注文だけを見られます。受付期間外でも開けます。

- パスワードは secret `YURUKURU_PASSWORD` です。印刷アプリ用の `ADMIN_PASSWORD` とは別の値にしてください。
- 入れていない間は、ページを開いても「パスワードがまだ設定されていません」と出て、注文は見えません。
- 見せる項目：受付番号・受付日時・商品・お名前（ハンドルネーム）・メールアドレス・Xアカウント・Discordのユーザー名・備考・画像（参考画像を含む、保存もできる）
- 見せない項目：金額・支払いの記録（SquareのIDなど）

パスワードの入れ方（値は本人が入力する。ゆるくる工房さんには別の経路で伝える）：

```
cf workers secrets update YURUKURU_PASSWORD --worker print-form
```

入れたらすぐ効きます（デプロイし直す必要はありません）。変えるときも同じコマンドで、前のパスワードはその時点で使えなくなります。

### サンプル注文

画面確認用に、むにゅっとキーホルダーと名刺入れのサンプル注文を各3件入れられます。受付番号は `SAMPLE-` で始まり、イベントは「サンプル」です。印刷アプリの一覧には出ません。ページには「サンプル」の印が付きます。

入れる（画像を先に入れる）：

```
sh samples/put_images.sh --remote
npx wrangler d1 execute print-form --remote --file samples/insert.sql
```

消す（本物の注文は消えません）：

```
npx wrangler d1 execute print-form --remote --file samples/delete.sql
sh samples/put_images.sh --remote --delete
```

## 初回デプロイ（GitHub Pages からの切り替え）

1. secret を入れる（`cf workers secrets update 名前 --worker print-form`。Worker を名前で指定するので別の Worker に入らない）
2. Cloudflare DNS の `print-form` の CNAME（旧 GitHub Pages 向け）を消す
3. `npx wrangler deploy`（routes は `print-form.a-kun-xr.com`）
4. 印刷アプリの接続先は既定で `https://print-form.a-kun-xr.com/api`

### Square の本番と sandbox

`wrangler.jsonc` の `SQUARE_ENV`（`production` / `sandbox`）だけで切り替わります（アプリID・ロケーションID・API と決済画面の接続先・使うトークン）。
トークンは2つとも secret に入れておけば、切り替えのたびに入れ直す必要はありません。変えたら `npx wrangler deploy`。

## ローカルで試す

`.dev.vars`（コミットしない）に `ACCESS_PASSWORD` `ADMIN_PASSWORD` などを入れて：
```
npx wrangler d1 migrations apply print-form --local
npx wrangler dev
```
