// 名刺入れ（BOOTH 払い・参考画像だけ）と、むにゅっとキーホルダーの参考画像・備考欄の色の案内。node --test test/
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  PRICES, PRODUCT_LABELS, BOOTH_PAY_PRODUCTS, VENUE_ONLY_PRODUCTS, MULTI_PRODUCTS, HIDDEN_PRODUCTS,
  REFERENCE_IMAGE_PRODUCTS, REFERENCE_ONLY_PRODUCTS, MAX_REFERENCE_IMAGES, boothItemUrl,
} from '../worker/config.js';
import { collectReferenceImages } from '../worker/lib.js';
import { buildConfirmationMail } from '../worker/mail.js';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
const png = 'data:image/png;base64,' + Buffer.from('x').toString('base64');
const opts = { max: MAX_REFERENCE_IMAGES, maxBytes: 1024 };

test('名刺入れは 3000 円の BOOTH 払いで、当日受付のみ、参考画像だけを受け付ける', () => {
  assert.equal(PRICES['名刺入れ'], 3000);
  assert.equal(PRODUCT_LABELS['名刺入れ'], '（ゆるくる工房）名刺入れ');
  assert.ok(BOOTH_PAY_PRODUCTS.includes('名刺入れ'));
  assert.ok(VENUE_ONLY_PRODUCTS.includes('名刺入れ'));
  assert.ok(HIDDEN_PRODUCTS.includes('名刺入れ')); // BOOTH 受付中はキーホルダー以外を隠している（イベントに戻すと隠さない）
  assert.ok(!MULTI_PRODUCTS.includes('名刺入れ'));
  assert.ok(REFERENCE_ONLY_PRODUCTS.includes('名刺入れ'));
  assert.ok(REFERENCE_IMAGE_PRODUCTS.includes('名刺入れ') && REFERENCE_IMAGE_PRODUCTS.includes('むにゅっとキーホルダー'));
  assert.ok(!REFERENCE_ONLY_PRODUCTS.includes('むにゅっとキーホルダー'));
  assert.equal(MAX_REFERENCE_IMAGES, 5);
});

test('BOOTH の商品ページは商品ごとに別の設定から取る', () => {
  const env = { BOOTH_ITEM_URL: 'https://a.booth.pm/items/1', BOOTH_ITEM_URL_MEISHI: 'https://a.booth.pm/items/2' };
  assert.equal(boothItemUrl(env), 'https://a.booth.pm/items/1');
  assert.equal(boothItemUrl(env, 'むにゅっとキーホルダー'), 'https://a.booth.pm/items/1');
  assert.equal(boothItemUrl(env, '名刺入れ'), 'https://a.booth.pm/items/2');
  assert.equal(boothItemUrl({ BOOTH_ITEM_URL: 'https://a.booth.pm/items/1' }, '名刺入れ'), '');
  assert.equal(boothItemUrl(env, 'キーホルダー'), '');
});

test('参考画像は 0〜5 枚（名刺入れは 1 枚以上）で、R1… / 参考1… として保存する', () => {
  assert.deepEqual(collectReferenceImages({}, opts).images, []);
  assert.ok(collectReferenceImages({}, { ...opts, required: true }).error);
  const r = collectReferenceImages({ referenceImages: [png, png] }, { ...opts, required: true });
  assert.deepEqual(r.images.map((im) => [im.suffix, im.label, im.mode]), [['R1', '参考1', ''], ['R2', '参考2', '']]);
  assert.ok(collectReferenceImages({ referenceImages: Array(6).fill(png) }, opts).error);
  assert.equal(collectReferenceImages({ referenceImages: Array(5).fill(png) }, opts).images.length, 5);
  assert.match(collectReferenceImages({ referenceImages: [png, 'nope'] }, opts).error, /参考2/);
  assert.match(collectReferenceImages({ referenceImages: [png] }, { ...opts, maxBytes: 0 }).error, /大きすぎ/);
});

test('名刺入れのメールは商品名・金額・参考画像の枚数・名刺入れの BOOTH ページを載せる', () => {
  const m = buildConfirmationMail({
    name: 'テスト', receiptNo: '191000-TEST', productType: '名刺入れ', mode: '', method: 'booth_later', amount: 3000,
    phase: 'preorder', boothItemUrl: 'https://a.booth.pm/items/2', referenceCount: 3, note: '色：青',
  });
  assert.match(m.body, /商品：（ゆるくる工房）名刺入れ\n/);
  assert.match(m.body, /お支払い金額：¥3,000（BOOTHでお支払い）/);
  assert.match(m.body, /参考画像：3枚/);
  assert.match(m.body, /備考：色：青/);
  assert.match(m.body, /https:\/\/a\.booth\.pm\/items\/2/);
  assert.doesNotMatch(m.body, /仕上げ：/);
});

test('フォーム：名刺入れの選択肢、参考画像の欄、色の指定を備考欄に書く案内がある', () => {
  assert.match(html, /<label data-product="名刺入れ"><input type="radio" name="productType" value="名刺入れ">\s*<span>（ゆるくる工房）名刺入れ<\/span><\/label>/);
  // 参考画像はご注文情報の備考の次。説明文は出さない
  const formCard = html.slice(html.indexOf('id="formCard"'), html.indexOf('id="payCard"'));
  assert.ok(formCard.indexOf('id="refWrap"') > formCard.indexOf('id="noteColorHint"'));
  assert.ok(!html.includes('id="refCard"') && !html.includes('refHint'));
  assert.ok(!html.includes('デザインの参考にする画像を選んでください'));
  assert.ok(!html.includes('仕上がりの参考にしてほしい画像があれば'));
  // 見出しのすぐ下に、備考・ご要望の補足として使ってもらう案内（むにゅっと・名刺入れ共通）
  assert.match(html, /<label>参考画像 [^\n]*<\/label>\s*<p class="field-note">備考・ご要望に関連して、画像でのご説明が適当であれば、お使いください。<\/p>/);
  assert.match(html, /document\.getElementById\('refReq'\)\.style\.display = isReferenceOnly\(\) \? '' : 'none';/);
  assert.match(html, /<input type="file" id="refFile" accept="image\/\*" multiple>/);
  assert.match(html, /色の指定がある場合は、この欄に書いてください。/);
  assert.match(html, /function asksColor\(\)\{ return productType === 'むにゅっとキーホルダー' \|\| productType === '名刺入れ'; \}/);
  assert.match(html, /referenceImages: hasReference\(\) \? referenceImages\.slice\(0,maxReferenceImages\) : \[\]/);
  assert.match(html, /function imageCount\(\)\{ return isReferenceOnly\(\) \? 0 :/);
});
