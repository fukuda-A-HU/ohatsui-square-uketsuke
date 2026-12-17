// むにゅっとキーホルダー：価格・メールの商品名・事前受付中の扱い。node --test test/
import test from 'node:test';
import assert from 'node:assert/strict';
import { PRICES, PRODUCT_LABELS, NO_BORDER_PRODUCTS, VENUE_ONLY_PRODUCTS, MULTI_PRODUCTS } from '../worker/config.js';
import { buildConfirmationMail } from '../worker/mail.js';

test('価格は 2000 円で、当日受付のみ・フチなし扱い・枚数は選ばない', () => {
  assert.equal(PRICES['むにゅっとキーホルダー'], 2000);
  assert.ok(VENUE_ONLY_PRODUCTS.includes('むにゅっとキーホルダー'));
  assert.ok(NO_BORDER_PRODUCTS.includes('むにゅっとキーホルダー'));
  assert.ok(!MULTI_PRODUCTS.includes('むにゅっとキーホルダー'));
});

test('受付完了メールには（ゆるくる工房）付きの商品名が出て、仕上げの行は出ない', () => {
  assert.equal(PRODUCT_LABELS['むにゅっとキーホルダー'], '（ゆるくる工房）むにゅっとキーホルダー');
  const m = buildConfirmationMail({ name: 'テスト', receiptNo: '191000-TEST', productType: 'むにゅっとキーホルダー', mode: '', method: 'cash', amount: 2000, phase: 'venue' });
  assert.match(m.body, /商品：（ゆるくる工房）むにゅっとキーホルダー/);
  assert.doesNotMatch(m.body, /仕上げ：/);
});
