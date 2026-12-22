// 受付の設定（GAS の コード.gs 冒頭と同じ内容）。秘密は wrangler secret put で入れる（README 参照）

// ───── BOOTH 受付モード（プリントキーホルダーだけ・お支払いは BOOTH のみ） ─────
// 'booth' … BOOTH で買ったお客さんが、注文番号と表裏の画像を送る入稿フォームにする（currentPhase() が 'booth'）
// 'event' … イベント（会場・事前受付）の受付。下の PREORDER_UNTIL で事前受付／当日受付が切り替わる
// 元に戻すとき：SALES_MODE = 'event'、ALLOWED_PAYMENT_METHODS = ['card','cash','booth','coupon']、
//   HIDDEN_PRODUCTS = ['缶バッジ']、OPEN_FROM / OPEN_UNTIL / EVENT_NAME をイベントのものに（README「BOOTH 受付モード」）
export const SALES_MODE = 'booth';

// 受け付ける支払い方法。ここに無い方法（BOOTH 払いの商品の 'booth_later' を含む）の送信は拒否する。
// カード決済などのコードは消さず、ここで無効にしているだけ。元に戻すときは ['card', 'cash', 'booth', 'coupon']
export const ALLOWED_PAYMENT_METHODS = ['booth'];

// 受付期間（日本時間）。この期間外の送信・決済はすべて拒否する
// BOOTH 受付：開始は過去、終わりは決めない。期限なし。止めるときは OPEN_UNTIL を過去の日時にする
// （前回のイベント：VketReal 2026 Winter（新宿住友ビル 三角広場）12/19（土）。OPEN_FROM 2026-12-10、PREORDER_UNTIL 2026-12-19 10:00、OPEN_UNTIL 2026-12-19 18:00）
export const OPEN_FROM = new Date('2026-12-10T00:00:00+09:00');
export const PREORDER_UNTIL = new Date('2026-12-19T10:00:00+09:00'); // イベント時：この時刻までは事前受付（カードのみ・連絡先必須）。BOOTH 受付では使わない
export const OPEN_UNTIL = new Date('2099-12-31T23:59:59+09:00');

// 受付完了メールに書く、事前受付分の受け取り方
export const PICKUP_NOTE = '12月19日（土）VketReal 2026 Winter（新宿住友ビル 三角広場）のブースで、受付番号をお伝えください。';

// いまのイベント名。記録の「イベント」に入れる（BOOTH 受付中は 'BOOTH'。前回のイベントは '新宿'）
export const EVENT_NAME = 'BOOTH';

// 価格（円・税込）。カード決済の金額はここで決まる
export const PRICES = {
  'キーホルダー': 1000,
  '缶バッジ': 500,
  'ステッカー': 200, // キーホルダーの表面と同じ 54×72mm の画像（裏面・NFCなし）。1枚あたり
  '写真入れ替え': 200, // キーホルダーの写真入れ替え用。ステッカーと同じ大きさ。1枚あたり
  'むにゅっとキーホルダー': 2000, // （ゆるくる工房）むにゅっとキーホルダー。画像1枚：1400×1100px（仕上がり 400×300dp＝1200×900px＋塗り足し上下左右 100px）
  '名刺入れ': 3000, // （ゆるくる工房）名刺入れ。印刷する画像はなく、参考画像だけを受け付ける
};

// フォームに出す商品名（PRICES のキーと違うものだけ）
export const PRODUCT_LABELS = {
  'むにゅっとキーホルダー': '（ゆるくる工房）むにゅっとキーホルダー',
  '名刺入れ': '（ゆるくる工房）名刺入れ',
};

// 画像1枚で、フチあり／フチなしを選ばない商品
export const NO_BORDER_PRODUCTS = ['缶バッジ', 'むにゅっとキーホルダー'];

// 当日受付（PREORDER_UNTIL 以降）だけで受け付ける商品。事前受付中はフォームに出さず、送られても拒否する
// ゆるくる工房さんの商品（むにゅっとキーホルダー・名刺入れ）は事前受付中は出さない
export const VENUE_ONLY_PRODUCTS = ['むにゅっとキーホルダー', '名刺入れ'];

