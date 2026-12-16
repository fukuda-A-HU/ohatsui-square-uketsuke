-- 受付フォーム（Cloudflare 版）の記録。1行 = 1注文。id が印刷アプリの row になる
CREATE TABLE orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,            -- ISO8601（UTC）
  event TEXT NOT NULL DEFAULT '',
  receipt_no TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL DEFAULT '',
  booth_order TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  note TEXT NOT NULL DEFAULT '',
  front_id TEXT NOT NULL DEFAULT '',   -- R2 のキー（= 印刷アプリに渡す fileId）
  back_id TEXT NOT NULL DEFAULT '',
  border_mode TEXT NOT NULL DEFAULT '',
  nfc_url TEXT NOT NULL DEFAULT '',
  product_type TEXT NOT NULL DEFAULT '',
  payment_method TEXT NOT NULL DEFAULT '',   -- 表示用ラベル（カード（Square） など）
  amount INTEGER,
  square_payment_id TEXT NOT NULL DEFAULT '',
  payment_status TEXT NOT NULL DEFAULT '',
  square_receipt TEXT NOT NULL DEFAULT '',
  x_account TEXT NOT NULL DEFAULT '',
  phase TEXT NOT NULL DEFAULT '',
  ar_user_id TEXT NOT NULL DEFAULT '',
  ar_character TEXT NOT NULL DEFAULT '',
  ar_status TEXT NOT NULL DEFAULT '',
  customer_link TEXT NOT NULL DEFAULT '',
  mail_status TEXT NOT NULL DEFAULT ''
);
CREATE INDEX orders_created ON orders (created_at);

-- 設定（Gmail の接続など）
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Gmail 接続の OAuth state（10分で切れる）
CREATE TABLE oauth_states (
  state TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
);
