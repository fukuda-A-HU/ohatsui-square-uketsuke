// BOOTH 受付モード：プリントキーホルダーだけ・お支払いは BOOTH のみ。node --test test/
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';

// .html は実際のファイルの中身を文字列として読む（受付フォームの配信も確かめるため）
register('data:text/javascript,' + encodeURIComponent(`
import { readFileSync } from 'node:fs';
export async function load(url, context, next) {
  if (url.endsWith('.html')) return { format: 'module', shortCircuit: true, source: 'export default ' + JSON.stringify(readFileSync(new URL(url), 'utf8')) };
  return next(url, context);
}`));
const { default: worker } = await import('../worker/index.js');
const cfg = await import('../worker/config.js');
const { normalizeBoothOrderId } = await import('../worker/lib.js');
const { buildConfirmationMail } = await import('../worker/mail.js');

const read = (f) => readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const html = read('index.html');
const KEY_URL = 'https://booth.pm/ja/items/8560048';

async function api(body, env = {}) {
  const res = await worker.fetch(new Request('https://example.com/api', { method: 'POST', body: JSON.stringify(body) }), env);
  return res.json();
}

// 画像を保存するところまで進める最小の環境（D1 の INSERT の中身を残す）
function fakeEnv() {
  const inserts = [];
  const env = {
    puts: [],
    IMAGES: { put: async (k) => { env.puts.push(k); }, delete: async () => {} },
    DB: {
      prepare: (sql) => ({
        bind: (...args) => ({
          run: async () => { if (/^INSERT INTO orders/.test(sql)) inserts.push({ sql, args }); return { meta: { last_row_id: 1, changes: 1 } }; },
          first: async () => null,
        }),
        first: async () => null,
      }),
    },
    inserts,
  };
  return env;
}
const PNG = 'data:image/png;base64,iVBORw0KGgo=';
const good = {
  productType: 'キーホルダー', paymentMethod: 'booth', orderId: '12345678', name: 'テスト', email: 'a@example.com',
  images: [{ data: PNG, mode: 'フチあり' }, { data: PNG, mode: 'フチあり' }],
};

test('設定：BOOTH 受付中・BOOTH のみ・キーホルダー以外は隠す・期限なし', () => {
  assert.equal(cfg.SALES_MODE, 'booth');
  assert.deepEqual(cfg.ALLOWED_PAYMENT_METHODS, ['booth']);
  assert.deepEqual([...cfg.HIDDEN_PRODUCTS].sort(), Object.keys(cfg.PRICES).filter((p) => p !== 'キーホルダー').sort());
  assert.equal(cfg.EVENT_NAME, 'BOOTH');
  assert.equal(cfg.PHASE_LABELS.booth, 'BOOTH受付');
  assert.ok(cfg.OPEN_FROM.getTime() < Date.now() && Date.now() < cfg.OPEN_UNTIL.getTime());
  assert.equal(cfg.OPEN_UNTIL.getTime(), new Date('2099-12-31T23:59:59+09:00').getTime());
});

test('BOOTH の商品ページ URL は vars BOOTH_ITEM_URL_KEYHOLDER で持ち、boothItemUrl(env, キーホルダー) で取れる', () => {
  assert.equal(cfg.BOOTH_ITEM_URL_VARS['キーホルダー'], 'BOOTH_ITEM_URL_KEYHOLDER');
  assert.equal(cfg.boothItemUrl({ BOOTH_ITEM_URL_KEYHOLDER: KEY_URL }, 'キーホルダー'), KEY_URL);
  assert.equal(cfg.boothItemUrl({}, 'キーホルダー'), '');
  assert.match(read('wrangler.jsonc'), /"BOOTH_ITEM_URL_KEYHOLDER": "https:\/\/booth\.pm\/ja\/items\/8560048"/);
});

