// 受付の設定（GAS の コード.gs 冒頭と同じ内容）。秘密は wrangler secret put で入れる（README 参照）

// 受付期間（日本時間）。この期間外の送信・決済はすべて拒否する
// VketReal 2026 Winter（新宿住友ビル 三角広場）12/19（土）出展用。開場 10:00、ブースエリアは 18:00 まで
export const OPEN_FROM = new Date('2026-12-10T00:00:00+09:00');
export const PREORDER_UNTIL = new Date('2026-12-19T10:00:00+09:00'); // この時刻までは事前受付（カードのみ・連絡先必須）
export const OPEN_UNTIL = new Date('2026-12-19T18:00:00+09:00');

// 受付完了メールに書く、事前受付分の受け取り方
export const PICKUP_NOTE = '12月19日（土）VketReal 2026 Winter（新宿住友ビル 三角広場）のブースで、受付番号をお伝えください。';

// いまのイベント名。記録の「イベント」に入れる
export const EVENT_NAME = '新宿';

// 価格（円・税込）。カード決済の金額はここで決まる
export const PRICES = {
  'キーホルダー': 1000,
  '缶バッジ': 500,
  'ステッカー': 200, // キーホルダーの表面と同じ 54×72mm の画像（裏面・NFCなし）。1枚あたり
  '写真入れ替え': 200, // キーホルダーの写真入れ替え用。ステッカーと同じ大きさ。1枚あたり
  'むにゅっとキーホルダー': 2000, // （ゆるくる工房）むにゅっとキーホルダー。画像1枚：1400×1100px（仕上がり 400×300dp＝1200×900px＋塗り足し上下左右 100px）
};

// フォームに出す商品名（PRICES のキーと違うものだけ）
export const PRODUCT_LABELS = { 'むにゅっとキーホルダー': '（ゆるくる工房）むにゅっとキーホルダー' };

// 画像1枚で、フチあり／フチなしを選ばない商品
export const NO_BORDER_PRODUCTS = ['缶バッジ', 'むにゅっとキーホルダー'];

// 当日受付（PREORDER_UNTIL 以降）だけで受け付ける商品。事前受付中はフォームに出さず、送られても拒否する
export const VENUE_ONLY_PRODUCTS = [];

// お支払いを BOOTH で受ける商品。フォームでは決済欄を出さず、Square も通さない（支払い方法「BOOTH（購入待ち）」）。
// 事前受付中も受け付ける。BOOTH の商品ページは wrangler.jsonc の vars BOOTH_ITEM_URL（空ならボタン・リンクを出さない）
export const BOOTH_PAY_PRODUCTS = ['むにゅっとキーホルダー'];

/** BOOTH の商品ページ。https の URL だけ使う（ほかは空） */
export function boothItemUrl(env) {
  const u = String((env && env.BOOTH_ITEM_URL) || '').trim();
  return /^https:\/\/[^\s"'<>]+$/.test(u) ? u : '';
}

// 枚数を選べる商品（価格は1枚あたり）と、1回の注文で選べる枚数の上限
export const MULTI_PRODUCTS = ['ステッカー', '写真入れ替え'];
export const MAX_QUANTITY = 6;

// 入口のパスワード（ACCESS_PASSWORD）を求めるか。false なら / で受付フォームをそのまま開く
// （印刷アプリ用の ADMIN_PASSWORD はこれとは別で、いつも必要）
export const REQUIRE_ACCESS_PASSWORD = false;

// 受付フォームで隠す商品。ここから消せばすぐ元に戻る（価格・印刷の処理はそのまま残してある）
export const HIDDEN_PRODUCTS = ['缶バッジ'];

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
export const PHASE_LABELS = { preorder: '事前受付', venue: '当日受付' };

export const IMAGE_MAX_BYTES = 15 * 1024 * 1024; // 1枚あたりの上限
