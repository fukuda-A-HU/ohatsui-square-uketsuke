// 連絡先はメールアドレスが必須、X アカウントと Discord は任意。フォームのタイトルは商品に関係なく固定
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
const { normalizeDiscord } = await import('../worker/lib.js');
const { HIDDEN_PRODUCTS } = await import('../worker/config.js');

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

test('お名前・ハンドルネームとメールアドレスは必須、X アカウント・Discord・備考は任意で「（任意）」は付けない', () => {
  assert.match(html, /<label>お名前・ハンドルネーム <span class="req">必須<\/span><\/label>\s*<input[^>]*id="buyerName"[^>]*required/);
  assert.match(html, /<label>メールアドレス <span class="req">必須<\/span><\/label>/);
  assert.match(html, /id="email"[^>]*required/);
  const formCard = html.slice(html.indexOf('id="formCard"'), html.indexOf('id="payCard"'));
  assert.ok(!formCard.includes('（任意）'), 'ご注文情報に「（任意）」が残っている');
  // 必須の印はお名前とメールアドレス（と、名刺入れのときだけ出す参考画像）
  assert.equal((formCard.match(/class="req"/g) || []).length, 3);
  assert.equal((formCard.match(/class="req" id="refReq"/g) || []).length, 1);
  assert.match(html, /<label>備考・ご要望<\/label>/);
  assert.match(html, /ご入力のメールアドレスに、受付番号をお送りします。/);
  assert.match(html, /<label>Xアカウント<\/label>\s*<input[^>]*id="xAccount"/);
  assert.match(html, /<label>Discordのユーザー名<\/label>\s*<input[^>]*id="discord"/);
  assert.ok(!/id="(xAccount|discord)"[^>]*required/.test(html));
  assert.match(html, /メールが届かなかった場合などには、XかDiscordのDMでご連絡させていただきます。/);
});

test('Discord のユーザー名をそろえる', () => {
  assert.equal(normalizeDiscord('@Akun_0123'), 'akun_0123');
  assert.equal(normalizeDiscord(' a.kun '), 'a.kun');
  assert.equal(normalizeDiscord('あくん#1234'), 'あくん#1234');
  assert.equal(normalizeDiscord('a'), '');
  assert.equal(normalizeDiscord('a..b'), '');
  assert.equal(normalizeDiscord('あくん'), '');
  assert.equal(normalizeDiscord('https://discord.com/users/1'), '');
});

test('サーバーもメールアドレスがない注文・形式が違う注文を受け付けない', async (t) => {
  const open = await (await worker.fetch(new Request('https://example.com/api'), {})).json();
  if (!open.open) return t.skip('受付期間外');
  // いまは BOOTH のみ受け付けるので、BOOTH 払いで確かめる（カード払いは別のテストで method として断られる）
  const base = { productType: 'キーホルダー', paymentMethod: 'booth', orderId: '12345678', name: 'テスト', images: [] };
  const noName = await submit({ ...base, name: '  ', email: 'a@example.com' });
  assert.equal(noName.code, 'name');
  assert.equal(noName.message, 'お名前・ハンドルネームを入力してください');
  const noMail = await submit({ ...base, xAccount: '@akun' });
  assert.equal(noMail.code, 'email');
  assert.equal(noMail.message, 'メールアドレスを入力してください');
  const bad = await submit({ ...base, email: 'not-mail' });
  assert.equal(bad.code, 'email');
  const badX = await submit({ ...base, email: 'a@example.com', xAccount: 'x.com/' });
  assert.equal(badX.code, 'contact');
  const badDiscord = await submit({ ...base, email: 'a@example.com', discord: 'あくん' });
  assert.equal(badDiscord.code, 'contact');
});

test('discord 列がまだない D1 でも、Discord を備考に入れて記録し直す', () => {
  const src = readFileSync(new URL('../worker/index.js', import.meta.url), 'utf8');
  assert.match(src, /if \(\/discord\/i\.test\(/);
  assert.match(src, /'Discord: ' \+ d/);
  const mig = readFileSync(new URL('../migrations/0004_discord.sql', import.meta.url), 'utf8');
  assert.match(mig, /ALTER TABLE orders ADD COLUMN discord TEXT NOT NULL DEFAULT ''/);
});

test('事前受付の案内に BOOTH 払いの但し書きを出さない', () => {
  assert.ok(!html.includes('（むにゅっとキーホルダーはBOOTHでのお支払いです）'));
});

test('むにゅっとキーホルダーの切り抜きにも枠線を描く', () => {
  assert.match(html, /else if\(isWide\(\)\) drawWideFrame\(\);/);
  assert.match(html, /function drawWideFrame\(\)\{[\s\S]*?setLineDash\(\[6,4\]\)/);
});

test('むにゅっとキーホルダーは塗り足し上下左右 100px 込みの 1400×1100px で保存し、点線は仕上がり線', () => {
  assert.match(html, /const WIDE_BLEED = 100;/);
  assert.match(html, /const WIDE_DP_W = 400, WIDE_DP_H = 300, WIDE_SCALE = 3;/);
  assert.match(html, /out\.width=WIDE_SAVE_W; out\.height=WIDE_SAVE_H;/);
  assert.match(html, /\.stage\.landscape\{aspect-ratio:1400\/1100;\}/);
  assert.match(html, /function drawWideFrame\(\)\{\s*const W=canvas\.width, H=canvas\.height, v=WIDE_INSET;/);
});

// BOOTH 受付中（phase 'booth'）は事前受付がないのでスキップされる。イベントに戻すと動く
test('事前受付中は、ゆるくる工房さんの商品（むにゅっとキーホルダー・名刺入れ）をフォームに出さず、送られても断る', async (t) => {
  const open = await (await worker.fetch(new Request('https://example.com/api'), {})).json();
  if (!open.open || open.phase !== 'preorder') return t.skip('事前受付中ではない');
  const cfg = await submit({ action: 'config' });
  for (const p of ['むにゅっとキーホルダー', '名刺入れ']) {
    assert.ok(cfg.unavailableProducts.includes(p), p);
    const r = await submit({ productType: p, name: 'テスト', email: 'a@example.com', images: [] });
    assert.equal(r.code, 'preorder', p);
  }
  for (const p of ['キーホルダー', 'ステッカー', '写真入れ替え']) assert.ok(!cfg.unavailableProducts.includes(p), p);
});

test('?preview=venue で当日受付の見た目にできる（事前受付中は送信ボタンを止める）', async (t) => {
  assert.match(html, /const previewVenue = new URLSearchParams\(location\.search\)\.get\('preview'\) === 'venue';/);
  assert.match(html, /isPreorder = appConfig\.phase==='preorder' && !previewVenue;/);
  assert.match(html, /previewBlocked = previewVenue && appConfig\.phase==='preorder';/);
  assert.match(html, /submitBtn\.disabled=!agreeTerms\.checked \|\| previewBlocked \|\|/);
  assert.match(html, /if\(previewBlocked\)\{alert\('確認用の表示のため、送信できません'\);return;\}/);
  assert.match(html, /当日受付の画面を確認するための表示です。/);
  const cfg = await submit({ action: 'config' });
  if (cfg.status !== 'ok') return t.skip('受付期間外');
  assert.deepEqual(cfg.venueUnavailableProducts, HIDDEN_PRODUCTS); // BOOTH 受付中はキーホルダー以外すべて
});
