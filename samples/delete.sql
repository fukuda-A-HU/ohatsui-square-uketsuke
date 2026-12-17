-- サンプル注文（受付番号 SAMPLE-…）を消す。本物の注文の受付番号は「数字6桁-英数4桁」なので、これには当たらない
-- 消し方: npx wrangler d1 execute print-form --remote --file samples/delete.sql
-- 画像（R2）は samples/put_images.sh --delete --remote で消す
DELETE FROM orders WHERE receipt_no LIKE 'SAMPLE-%' AND event = 'サンプル';
