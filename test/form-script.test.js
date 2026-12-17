// 受付フォームの <script> は上から順に実行される。最初の applyProductType() の呼び出しより後で
// let / const 宣言した変数をそこから使うと、ReferenceError でスクリプト全体が止まる（決済欄が出ない）。
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

test('最初の applyProductType() より前に、そこから使う変数を宣言している', () => {
  const firstCall = html.search(/^applyProductType\(\);/m);
  assert.ok(firstCall > 0, '最上位の applyProductType(); が見つからない');
  for (const name of ['productType', 'multiProducts', 'maxQuantity', 'quantity', 'boothPayProducts', 'referenceImageProducts', 'referenceOnlyProducts', 'maxReferenceImages', 'referenceImages', 'referenceLoading']) {
    const decl = html.search(new RegExp('^(let|const) ' + name + '\\b', 'm'));
    assert.ok(decl >= 0 && decl < firstCall, name + ' の宣言が applyProductType() の呼び出しより後にある');
  }
});
