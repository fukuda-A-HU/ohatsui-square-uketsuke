// ゆるくる工房さん向けの注文状況（/yurukuru）と、画面確認用のサンプル注文。node --test test/
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';

register('data:text/javascript,' + encodeURIComponent(`
export async function load(url, context, next) {
  if (url.endsWith('.html')) return { format: 'module', shortCircuit: true, source: 'export default "<html>' + url.split('/').pop() + '</html>"' };
  return next(url, context);
}`));
const { default: worker, partnerOrder } = await import('../worker/index.js');
const { YURUKURU_PRODUCTS, SAMPLE_RECEIPT_PREFIX } = await import('../worker/config.js');

const row = (over) => ({
  id: 1, created_at: '2026-12-15T00:00:00.000Z', event: '新宿', receipt_no: '151200-ABCD', name: 'あくん',
  email: 'secret@example.com', x_account: '@secret', discord: 'secret_user', square_payment_id: 'sq_1', square_receipt: 'https://sq',
  note: '色はピンク', product_type: 'むにゅっとキーホルダー', amount: 2000, payment_method: 'BOOTH（購入待ち）', phase: '事前受付',
  front_id: '151200-ABCD-F', back_id: '', border_mode: '',
  images: JSON.stringify([{ id: '151200-ABCD-F', label: '', mode: '' }, { id: '151200-ABCD-R1', label: '参考1', mode: '' }]),
  ...over,
});

/** SQL を記録し、決めた行を返すだけの D1 */
function fakeDb(handler) {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      const st = { args: [], bind(...a) { st.args = a; return st; },
        async all() { calls.push([sql, st.args]); return { results: handler(sql, st.args) }; },
        async first() { calls.push([sql, st.args]); return handler(sql, st.args)[0] || null; },
        async run() { calls.push([sql, st.args]); return { meta: {} }; } };
      return st;
    },
  };
}
const fakeR2 = { async get(k) { return { arrayBuffer: async () => new Uint8Array([1, 2, 3]).buffer, httpMetadata: { contentType: 'image/png' }, customMetadata: { receiptNo: k } }; } };

async function call(body, env) {
  const res = await worker.fetch(new Request('https://example.com/api', { method: 'POST', body: JSON.stringify(body) }), env);
  return res.json();
}

test('/yurukuru はページを返す', async () => {
  const res = await worker.fetch(new Request('https://example.com/yurukuru'), {});
  assert.equal(res.status, 200);
  assert.match(await res.text(), /yurukuru\.html/);
  assert.equal(res.headers.get('X-Robots-Tag'), 'noindex, nofollow');
});

test('パスワードが未設定・違うときは注文を返さない。ADMIN_PASSWORD では入れない', async () => {
  const DB = fakeDb(() => [row()]);
  assert.equal((await call({ action: 'partner_list', partnerPassword: 'x' }, { DB })).code, 'unset');
  assert.equal((await call({ action: 'partner_list', partnerPassword: 'admin' }, { DB, YURUKURU_PASSWORD: 'yuru', ADMIN_PASSWORD: 'admin' })).code, 'auth');
  assert.equal((await call({ action: 'partner_list', partnerPassword: '' }, { DB, YURUKURU_PASSWORD: 'yuru' })).code, 'auth');
  assert.equal(DB.calls.length, 0);
  // 逆に、ゆるくる工房さんのパスワードでは印刷アプリの API に入れない
  assert.equal((await call({ action: 'admin_list', adminPassword: 'yuru' }, { DB, YURUKURU_PASSWORD: 'yuru', ADMIN_PASSWORD: 'admin' })).code, 'auth');
});

test('一覧は2商品だけを受付日時の新しい順に取り、連絡先は返し、金額・決済の情報は返さない', async () => {
  const DB = fakeDb(() => [row(), row({ id: 2, receipt_no: 'SAMPLE-B1', product_type: '名刺入れ', images: '[{"id":"SAMPLE-B1-R1","label":"参考1","mode":""}]' })]);
  const r = await call({ action: 'partner_list', partnerPassword: 'yuru' }, { DB, YURUKURU_PASSWORD: 'yuru' });
  assert.equal(r.status, 'ok');
  const [sql, args] = DB.calls[0];
  assert.match(sql, /WHERE product_type IN \(\?, \?\) ORDER BY created_at DESC, id DESC/);
  assert.deepEqual(args, YURUKURU_PRODUCTS);
  const text = JSON.stringify(r);
  for (const s of ['sq_1', 'https://sq', '2000', 'BOOTH（購入待ち）']) assert.ok(!text.includes(s), s);
  assert.deepEqual(Object.keys(r.orders[0]).sort(),
    ['at', 'discord', 'email', 'images', 'name', 'note', 'phase', 'productLabel', 'productType', 'receiptNo', 'sample', 'xAccount'].sort());
  assert.equal(r.orders[0].email, 'secret@example.com');
  assert.equal(r.orders[0].xAccount, '@secret');
  assert.equal(r.orders[0].discord, 'secret_user');
  assert.equal(r.orders[0].sample, false);
  assert.equal(r.orders[1].sample, true);
  assert.equal(r.orders[1].productLabel, '（ゆるくる工房）名刺入れ');
  assert.deepEqual(r.orders[0].images, [{ fileId: '151200-ABCD-F', label: '' }, { fileId: '151200-ABCD-R1', label: '参考1' }]);
});

