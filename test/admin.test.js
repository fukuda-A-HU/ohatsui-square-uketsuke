// 注文管理画面（/admin）：表示ロジック（admin.html の logic 範囲）と、Worker のルーティング。node --test test/
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';

register('data:text/javascript,' + encodeURIComponent(`
export async function load(url, context, next) {
  if (url.endsWith('.html')) return { format: 'module', shortCircuit: true, source: 'export default "<html>' + url.split('/').pop() + '</html>"' };
  return next(url, context);
}`));
const { default: worker } = await import('../worker/index.js');

// ---- 表示ロジック ----
const src = readFileSync(new URL('../admin.html', import.meta.url), 'utf8');
const m = src.match(/\/\/ ---- logic:start ----[^\n]*\n([\s\S]*?)\/\/ ---- logic:end ----/);
assert.ok(m, 'logic の範囲が見つからない');
const L = new Function(m[1] + '\nreturn { readImages, normalizeOrder, sortNewestFirst, productWithCount, borderLabel, paymentMethodLabel, paymentState, actionOf, formatYen, imageCaption, isBadge, refundConfirmText, mailtoHref, xProfileUrl, contactRows };')();

const order = (over = {}) => L.normalizeOrder({ row: 1, at: '2026-12-15T00:00:00.000Z', receiptNo: '151200-ABCD', name: 'あくん', productType: 'キーホルダー', payment: 'カード', amount: 1000, paid: true, images: [], ...over });
const img = (fileId, label = '', mode = '') => ({ fileId, label, mode });

test('新着順：日時の新しい順、同時刻は row の大きい順、日時なしは最後', () => {
  const list = [
    order({ row: 1, at: '2026-12-15T00:00:00Z' }), order({ row: 2, at: '2026-12-16T00:00:00Z' }),
    order({ row: 3, at: '' }), order({ row: 4, at: '2026-12-15T00:00:00Z' }),
  ];
  assert.deepEqual(L.sortNewestFirst(list).map((o) => o.row), [2, 4, 1, 3]);
});

test('画像リスト：images が無ければ frontId/backId/mode から作る', () => {
  assert.deepEqual(L.readImages({ frontId: 'F', backId: 'B', mode: 'フチなし' }).map((i) => [i.fileId, i.label, i.mode]), [['F', '表', 'フチなし'], ['B', '裏', 'フチなし']]);
  assert.deepEqual(L.readImages({ frontId: 'F' }).map((i) => i.label), ['表']);
  assert.deepEqual(L.readImages({}), []);
});

test('画像リスト：ラベル空・重複は「n枚目」、1枚だけで空なら「表」、fileId 空は飛ばす', () => {
  assert.deepEqual(L.readImages({ images: [img('a', ''), img('b', ''), img('c', '表'), img('d', '表')] }).map((i) => i.label), ['1枚目', '2枚目', '表', '4枚目']);
  assert.deepEqual(L.readImages({ images: [img('a', '')] }).map((i) => i.label), ['表']);
  assert.deepEqual(L.readImages({ images: [img('', 'x'), img('b', 'y')] }).map((i) => i.fileId), ['b']);
});

test('商品の表示：空はキーホルダー、ステッカー・写真入れ替えは2枚以上で ×N', () => {
  assert.equal(L.productWithCount(order({ productType: '' })), 'キーホルダー');
  const two = [img('a', '1枚目'), img('b', '2枚目')];
  assert.equal(L.productWithCount(order({ productType: 'ステッカー', images: two })), 'ステッカー ×2');
  assert.equal(L.productWithCount(order({ productType: '写真入れ替え', images: [img('a')] })), '写真入れ替え');
  assert.equal(L.productWithCount(order({ productType: 'キーホルダー', images: two })), 'キーホルダー');
});

test('フチの表示', () => {
  const o = (productType, modes) => order({ productType, images: modes.map((m, i) => img('f' + i, 'n' + i, m)) });
  assert.equal(L.borderLabel(o('キーホルダー', [])), '-');
  assert.equal(L.borderLabel(o('むにゅっとキーホルダー', ['フチなし'])), '-');
  assert.equal(L.borderLabel(o('ステッカー', ['', 'フチあり'])), 'フチあり');
  assert.equal(L.borderLabel(o('ステッカー', ['フチなし', 'フチなし'])), 'フチなし');
  assert.equal(L.borderLabel(o('ステッカー', ['フチなし', 'フチあり', 'フチあり'])), 'あり 2・なし 1');
  assert.equal(L.borderLabel(o('', ['フチなし'])), 'フチなし');
});

