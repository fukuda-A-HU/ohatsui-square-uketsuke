// 画像のリスト（1枚ごとのフチ・枚数）まわりの確認。node --test test/
import test from 'node:test';
import assert from 'node:assert/strict';
import { collectImages, summarizeModes, orderImages } from '../worker/lib.js';

const png = 'data:image/png;base64,' + Buffer.from('abc').toString('base64');
const opt = (multi) => ({ multi, maxQuantity: 6, maxBytes: 1000 });

test('キーホルダーは表・裏の2枚で、フチは面ごと', () => {
  const r = collectImages({ images: [{ data: png, mode: 'フチなし' }, { data: png, mode: 'フチあり' }] }, 'キーホルダー', opt(false));
  assert.deepEqual(r.images.map((i) => [i.suffix, i.label, i.mode]), [['F', '表', 'フチなし'], ['B', '裏', 'フチあり']]);
  assert.equal(summarizeModes(r.images), '表：フチなし／裏：フチあり');
  assert.ok(collectImages({ images: [{ data: png }] }, 'キーホルダー', opt(false)).error);
});

test('枚数を選べる商品は 1〜上限の枚数ぶん', () => {
  const four = { images: [1, 2, 3, 4].map((n) => ({ data: png, mode: n === 2 ? 'フチなし' : 'フチあり' })) };
  const r = collectImages(four, 'ステッカー', opt(true));
  assert.deepEqual(r.images.map((i) => i.suffix), ['1', '2', '3', '4']);
  assert.deepEqual(r.images.map((i) => i.label), ['1枚目', '2枚目', '3枚目', '4枚目']);
  assert.equal(r.images[1].mode, 'フチなし');
  assert.ok(collectImages({ images: [] }, 'ステッカー', opt(true)).error);
  assert.ok(collectImages({ images: Array(7).fill({ data: png }) }, 'ステッカー', opt(true)).error);
});

test('読めない画像・大きすぎる画像・知らないフチ', () => {
  assert.match(collectImages({ images: [{ data: png }, { data: 'x' }] }, '写真入れ替え', opt(true)).error, /2枚目/);
  assert.match(collectImages({ images: [{ data: png }] }, 'ステッカー', { multi: true, maxQuantity: 6, maxBytes: 2 }).error, /大きすぎ/);
  assert.equal(collectImages({ images: [{ data: png, mode: '<b>' }] }, 'ステッカー', opt(true)).images[0].mode, '未指定');
});

test('以前の形（imageFront / imageBack / borderMode）も受け付ける', () => {
  const r = collectImages({ imageFront: png, imageBack: png, borderMode: 'フチなし' }, 'キーホルダー', opt(false));
  assert.deepEqual(r.images.map((i) => i.mode), ['フチなし', 'フチなし']);
  assert.equal(summarizeModes(r.images), 'フチなし');
});

test('記録から印刷アプリ向けのリストを作る（古い記録は front_id / back_id から）', () => {
  assert.deepEqual(orderImages({ images: '', front_id: 'A-F', back_id: 'A-B', border_mode: 'フチあり' }), [
    { fileId: 'A-F', label: '表', mode: 'フチあり' }, { fileId: 'A-B', label: '裏', mode: 'フチあり' },
  ]);
  assert.deepEqual(orderImages({ images: JSON.stringify([{ id: 'A-1', label: '1枚目', mode: 'フチなし' }]), front_id: 'A-1' }),
    [{ fileId: 'A-1', label: '1枚目', mode: 'フチなし' }]);
});

test('むにゅっとキーホルダーは画像1枚で、フチの指定なし', () => {
  const o = { multi: false, noBorder: true, maxQuantity: 6, maxBytes: 1000 };
  const r = collectImages({ images: [{ data: png, mode: 'フチなし' }] }, 'むにゅっとキーホルダー', o);
  assert.deepEqual(r.images.map((i) => [i.suffix, i.label, i.mode]), [['F', '', '']]);
  assert.equal(summarizeModes(r.images), '');
  assert.ok(collectImages({ images: [{ data: png }, { data: png }] }, 'むにゅっとキーホルダー', o).error);
  assert.ok(collectImages({ images: [] }, 'むにゅっとキーホルダー', o).error);
});