test('画像は2商品の注文に載っている画像だけ返す', async () => {
  const env = { YURUKURU_PASSWORD: 'yuru', IMAGES: fakeR2 };
  const ok = await call({ action: 'partner_image', partnerPassword: 'yuru', fileId: '151200-ABCD-R1' }, { ...env, DB: fakeDb(() => [row()]) });
  assert.equal(ok.status, 'ok');
  assert.equal(ok.data, 'AQID');
  // 2商品以外の注文（SQL の条件で見つからない）
  const DB = fakeDb(() => []);
  const ng = await call({ action: 'partner_image', partnerPassword: 'yuru', fileId: '151200-ABCD-F' }, { ...env, DB });
  assert.equal(ng.status, 'error');
  assert.match(DB.calls[0][0], /receipt_no = \? AND product_type IN/);
  assert.deepEqual(DB.calls[0][1], ['151200-ABCD', ...YURUKURU_PRODUCTS]);
  // 注文に載っていない画像
  assert.equal((await call({ action: 'partner_image', partnerPassword: 'yuru', fileId: '151200-ABCD-R5' }, { ...env, DB: fakeDb(() => [row()]) })).status, 'error');
  // 形が違う ID は DB を見ずに断る
  const DB2 = fakeDb(() => [row()]);
  for (const id of ['../x', '151200-ABCD-B', 'foo']) {
    assert.equal((await call({ action: 'partner_image', partnerPassword: 'yuru', fileId: id }, { ...env, DB: DB2 })).message, 'ファイルIDが不正です');
  }
  assert.equal(DB2.calls.length, 0);
});

test('印刷アプリの一覧にサンプル注文を出さない。参考画像（-R1）は印刷アプリからも読める', async () => {
  const DB = fakeDb(() => []);
  const r = await call({ action: 'admin_list', adminPassword: 'admin' }, { DB, ADMIN_PASSWORD: 'admin' });
  assert.equal(r.status, 'ok');
  assert.match(DB.calls[0][0], /WHERE receipt_no NOT LIKE \?/);
  assert.deepEqual(DB.calls[0][1], [SAMPLE_RECEIPT_PREFIX + '%']);
  const img = await call({ action: 'admin_image', adminPassword: 'admin', fileId: '151200-ABCD-R1' }, { ADMIN_PASSWORD: 'admin', IMAGES: fakeR2 });
  assert.equal(img.status, 'ok');
});

test('サンプル注文は各3件で、すべて SAMPLE- の受付番号・イベント「サンプル」。画像のキーは作る画像と一致', () => {
  const sql = readFileSync(new URL('../samples/insert.sql', import.meta.url), 'utf8');
  const inserts = sql.split('\n').filter((l) => l.startsWith('INSERT'));
  assert.equal(inserts.length, 6);
  assert.equal(inserts.filter((l) => l.includes("'むにゅっとキーホルダー'")).length, 3);
  assert.equal(inserts.filter((l) => l.includes("'名刺入れ'")).length, 3);
  for (const l of inserts) {
    assert.match(l, /'サンプル', 'SAMPLE-[MB]\d'/);
    assert.ok(!/'\d{6}-[0-9A-F]{4}/.test(l), '本物の形の受付番号がある');
  }
  const keys = [...sql.matchAll(/"id":"(SAMPLE-[^"]+)"/g)].map((m) => m[1]).sort();
  const py = readFileSync(new URL('../samples/make_images.py', import.meta.url), 'utf8');
  const made = [...py.matchAll(/\('(SAMPLE-[^']+)', \d+/g)].map((m) => m[1]).sort();
  assert.deepEqual(keys, made);
  const del = readFileSync(new URL('../samples/delete.sql', import.meta.url), 'utf8');
  assert.match(del, /^DELETE FROM orders WHERE receipt_no LIKE 'SAMPLE-%' AND event = 'サンプル';$/m);
});

test('partnerOrder は受付番号 SAMPLE- の注文をサンプルとする', () => {
  assert.equal(partnerOrder(row({ receipt_no: 'SAMPLE-M1' })).sample, true);
  assert.equal(partnerOrder(row()).sample, false);
});

test('ページは金額を出さず、メールアドレス・Xアカウント・Discord を出す', () => {
  const page = readFileSync(new URL('../yurukuru.html', import.meta.url), 'utf8');
  assert.ok(!page.includes("row('金額'") && !page.includes('o.amount'));
  assert.match(page, /row\('メールアドレス', o\.email \|\| 'なし'\);/);
  assert.match(page, /row\('Xアカウント', o\.xAccount \|\| 'なし'\);/);
  assert.match(page, /row\('Discord', o\.discord \|\| 'なし'\);/);
});