test('BOOTH の注文番号：全角数字は半角、前後の空白と先頭の # は除く、数字だけ（1〜20 桁）', () => {
  assert.equal(normalizeBoothOrderId('12345678'), '12345678');
  assert.equal(normalizeBoothOrderId('１２３４５６７８'), '12345678');
  assert.equal(normalizeBoothOrderId('  #12345678  '), '12345678');
  assert.equal(normalizeBoothOrderId('＃１２３　'), '123');
  assert.equal(normalizeBoothOrderId('# 123'), '123');
  assert.equal(normalizeBoothOrderId('1'.repeat(20)), '1'.repeat(20));
  for (const bad of ['', '   ', '#', 'abc', '12a', '1 2', '12-34', '##12', '1'.repeat(21), '12345678.5', null, undefined]) {
    assert.equal(normalizeBoothOrderId(bad), '', String(bad));
  }
});

test('フォームの注文番号の正規化はサーバーと同じ結果になる', () => {
  const m = html.match(/function normalizeBoothOrderId\(s\)\{[\s\S]*?\n\}/);
  assert.ok(m, 'フォームに normalizeBoothOrderId が無い');
  const client = new Function(m[0] + '\nreturn normalizeBoothOrderId;')();
  for (const v of ['12345678', '１２３', ' #99 ', '＃９９', 'abc', '', '1'.repeat(21), '12 3']) {
    assert.equal(client(v), normalizeBoothOrderId(v), JSON.stringify(v));
  }
});

test('/api の GET は phase が booth', async () => {
  const j = await (await worker.fetch(new Request('https://example.com/api'), {})).json();
  assert.equal(j.open, true);
  assert.equal(j.phase, 'booth');
});

test('publicConfig：allowedPaymentMethods と boothItemUrl を返し、Square は使わない（enabled:false）', async () => {
  // Square のトークンがあっても、BOOTH のみならカード欄を読み込ませない
  const c = await api({ action: 'config' }, { SQUARE_ENV: 'production', SQUARE_ACCESS_TOKEN: 'x', BOOTH_ITEM_URL_KEYHOLDER: KEY_URL });
  assert.equal(c.status, 'ok');
  assert.deepEqual(c.allowedPaymentMethods, ['booth']);
  assert.equal(c.boothItemUrl, KEY_URL);
  assert.equal(c.phase, 'booth');
  assert.equal(c.square.enabled, false);
  assert.deepEqual(c.unavailableProducts, cfg.HIDDEN_PRODUCTS);
});

test('BOOTH のみ：カード・現金・クーポンの送信は、カード決済より前に method で断る', async () => {
  const env = fakeEnv();
  for (const paymentMethod of ['card', 'cash', 'coupon']) {
    const r = await api({ ...good, paymentMethod, sourceId: 'cnon:x', couponCode: 'X' }, env);
    assert.deepEqual(r, { status: 'error', code: 'method', message: 'いまはBOOTHでご購入いただいたご注文のみ受け付けています' }, paymentMethod);
  }
  assert.equal(env.puts.length, 0, '画像を保存していない');
  assert.equal(env.inserts.length, 0, '記録していない');
  // 支払い方法が無い／不明なものは、これまでどおり選び直してもらう
  assert.equal((await api({ ...good, paymentMethod: '' }, env)).message, '支払い方法を選んでください');
});

test('BOOTH の許可判定は booth_later（BOOTH 払いの商品）にも同じ条件でかかる', () => {
  const src = read('worker/index.js');
  const i = src.indexOf('const method = boothPay');
  const j = src.indexOf('ALLOWED_PAYMENT_METHODS.includes(method)');
  assert.ok(i > 0 && j > i, 'method を決めた直後に許可を確かめている');
  assert.ok(j < src.indexOf('createCardPayment(env'), 'カード決済より前');
});

test('隠した商品は、これまでどおり送信を断る', async () => {
  for (const productType of cfg.HIDDEN_PRODUCTS) {
    const r = await api({ ...good, productType, paymentMethod: 'booth' }, fakeEnv());
    assert.deepEqual(r, { status: 'error', message: 'この商品はいま受け付けていません' }, productType);
  }
});