test('支払い方法・支払い状態・ボタンの出し分け', () => {
  for (const [p, want] of [['カード（Square）', 'カード'], ['現金（会場払い）', '現金'], ['BOOTH（購入待ち）', 'BOOTH'], ['クーポン（無料）', 'クーポン'], ['', '—'], ['その他', 'その他']]) assert.equal(L.paymentMethodLabel(p), want);
  assert.equal(L.paymentState(order({ paid: false })).text, '未収');
  assert.equal(L.paymentState(order({ paid: null })).text, '未確認');
  assert.equal(L.paymentState(order({ paid: true })).text, '支払い済み');
  assert.equal(L.actionOf(order({ payment: '現金（会場払い）', paid: false })), 'cash');
  assert.equal(L.actionOf(order({ payment: '現金（会場払い）', paid: true })), 'refund');
  assert.equal(L.actionOf(order({ payment: 'カード', paid: true })), 'refund');
  assert.equal(L.actionOf(order({ payment: 'BOOTH（購入済み）', paid: true })), '');
  assert.equal(L.actionOf(order({ payment: 'カード', paid: null })), '');
  assert.equal(L.actionOf(order({ payment: 'カード', paid: false })), '');
});

test('金額・画像ラベル・返金確認文・缶バッジ', () => {
  assert.equal(L.formatYen(1000), '1,000');
  assert.equal(L.formatYen(1234567), '1,234,567');
  const o = order({ productType: 'ステッカー', images: [img('a', '1枚目', 'フチなし')] });
  assert.equal(L.imageCaption(o, o.images[0]), '1枚目・フチなし');
  const o2 = order({ productType: 'むにゅっとキーホルダー', images: [img('a', '参考1')] });
  assert.equal(L.imageCaption(o2, o2.images[0]), '参考1');
  assert.match(L.refundConfirmText(order({ amount: 0, payment: 'カード' })), /返金額: 支払いの全額\n\nカードへの返金は Square が手続きします。\n返金すると未収になります。$/);
  assert.match(L.refundConfirmText(order({ amount: 1000, payment: '現金（会場払い）' })), /返金額: 1,000円[\s\S]*お金はその場で手渡してください。/);
  assert.equal(L.isBadge(order({ productType: '缶バッジ' })), true);
});

test('admin.html に印刷・転送・設定に触れる文言が無い', () => {
  const visible = src.replace(/<style>[\s\S]*?<\/style>/, '');
  for (const w of ['印刷', '転送', 'NFC', 'ログ保存', 'パスワード', 'Appium', 'SELPHY']) assert.ok(!visible.includes(w), w);
});

// ---- ルーティング ----
const fakeR2 = { async get(k) { return k === 'missing' ? null : { body: new Uint8Array([1, 2, 3]), httpMetadata: { contentType: 'image/jpeg' } }; } };
const dev = { DEV_ADMIN_EMAIL: 'me@example.com', IMAGES: fakeR2 };
const req = (path, init, host = 'localhost') => new Request(`http://${host}${path}`, init);

test('Access の JWT が無ければ /admin 配下は 403', async () => {
  for (const path of ['/admin', '/admin/', '/admin/image/151200-ABCD-F']) {
    assert.equal((await worker.fetch(req(path, {}, 'print-form.example.com'), dev)).status, 403, path);
  }
  const res = await worker.fetch(req('/admin/api', { method: 'POST', body: '{"action":"list"}' }, 'print-form.example.com'), dev);
  assert.equal(res.status, 403);
  assert.equal((await res.json()).code, 'auth');
});

test('ADMIN_EMAILS などが未設定なら、ヘッダーがあっても入れない', async () => {
  const res = await worker.fetch(req('/admin/', { headers: { 'Cf-Access-Jwt-Assertion': 'a.b.c' } }, 'print-form.example.com'), { IMAGES: fakeR2 });
  assert.equal(res.status, 403);
});

