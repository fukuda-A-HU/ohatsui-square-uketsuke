// むにゅっとキーホルダー：価格・メールの商品名・BOOTH 払い。node --test test/
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PRICES, PRODUCT_LABELS, NO_BORDER_PRODUCTS, VENUE_ONLY_PRODUCTS, MULTI_PRODUCTS, BOOTH_PAY_PRODUCTS, PAYMENT_LABELS, boothItemUrl,
} from '../worker/config.js';
import { buildConfirmationMail } from '../worker/mail.js';

test('価格は 2000 円で、事前受付から受け付け、BOOTH 払い・フチなし扱い・枚数は選ばない', () => {
  assert.equal(PRICES['むにゅっとキーホルダー'], 2000);
  assert.ok(!VENUE_ONLY_PRODUCTS.includes('むにゅっとキーホルダー'));
  assert.ok(BOOTH_PAY_PRODUCTS.includes('むにゅっとキーホルダー'));
  assert.ok(NO_BORDER_PRODUCTS.includes('むにゅっとキーホルダー'));
  assert.ok(!MULTI_PRODUCTS.includes('むにゅっとキーホルダー'));
  for (const p of ['キーホルダー', 'ステッカー', '写真入れ替え']) assert.ok(!BOOTH_PAY_PRODUCTS.includes(p));
  assert.equal(PAYMENT_LABELS.booth_later, 'BOOTH（購入待ち）');
});

test('BOOTH の商品ページは https の URL だけ使う', () => {
  assert.equal(boothItemUrl({}), '');
  assert.equal(boothItemUrl({ BOOTH_ITEM_URL: '' }), '');
  assert.equal(boothItemUrl({ BOOTH_ITEM_URL: ' https://example.booth.pm/items/1 ' }), 'https://example.booth.pm/items/1');
  assert.equal(boothItemUrl({ BOOTH_ITEM_URL: 'http://example.booth.pm/items/1' }), '');
  assert.equal(boothItemUrl({ BOOTH_ITEM_URL: 'javascript:alert(1)' }), '');
});

const munyu = { name: 'テスト', receiptNo: '191000-TEST', productType: 'むにゅっとキーホルダー', mode: '', method: 'booth_later', amount: 2000 };

test('受付完了メールには（ゆるくる工房）付きの商品名が出て、仕上げの行は出ない', () => {
  assert.equal(PRODUCT_LABELS['むにゅっとキーホルダー'], '（ゆるくる工房）むにゅっとキーホルダー');
  const m = buildConfirmationMail({ ...munyu, phase: 'venue' });
  assert.match(m.body, /商品：（ゆるくる工房）むにゅっとキーホルダー/);
  assert.doesNotMatch(m.body, /仕上げ：/);
});

test('BOOTH 払いのメールは受付番号と BOOTH で購入する手順を載せ、会場での受け取りは書かない', () => {
  const m = buildConfirmationMail({ ...munyu, phase: 'preorder', boothItemUrl: 'https://example.booth.pm/items/1' });
  assert.match(m.subject, /画像を受け付けました（受付番号 191000-TEST）/);
  assert.match(m.body, /受付番号：191000-TEST/);
  assert.match(m.body, /お支払い金額：¥2,000（BOOTHでお支払い）/);
  assert.match(m.body, /まだ購入は完了していません/);
  assert.match(m.body, /1\. BOOTHの商品ページを開いて購入する\n {3}https:\/\/example\.booth\.pm\/items\/1/);
  assert.match(m.body, /2\. BOOTHのメッセージで受付番号を送る/);
  assert.doesNotMatch(m.body, /お受け取り：/);
  assert.doesNotMatch(m.body, /ご注文を受け付けました/);

  const noUrl = buildConfirmationMail({ ...munyu, phase: 'venue', boothItemUrl: '' });
  assert.doesNotMatch(noUrl.body, /https:/);
  assert.match(noUrl.body, /1\. BOOTHの商品ページを開いて購入する\n2\./);
});

test('ほかの商品のメールは今までどおり', () => {
  const m = buildConfirmationMail({ name: 'テスト', receiptNo: '191000-TEST', productType: 'キーホルダー', mode: 'フチあり', method: 'card', amount: 1000, phase: 'preorder' });
  assert.match(m.subject, /ご注文を受け付けました/);
  assert.match(m.body, /お受け取り：/);
  assert.doesNotMatch(m.body, /BOOTH/);
});
