// 連絡先はメールアドレスだけで、いつでも必須。フォームのタイトルは商品に関係なく固定
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';

// worker/index.js は .html を文字列として import する（wrangler の機能）。node でも読めるようにする
register('data:text/javascript,' + encodeURIComponent(`
export async function load(url, context, next) {
  if (url.endsWith('.html')) return { format: 'module', shortCircuit: true, source: 'export default ""' };
  return next(url, context);
}`));
const { default: worker } = await import('../worker/index.js');

const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');

async function submit(body) {
  const res = await worker.fetch(new Request('https://example.com/api', { method: 'POST', body: JSON.stringify(body) }), {});
  return res.json();
}

test('タイトルと見出しは「A-kun Factory 受付フォーム」で固定', () => {
  assert.match(html, /<title>A-kun Factory 受付フォーム<\/title>/);
  assert.match(html, /<h1>A-kun Factory 受付フォーム<\/h1>/);
  assert.ok(!html.includes('pageTitle') && !html.includes('pageLead'), '商品ごとに見出しを切り替える処理が残っている');
});

test('商品選択の選択肢に説明文がない', () => {
  const labels = html.match(/<label[^>]*data-product[^>]*>[\s\S]*?<\/label>/g) || [];
  assert.ok(labels.length >= 4);
  for (const l of labels) assert.ok(!l.includes('<small'), l);
});

test('連絡先はメールアドレスだけで必須。Xアカウントの欄はない', () => {
  assert.ok(!html.includes('xAccount'));
  assert.match(html, /id="email"[^>]*required/);
  assert.match(html, /ご入力のメールアドレスに、受付番号をお送りします。/);
});

test('サーバーもメールアドレスがない注文・形式が違う注文を受け付けない', async (t) => {
  const open = await (await worker.fetch(new Request('https://example.com/api'), {})).json();
  if (!open.open) return t.skip('受付期間外');
  const base = { productType: 'むにゅっとキーホルダー', name: 'テスト', images: [] };
  const noMail = await submit({ ...base, xAccount: '@akun' });
  assert.equal(noMail.code, 'email');
  assert.equal(noMail.message, 'メールアドレスを入力してください');
  const bad = await submit({ ...base, email: 'not-mail' });
  assert.equal(bad.code, 'email');
});