test('/admin は /admin/ へ 302、/admin/ は管理画面', async () => {
  const r1 = await worker.fetch(req('/admin'), dev);
  assert.equal(r1.status, 302);
  assert.equal(r1.headers.get('Location'), '/admin/');
  const r2 = await worker.fetch(req('/admin/'), dev);
  assert.equal(r2.status, 200);
  assert.match(await r2.text(), /admin\.html/);
});

test('画像：正しい fileId だけ返し、不正なものは弾く', async () => {
  const ok = await worker.fetch(req('/admin/image/151200-ABCD-F'), dev);
  assert.equal(ok.status, 200);
  assert.equal(ok.headers.get('Content-Type'), 'image/jpeg');
  assert.equal(ok.headers.get('Cache-Control'), 'private, max-age=3600');
  for (const bad of ['abc', '%2e%2e%2fx', '151200-abcd-F', '151200-ABCD-X', '151200-ABCD-F%2F..']) {
    assert.equal((await worker.fetch(req('/admin/image/' + bad), dev)).status, 400, bad);
  }
});

test('/admin/api：不明な action は断り、書き込みは別オリジンを 403 にする', async () => {
  const post = (body, headers = {}) => worker.fetch(req('/admin/api', { method: 'POST', headers, body: JSON.stringify(body) }), dev);
  assert.equal((await (await post({ action: 'admin_mark' })).json()).status, 'error');
  assert.equal((await post({ action: 'refund', row: 1, receiptNo: 'x' }, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await post({ action: 'payment', row: 1, receiptNo: 'x' }, { Origin: 'https://evil.example' })).status, 403);
  assert.equal((await worker.fetch(req('/admin/api', {}), dev)).status, 405);
  // 同じオリジンなら処理に進む（DB が無いので行が見つからず error だが、403 ではない）
  const DB = { prepare: () => ({ bind() { return this; }, async first() { return null; } }) };
  const r = await worker.fetch(req('/admin/api', { method: 'POST', headers: { Origin: 'http://localhost' }, body: JSON.stringify({ action: 'refund', row: 1, receiptNo: 'x' }) }), { ...dev, DB });
  assert.equal(r.status, 200);
  assert.equal((await r.json()).message, '行番号が範囲外です');
});

test('連絡先：メールの妥当性・X のリンク先・全部空なら「なし」', () => {
  assert.equal(L.mailtoHref('a@example.com'), 'mailto:a@example.com');
  for (const bad of ['', 'abc', 'a@b\nBcc:x@y', 'a@b c', 'a"@b.c', '<a@b.c>', 'a@@b']) assert.equal(L.mailtoHref(bad), '', bad);
  assert.equal(L.xProfileUrl('@akun_test'), 'https://x.com/akun_test');
  assert.equal(L.xProfileUrl('akun_test'), 'https://x.com/akun_test');
  for (const bad of ['', '@', '@a b', '@akun-test', '@1234567890123456', '@a/../b']) assert.equal(L.xProfileUrl(bad), '', bad);
  const full = L.contactRows(order({ email: 'a@example.com', xAccount: '@akun_test', discord: 'akun#1' }));
  assert.deepEqual(full.map((r) => [r.label, r.text, r.href]), [['メール', 'a@example.com', 'mailto:a@example.com'], ['X', '@akun_test', 'https://x.com/akun_test'], ['Discord', 'akun#1', '']]);
  assert.deepEqual(L.contactRows(order({ discord: 'akun' })).map((r) => r.label), ['Discord']);
  assert.deepEqual(L.contactRows(order()), [{ label: '連絡先', text: 'なし', href: '', external: false }]);
});

test('/admin/api list の注文にメールアドレスが含まれ、決済IDは含まれない', async () => {
  const row = { id: 1, created_at: '2026-12-15T00:00:00Z', receipt_no: '151200-ABCD', name: 'あくん', email: 'a@example.com', x_account: '@akun_test', discord: '', payment_method: 'BOOTH', amount: 0, square_payment_id: 'SECRET' };
  const DB = { prepare: () => ({ bind() { return this; }, async all() { return { results: [row] }; } }) };
  const res = await worker.fetch(req('/admin/api', { method: 'POST', headers: { Origin: 'http://localhost' }, body: JSON.stringify({ action: 'list' }) }), { ...dev, DB });
  const j = await res.json();
  assert.equal(j.orders[0].email, 'a@example.com');
  assert.equal(j.orders[0].xAccount, '@akun_test');
  assert.ok(!JSON.stringify(j).includes('SECRET'));
});