// お支払いを BOOTH で受ける商品。フォームでは決済欄を出さず、Square も通さない（支払い方法「BOOTH（購入待ち）」）。
// 事前受付中も受け付ける。BOOTH の商品ページは wrangler.jsonc の vars BOOTH_ITEM_URL（空ならボタン・リンクを出さない）
export const BOOTH_PAY_PRODUCTS = ['むにゅっとキーホルダー', '名刺入れ'];

// BOOTH の商品ページを入れる wrangler.jsonc の vars の名前（商品ごとに別ページ）
export const BOOTH_ITEM_URL_VARS = {
  'むにゅっとキーホルダー': 'BOOTH_ITEM_URL', '名刺入れ': 'BOOTH_ITEM_URL_MEISHI', 'キーホルダー': 'BOOTH_ITEM_URL_KEYHOLDER',
};

/** BOOTH の商品ページ。https の URL だけ使う（ほかは空）。商品を省くとむにゅっとキーホルダーのページ */
export function boothItemUrl(env, productType = 'むにゅっとキーホルダー') {
  const name = BOOTH_ITEM_URL_VARS[productType];
  const u = String((name && env && env[name]) || '').trim();
  return /^https:\/\/[^\s"'<>]+$/.test(u) ? u : '';
}

// 参考画像（印刷には使わず、製作の参考にする画像）を送れる商品と、1回の注文で送れる枚数の上限
export const REFERENCE_IMAGE_PRODUCTS = ['むにゅっとキーホルダー', '名刺入れ'];
// 参考画像だけを受け付ける商品（切り抜く画像はなく、参考画像が1枚以上必要）
export const REFERENCE_ONLY_PRODUCTS = ['名刺入れ'];
export const MAX_REFERENCE_IMAGES = 5;

// ゆるくる工房さん向けの注文状況ページ（/yurukuru）で見せる商品。パスワードは secret YURUKURU_PASSWORD（ADMIN_PASSWORD とは別）
export const YURUKURU_PRODUCTS = ['むにゅっとキーホルダー', '名刺入れ'];

// 画面確認用のサンプル注文。受付番号をこの文字で始め、イベントを SAMPLE_EVENT にする。
// 印刷アプリの一覧（admin_list）には出さない。消し方は README「サンプル注文」
export const SAMPLE_RECEIPT_PREFIX = 'SAMPLE-';
export const SAMPLE_EVENT = 'サンプル';

// 枚数を選べる商品（価格は1枚あたり）と、1回の注文で選べる枚数の上限
export const MULTI_PRODUCTS = ['ステッカー', '写真入れ替え'];
export const MAX_QUANTITY = 6;

// 入口のパスワード（ACCESS_PASSWORD）を求めるか。false なら / で受付フォームをそのまま開く
// （印刷アプリ用の ADMIN_PASSWORD はこれとは別で、いつも必要）
export const REQUIRE_ACCESS_PASSWORD = false;

// 受付フォームで隠す商品。ここから消せばすぐ元に戻る（価格・印刷の処理はそのまま残してある）
// BOOTH 受付では、プリントキーホルダー以外をすべて隠す。イベントに戻すときは ['缶バッジ']
export const HIDDEN_PRODUCTS = ['缶バッジ', 'ステッカー', '写真入れ替え', 'むにゅっとキーホルダー', '名刺入れ'];

export const SQUARE_API_VERSION = '2025-01-23';

// 受付完了メールの差出人名（送信元アドレスは Gmail をつないだ Google アカウント）
export const MAIL_FROM_NAME = 'A-kun Factory';

// Square のアプリID・ロケーションID（公開してよい値）
export const SQUARE_IDS = {
  sandbox: { appId: 'sandbox-sq0idb-R3Qb5OIv_0R3NTBW6y-Krw', locationId: 'LQGKERFQBD4YD' },
  production: { appId: 'sq0idp-ufzNw4oixb1HQUKQ-cAzbA', locationId: 'LPHTTCPGJ9DKC' },
};

export const PAYMENT_LABELS = {
  card: 'カード（Square）', cash: '現金（会場払い・未収）', booth: 'BOOTH注文済み', coupon: 'クーポン（無料）',
  booth_later: 'BOOTH（購入待ち）',
};
export const PHASE_LABELS = { preorder: '事前受付', venue: '当日受付', booth: 'BOOTH受付' };

export const IMAGE_MAX_BYTES = 15 * 1024 * 1024; // 1枚あたりの上限
