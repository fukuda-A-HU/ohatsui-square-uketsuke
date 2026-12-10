# 画像受付＋Square決済フォーム（期間限定・パスワード付き）

[ohatsui-uketsuke](https://github.com/fukuda-A-HU/ohatsui-uketsuke) をもとに、Square でのカード決済を追加した版です。
キーホルダー／缶バッジ／ステッカーの画像をトリミングして登録し、その場で支払いまで済ませられます。

- **公開期間**：2026-12-10 〜 2026-12-19 18:00（日本時間）— VketReal 2026 Winter（新宿）12/19 出展用
  - **事前受付**（〜12/19 10:00 開場まで）：クレジットカード払いのみ。メールアドレスか X アカウントのどちらかが必須。前日までに印刷して当日ブースで渡す
  - **当日受付**（10:00〜18:00）：カード・現金・BOOTH。連絡先は任意
- **入口パスワード**：GitHub Secrets の `PAGE_PASSWORD` と GAS の `ACCESS_PASSWORD`（同じ値）

## 支払い方法

| 方法 | 動き |
| --- | --- |
| クレジットカード | Square Web Payments SDK でカードをトークン化 → GAS が Square Payments API で決済 → 成功したら画像を保存 |
| 現金（会場） | 決済はせず「未収」として記録。完了画面の**受付番号**を会場で伝えて支払う |
| BOOTH注文済み | BOOTH の注文番号を入力（決済なし） |

金額は `gas/コード.gs` の `PRICES` で決まります（ブラウザ側の金額は使いません）。

## 守り方（何がどこで効いているか）

| 仕組み | 場所 | 効き方 |
| --- | --- | --- |
| パスワード入口 | `gate.html` + `scripts/build.mjs` | 公開ページは `index.html` を AES-GCM で暗号化したもの。パスワードを入れないと中身が表示されない |
| パスワード照合 | GAS `checkPassword_` | GAS 側でもパスワードを照合。合わない送信・決済は受け付けない |
| 公開期間 | GAS `OPEN_FROM` / `OPEN_UNTIL` | 期間外の送信・決済は GAS が拒否（ここが本命の締め切り） |
| 事前受付の制限 | GAS `PREORDER_UNTIL` | この時刻までは、カード以外の支払いと、メール・X アカウントが両方空の送信を GAS が拒否。ページ側も現金・BOOTH を隠す |
| 公開期間 | 入口ページ | 期限を過ぎると「受付終了」を表示 |
| 公開期間 | GitHub Actions の schedule | 12/19 18:05・18:30 JST にサイトを「受付終了」ページへ差し替え |

> このリポジトリは Public なので、`index.html` のソース自体は GitHub 上で読めます（秘密情報は入っていません）。
> Square のアクセストークンは GAS の Script Properties にだけ置き、リポジトリには入れません。

## ファイル構成

- `index.html` — 受付フォーム本体（商品選択・トリミング・支払い方法・送信）
- `gate.html` — パスワード入口のテンプレート（ビルド時に暗号化した本体が埋め込まれる）
- `closed.html` — 期限後に出す終了ページ
- `scripts/build.mjs` — `site/` を組み立てる（期間内は暗号化入口、期間外は終了ページ）
- `gas/コード.gs` — 受け取り＋Square決済の Google Apps Script（手順は `gas/README.md`）

## セットアップ

1. `gas/README.md` の手順で GAS をデプロイし、Script Properties に Square の情報とパスワードを入れる
2. 発行された `/exec` URL を `index.html` の `ENDPOINT_URL` に貼って main に push
3. GitHub Actions が `site/` をビルドして Pages に公開する

ローカル確認：`PAGE_PASSWORD=xxxx node scripts/build.mjs` で `site/` ができる。
