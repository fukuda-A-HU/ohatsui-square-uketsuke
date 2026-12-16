-- 注文とキーホルダーAR・タグのURLを切り離す（12/14）。
-- タグのURL・お客さんのリンク・VRoid Hub まわりの列を消す。消す前に中身が空か確かめること（README）
ALTER TABLE orders DROP COLUMN nfc_url;
ALTER TABLE orders DROP COLUMN customer_link;
ALTER TABLE orders DROP COLUMN ar_user_id;
ALTER TABLE orders DROP COLUMN ar_character;
ALTER TABLE orders DROP COLUMN ar_status;