test('BOOTH の注文番号：数字でなければ断り、正規化した値を booth_order に保存する', async () => {
  const env = fakeEnv();
  const empty = await api({ ...good, orderId: '  ' }, env);
  assert.equal(empty.message, 'BOOTHの注文番号を入力してください');
  for (const orderId of ['abc', '12-34', '1'.repeat(21), '#']) {
    const r = await api({ ...good, orderId }, env);
    assert.equal(r.code, 'orderId', orderId);
    assert.equal(r.message, 'BOOTHの注文番号は数字で入力してください', orderId);
  }
  assert.equal(env.inserts.length, 0);

  const ok = await api({ ...good, orderId: ' ＃１２３４５６７８ ' }, env);
  assert.equal(ok.status, 'ok', JSON.stringify(ok));
  assert.equal(ok.phase, 'booth');
  assert.equal(ok.paymentMethod, 'booth');
  assert.equal(env.inserts.length, 1);
  const { sql, args } = env.inserts[0];
  const cols = sql.match(/\(([^)]*)\) VALUES/)[1].split(', ');
  const row = Object.fromEntries(cols.map((c, i) => [c, args[i]]));
  assert.equal(row.booth_order, '12345678');
  assert.equal(row.event, 'BOOTH');
  assert.equal(row.phase, 'BOOTH受付');
  assert.equal(row.payment_method, 'BOOTH注文済み');
  assert.equal(row.amount, null);
});

test('受付フォームの配信：BOOTH のみのとき html に booth-only が付き、隠す商品の CSS も入る', async () => {
  const res = await worker.fetch(new Request('https://example.com/'), {});
  const page = await res.text();
  assert.match(page, /<html class="booth-only" lang="ja">/);
  assert.match(page, /label\[data-product="缶バッジ"\]\{display:none!important;\}/);
});

