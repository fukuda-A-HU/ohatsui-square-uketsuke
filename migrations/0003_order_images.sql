-- 1枚ごとにフチあり／フチなしを選べるようにし、ステッカー・写真入れ替えは枚数を選べるようにする（12/17）。
-- images は印刷する画像のリスト（JSON）：[{ "id": R2 のキー, "label": "表" | "裏" | "1枚目" …, "mode": "フチあり" | "フチなし" }]
-- 空の行（これより前の注文）は front_id / back_id / border_mode から読む
ALTER TABLE orders ADD COLUMN quantity INTEGER NOT NULL DEFAULT 1;
ALTER TABLE orders ADD COLUMN images TEXT NOT NULL DEFAULT '';
