-- 連絡先に Discord のユーザー名を足す（12/17）。メールアドレスは必須、Discord と X アカウントは任意
ALTER TABLE orders ADD COLUMN discord TEXT NOT NULL DEFAULT '';