test('フォーム：BOOTH のみのとき、商品選択・支払い欄・価格が隠れ、注文番号欄と案内が出る', () => {
  const css = (sel) => assert.ok(new RegExp('html\\.booth-only ' + sel.replace(/[.#]/g, '\\$&') + '\\b[^{]*\\{[^}]*display:none!important').test(html)
    || new RegExp('html\\.booth-only [^{]*' + sel.replace(/[.#]/g, '\\$&') + '[^{]*\\{[^}]*display:none!important').test(html), sel + ' を隠す CSS がない');
  for (const sel of ['#productCard', '.price-line', '#paymentModes', '#couponWrap', '#cardWrap', '#boothPayWrap']) css(sel);
  assert.match(html, /<div class="card" id="productCard">\s*<p class="step">STEP 0/);
  assert.match(html, /html\.booth-only #boothGuide\{display:block;\}/);
  // 注文番号欄（必須・placeholder・補足）。隠す対象に入っていない
  assert.match(html, /<label>BOOTHの注文番号 <span class="req">必須<\/span><\/label>\s*<input[^>]*id="orderId"[^>]*placeholder="例：12345678"/);
  assert.match(html, /BOOTHの購入完了画面や購入履歴に表示される注文番号です。/);
  assert.ok(!/#orderIdWrap[^{]*\{[^}]*none/.test(html));
  // 案内
  assert.match(html, /BOOTHでご購入いただいた方の画像入稿フォームです/);
  assert.match(html, /<li>BOOTHで購入する<\/li>\s*<li>購入完了画面の「注文番号」を控える<\/li>\s*<li>このフォームから、表面・裏面の画像と注文番号を送る<\/li>/);
  assert.match(html, /まだご購入でない方は、先にBOOTHでご購入ください。/);
  assert.match(html, /id="boothGuideLink"[^>]*target="_blank" rel="noopener"/);
  // 送信ボタンと、BOOTH のみのときは支払い方法を BOOTH に固定
  assert.match(html, /submitBtn\.textContent = boothOnly\(\) \? '画像を送信する'/);
  assert.match(html, /function effectiveMethod\(\)\{ if\(boothOnly\(\)\) return 'booth';/);
  assert.match(html, /boothOnly\(\) \? 'BOOTHの注文番号' : 'お支払い方法'/);
  // 完了画面（BOOTH 受付）
  assert.match(html, /res\.phase==='booth'\)\{\s*html\+='BOOTHのご注文と照合して製作し、<br>BOOTHから発送します。';/);
});

test('フォーム：BOOTH のみのとき Square の SDK を読み込まない・初期化しない', () => {
  assert.ok(!/<script[^>]*squarecdn/.test(html), 'SDK を静的に読み込んでいる');
  const ret = html.indexOf('if(boothOnly()) return;');
  assert.ok(ret > 0, 'BOOTH のみなら initPayments を抜ける処理がない');
  assert.ok(ret < html.indexOf('web.squarecdn.com'), 'SDK の読み込みより前に抜けている');
  assert.ok(ret < html.indexOf('window.Square.payments'), '初期化より前に抜けている');
  assert.ok(ret < html.indexOf("disableCardOption('現在カード決済は準備中です"), '「カード決済は準備中」を出す前に抜けている');
  // 設定が届く前でもカード欄を初期化しない（サーバーが付けた booth-only で allowedMethods を ['booth'] にする）
  assert.match(html, /let allowedMethods = document\.documentElement\.classList\.contains\('booth-only'\) \? \['booth'\]/);
});

test('フォーム：電子タグの説明・フチの選択・メール必須・X・Discord はそのまま', () => {
  assert.match(html, /id="nfcCard"/);
  assert.match(html, /nfcCard'\)\.style\.display = keychain \? 'block' : 'none'/);
  assert.match(html, /id="email"[^>]*required/);
  assert.match(html, /id="xAccount"/);
  assert.match(html, /id="discord"/);
});

test('受付完了メール：BOOTH 受付では会場・ブース・当日の案内を出さず、BOOTH の注文と照合して発送する旨を書く', () => {
  const m = buildConfirmationMail({
    name: 'あくん', receiptNo: '221200-ABCD', productType: 'キーホルダー', mode: 'フチあり', method: 'booth', orderId: '12345678', phase: 'booth',
  });
  for (const w of ['会場', 'ブース', '当日', 'スタッフ', '事前受付', '現金', 'VketReal', '前日までに', 'お受け取り']) assert.ok(!m.body.includes(w), w);
  assert.ok(m.body.includes('BOOTHの注文番号：12345678'));
  assert.ok(m.body.includes('BOOTHのご注文（注文番号 12345678）と照合して製作し、BOOTHから発送します。'));
  assert.equal(m.subject, '【A-kun Factory】画像を受け付けました（受付番号 221200-ABCD）');
  // イベント（当日受付）の BOOTH 注文済みは、これまでどおり
  const v = buildConfirmationMail({ name: 'あくん', receiptNo: '1', productType: 'キーホルダー', mode: 'フチあり', method: 'booth', orderId: '1', phase: 'venue' });
  assert.ok(v.body.includes('BOOTHのご注文と照合して製作します。'));
  assert.ok(!v.body.includes('発送'));
});

test('/admin：注文一覧に boothOrder を返し、詳細に「BOOTH注文番号」を出す', async () => {
  const row = { id: 1, created_at: '2026-12-22T00:00:00.000Z', receipt_no: '221200-ABCD', name: 'あくん', product_type: 'キーホルダー',
    payment_method: 'BOOTH注文済み', amount: null, booth_order: '12345678', images: '[]', event: 'BOOTH', phase: 'BOOTH受付' };
  const DB = { prepare: () => ({ bind: () => ({ all: async () => ({ results: [row, { ...row, id: 2, receipt_no: '221200-EFGH', booth_order: '' }] }) }) }) };
  const r = await api({ action: 'admin_list', adminPassword: 'pw' }, { DB, ADMIN_PASSWORD: 'pw' });
  assert.equal(r.status, 'ok');
  assert.deepEqual(r.orders.map((o) => o.boothOrder), ['12345678', '']);
  const admin = read('admin.html');
  assert.match(admin, /boothOrder: String\(j\.boothOrder \|\| ''\)\.trim\(\)/);
  assert.match(admin, /add\('支払い', pay\);\s*if \(o\.boothOrder\) add\('BOOTH注文番号', o\.boothOrder\);/);
});
