// 受付フォームの <script> は上から順に実行される。最初の applyProductType() の呼び出しより後で
// let / const 宣言した変数をそこから使うと、ReferenceError でスクリプト全体が止まる（決済欄が出ない）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

test('最初の applyProductType() より前に、そこから使う変数を宣言している', () => {
  const firstCall = html.search(/^applyProductType\(\);/m);
  assert.ok(firstCall > 0, '最上位の applyProductType(); が見つからない');
  for (const name of ['productType', 'allowedMethods', 'multiProducts', 'maxQuantity', 'quantity', 'boothPayProducts', 'referenceImageProducts', 'referenceOnlyProducts', 'maxReferenceImages', 'referenceImages', 'referenceLoading']) {
    const decl = html.search(new RegExp('^(let|const) ' + name + '\\b', 'm'));
    assert.ok(decl >= 0 && decl < firstCall, name + ' の宣言が applyProductType() の呼び出しより後にある');
  }
});

// 点線（印刷される範囲）は、iPhone の印刷直前のプレビューで測った範囲に合わせる（2026-12-17 測定）。
// 受付画像 60×78mm の端から：フチなし 左右3.0・上下3.0mm、フチあり 左右3.9・上下3.0mm
test('点線の位置が、iPhone で測った印刷範囲と合っている', () => {
  const m = html.match(/const SELPHY_CUT_MM = (\{[^;]+\});/);
  assert.ok(m, 'SELPHY_CUT_MM が見つからない');
  const cut = Function('return ' + m[1])();
  const inset = (mode) => ({ x: 3 + cut[mode].x, y: 3 + cut[mode].y });
  assert.deepEqual(inset('フチなし'), { x: 3, y: 3 });
  assert.deepEqual(inset('フチあり'), { x: 3.9, y: 3 });
});
