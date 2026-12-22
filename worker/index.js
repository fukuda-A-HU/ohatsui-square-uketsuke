/**
 * 画像受付＋Square決済 — Cloudflare Workers 版（もとは gas/コード.gs）
 *
 *   GET  /               … 受付フォーム（index.html）。REQUIRE_ACCESS_PASSWORD が true ならパスワード入口（gate.html）。
 *                          期間外は終了ページ（closed.html）
 *   POST /api            … フォームと印刷アプリからの操作（{ action, ... } の JSON）
 *                          page   … パスワードが合えば受付フォーム本体（index.html）を返す
 *                          config … 決済フォームの初期化に要る公開情報
 *                          （action なし）… 注文の送信
 *                          admin_* … 印刷アプリ用（ADMIN_PASSWORD）。GAS と同じ形で返す
 *   GET  /api            … 疎通確認
 *   /gmail               … 受付完了メールの送信元（Gmail）をつなぐページ（ADMIN_PASSWORD）
 *   /yurukuru            … ゆるくる工房さん向けの注文状況ページ（YURUKURU_PASSWORD。むにゅっとキーホルダー・名刺入れだけ）
 *   /admin/              … 注文管理画面（注文の一覧・返金・現金の受け取り記録）。Cloudflare Access の内側に置き、
 *                          Worker でも Access の JWT と ADMIN_EMAILS（secret）を確かめる。通らなければ 403
 *     POST /admin/api          … { action: list | refund | payment }
 *     GET  /admin/image/<id>   … 受付画像（R2）
 *
 * 記録は D1（orders）、画像は R2。秘密は wrangler secret put で入れる（README 参照）
 */
import gateHtml from '../gate.html';
import formHtml from '../index.html';
import closedHtml from '../closed.html';
import yurukuruHtml from '../yurukuru.html';
import adminHtml from '../admin.html';
import {
  OPEN_FROM, PREORDER_UNTIL, OPEN_UNTIL, EVENT_NAME, PRICES, PAYMENT_LABELS, PHASE_LABELS,
  IMAGE_MAX_BYTES, REQUIRE_ACCESS_PASSWORD, HIDDEN_PRODUCTS, MULTI_PRODUCTS, MAX_QUANTITY,
  PRODUCT_LABELS, NO_BORDER_PRODUCTS, VENUE_ONLY_PRODUCTS, BOOTH_PAY_PRODUCTS, boothItemUrl,
  REFERENCE_IMAGE_PRODUCTS, REFERENCE_ONLY_PRODUCTS, MAX_REFERENCE_IMAGES,
  YURUKURU_PRODUCTS, SAMPLE_RECEIPT_PREFIX, SALES_MODE, ALLOWED_PAYMENT_METHODS,
} from './config.js';
import {
  json, html, sameText, newReceiptNo, isEmail, normalizeXAccount, normalizeDiscord, toBase64, collectImages, collectReferenceImages, summarizeModes, orderImages, normalizeBoothOrderId,
} from './lib.js';
import {
  isProduction, squareIds, squareReady, createCardPayment, createCashPayment, refundPayment, paidByReference,
} from './square.js';
import { buildConfirmationMail, sendMail, gmailPage } from './mail.js';
import { adminEmail } from './access.js';

const isOpen = () => { const now = Date.now(); return now >= OPEN_FROM.getTime() && now <= OPEN_UNTIL.getTime(); };
const isHidden = (p) => HIDDEN_PRODUCTS.includes(p);

// BOOTH 受付（SALES_MODE = 'booth'）は 'booth'。事前受付・当日受付の判定は使わない
const currentPhase = () => (SALES_MODE === 'booth' ? 'booth' : (Date.now() < PREORDER_UNTIL.getTime() ? 'preorder' : 'venue'));

/** BOOTH だけで受け付けるか（カード・現金・クーポンの欄と商品選択を出さない） */
const isBoothOnly = () => ALLOWED_PAYMENT_METHODS.length === 1 && ALLOWED_PAYMENT_METHODS[0] === 'booth';

/** いま受け付けない商品（隠す商品と、事前受付中の当日限定の商品） */
const unavailableProducts = () => [...HIDDEN_PRODUCTS, ...(currentPhase() === 'preorder' ? VENUE_ONLY_PRODUCTS : [])];

/**
 * 受付フォーム本体。いま受け付けない商品の選択肢は CSS で消す（HTML 側はそのまま残す）。
 * previewVenue（URL に ?preview=venue）なら、時刻に関係なく当日受付の見た目にする（送信できるかは時刻で決まる）
 */
function formPage(previewVenue = false) {
  const hidden = previewVenue ? HIDDEN_PRODUCTS : unavailableProducts();
  let out = formHtml;
  // BOOTH のみのときは、読み込み直後から支払い欄・商品選択を出さない（フォーム側の html.booth-only の CSS）
  if (isBoothOnly()) out = out.replace('<html', '<html class="booth-only"');
  if (!hidden.length) return out;
  const css = hidden.map((p) => `label[data-product="${p}"]{display:none!important;}`).join('');
  return out.replace('</head>', `<style>${css}</style>\n</head>`);
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    try {
      if (path === '/' || path === '/index.html') {
        if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405 });
        if (REQUIRE_ACCESS_PASSWORD) return html(Date.now() > OPEN_UNTIL.getTime() ? closedHtml : gateHtml);
        return html(isOpen() ? formPage(url.searchParams.get('preview') === 'venue') : closedHtml);
      }
      if (path === '/api' || path === '/api/') return await apiEntry(request, env);
      if (path === '/gmail' || path === '/gmail/callback') return await gmailPage(request, env, url);
      if (path === '/yurukuru' || path === '/yurukuru/') {
        if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405 });
        return html(yurukuruHtml);
      }
      if (path === '/admin' || path.startsWith('/admin/')) return await adminWeb(request, env, url);
      return new Response('Not Found', { status: 404 });
    } catch (e) {
      console.error(e && e.stack || e);
      return json({ status: 'error', message: 'エラーが起きました' }, { status: 500 });
    }
  },
};

async function apiEntry(request, env) {
  if (request.method === 'GET') {
    return json({ status: 'ok', message: 'receiver is running', open: isOpen(), phase: isOpen() ? currentPhase() : '' });
  }
  if (request.method !== 'POST') return new Response(null, { status: 405 });
  let data;
  try {
    data = JSON.parse(await request.text() || '{}');
  } catch (e) {
    return json({ status: 'error', message: '送られた内容が読めません' }, { status: 400 });
  }
  try {
    // 印刷アプリ用の管理 API。受付期間に関係なく、ADMIN_PASSWORD で守る
    if (String(data.action || '').startsWith('admin_')) return json(await handleAdmin(data, env));
    // ゆるくる工房さん向けの注文状況。受付期間に関係なく、YURUKURU_PASSWORD で守る
    if (String(data.action || '').startsWith('partner_')) return json(await handlePartner(data, env));

    if (REQUIRE_ACCESS_PASSWORD && (!env.ACCESS_PASSWORD || !sameText(data.password, env.ACCESS_PASSWORD))) {
      return json({ status: 'error', code: 'auth', message: 'パスワードが違います' });
    }
    if (!isOpen()) return json({ status: 'error', code: 'closed', message: '受付期間外です' });
    if (data.action === 'page') return json({ status: 'ok', html: formPage() });
    if (data.action === 'config') return json(publicConfig(env));
    return json(await handleSubmit(data, env));
  } catch (e) {
    console.error(e && e.stack || e);
    return json({ status: 'error', message: 'エラーが起きました：' + String(e && e.message || e).slice(0, 200) });
  }
}

/** ブラウザに渡してよい情報だけ（アクセストークンは返さない） */
function publicConfig(env) {
  const ids = squareIds(env);
  return {
    status: 'ok',
    prices: PRICES,
    productLabels: PRODUCT_LABELS,
    unavailableProducts: unavailableProducts(),
    venueUnavailableProducts: HIDDEN_PRODUCTS, // 当日受付の見た目を確かめる表示（?preview=venue）で隠す商品
    multiProducts: MULTI_PRODUCTS,
    boothPayProducts: BOOTH_PAY_PRODUCTS,
    boothItemUrl: boothItemUrl(env, 'キーホルダー'),
    allowedPaymentMethods: ALLOWED_PAYMENT_METHODS,
    referenceImageProducts: REFERENCE_IMAGE_PRODUCTS,
    referenceOnlyProducts: REFERENCE_ONLY_PRODUCTS,
    maxReferenceImages: MAX_REFERENCE_IMAGES,
    maxQuantity: MAX_QUANTITY,
    openUntil: OPEN_UNTIL.toISOString(),
    phase: currentPhase(),
    preorderUntil: PREORDER_UNTIL.toISOString(),
    square: {
      env: isProduction(env) ? 'production' : 'sandbox',
      appId: ids.appId,
      locationId: ids.locationId,
      // BOOTH のみのときはカード欄を読み込まない
      enabled: ALLOWED_PAYMENT_METHODS.includes('card') && !!(ids.appId && squareReady(env)),
    },
  };
}

/** クーポンコードの照合。COUPON_CODES はカンマか改行区切り。未設定ならどれも通さない */
function couponMatches(env, input) {
  const code = String(input || '').trim();
  if (!code) return false;
  const codes = String(env.COUPON_CODES || '').split(/[\s,]+/).filter(Boolean);
  let ok = false;
  for (const c of codes) if (sameText(code, c)) ok = true;
  return ok;
}

async function handleSubmit(data, env) {
  const productType = Object.keys(PRICES).includes(data.productType) ? data.productType : 'キーホルダー';
  if (isHidden(productType)) return { status: 'error', message: 'この商品はいま受け付けていません' };
  if (VENUE_ONLY_PRODUCTS.includes(productType) && currentPhase() === 'preorder') {
    return { status: 'error', code: 'preorder', message: (PRODUCT_LABELS[productType] || productType) + 'は当日受付（開場後）のみです' };
  }
  const multi = MULTI_PRODUCTS.includes(productType); // 枚数を選べる商品
  // BOOTH で支払う商品は、送られた支払い方法に関係なく「BOOTH（購入待ち）」。ほかの商品では選べない
  // （1回の注文は1商品なので、BOOTH 払いの商品とほかの商品が同じ注文に混ざることはない）
  const boothPay = BOOTH_PAY_PRODUCTS.includes(productType);
  const method = boothPay ? 'booth_later'
    : (['card', 'cash', 'booth', 'coupon'].includes(data.paymentMethod) ? data.paymentMethod : '');
  if (!method) return { status: 'error', message: '支払い方法を選んでください' };
  // 受け付けない支払い方法は、カード決済・Square より前にここで止める（BOOTH 払いの商品の booth_later も同じ）
  if (!ALLOWED_PAYMENT_METHODS.includes(method)) {
    return { status: 'error', code: 'method', message: 'いまはBOOTHでご購入いただいたご注文のみ受け付けています' };
  }

  // 受付区分ごとの制限（ブラウザ側の表示に関係なく、ここで必ず止める）
  const phase = currentPhase();
  const email = String(data.email || '').trim();
  // お名前・ハンドルネームは必須
  if (!String(data.name || '').trim()) return { status: 'error', code: 'name', message: 'お名前・ハンドルネームを入力してください' };
  // メールアドレスはいつでも必須（受付番号をメールで送るため）
  if (!email) return { status: 'error', code: 'email', message: 'メールアドレスを入力してください' };
  if (!isEmail(email)) return { status: 'error', code: 'email', message: 'メールアドレスの形式が正しくありません' };
  // Discord と X アカウントは任意（メールが届かなかったときなどに DM で連絡する）
  const xRaw = String(data.xAccount || '').trim();
  const xAccount = normalizeXAccount(xRaw);
  if (xRaw && !xAccount) return { status: 'error', code: 'contact', message: 'Xアカウントの形式が正しくありません（例：@akun）' };
  const discordRaw = String(data.discord || '').trim();
  const discord = normalizeDiscord(discordRaw);
  if (discordRaw && !discord) return { status: 'error', code: 'contact', message: 'Discordのユーザー名の形式が正しくありません（例：akun_0123）' };
  // クーポンは決済なし（0円）。コードは secret COUPON_CODES にだけ置き、ここで照合する
  if (method === 'coupon' && !couponMatches(env, data.couponCode)) {
    return { status: 'error', code: 'coupon', message: 'クーポンコードが正しくありません' };
  }
  if (phase === 'preorder') {
    if (method !== 'card' && method !== 'coupon' && method !== 'booth_later') {
      return { status: 'error', code: 'preorder', message: '事前受付はクレジットカード払いのみです' };
    }
  }
  // BOOTH の注文番号：全角数字を半角に、前後の空白と先頭の # を除き、数字だけ（1〜20 桁）にする
  const boothOrderId = method === 'booth' ? normalizeBoothOrderId(data.orderId) : '';
  if (method === 'booth' && !String(data.orderId || '').trim()) return { status: 'error', message: 'BOOTHの注文番号を入力してください' };
  if (method === 'booth' && !boothOrderId) return { status: 'error', code: 'orderId', message: 'BOOTHの注文番号は数字で入力してください' };
  if (method === 'card' && !data.sourceId) return { status: 'error', message: 'カード情報が読み取れませんでした' };

  // 画像（1枚ごとにフチあり／フチなし）。枚数ぶんの金額になる。参考画像だけの商品（名刺入れ）には切り抜く画像がない
  const referenceOnly = REFERENCE_ONLY_PRODUCTS.includes(productType);
  const collected = referenceOnly ? { images: [] } : collectImages(data, productType, {
    multi, noBorder: NO_BORDER_PRODUCTS.includes(productType), maxQuantity: MAX_QUANTITY, maxBytes: IMAGE_MAX_BYTES,
  });
  if (collected.error) return { status: 'error', message: collected.error };
  // 参考画像（印刷には使わない）。送れない商品では無視する
  const refs = REFERENCE_IMAGE_PRODUCTS.includes(productType)
    ? collectReferenceImages(data, { required: referenceOnly, max: MAX_REFERENCE_IMAGES, maxBytes: IMAGE_MAX_BYTES })
    : { images: [] };
  if (refs.error) return { status: 'error', message: refs.error };
  const quantity = referenceOnly ? 1 : collected.images.length;
  if (multi && data.quantity != null && Number(data.quantity) !== quantity) {
    return { status: 'error', message: '枚数と画像の数が合っていません。ページを読み込み直してもう一度お試しください' };
  }
  const mode = summarizeModes(collected.images);
  const total = PRICES[productType] * (multi ? quantity : 1);
  const amount = method === 'coupon' ? 0 : total;
  const receiptNo = newReceiptNo();
  const name = String(data.name || '').slice(0, 100);
  const orderId = method === 'booth' ? boothOrderId : String(data.orderId || '').slice(0, 100);
  const note = String(data.note || '').slice(0, 2000);

  // 1) 画像を先に保存（決済が失敗したら消す）
  const images = [...collected.images, ...refs.images].map((im) => ({ ...im, id: receiptNo + '-' + im.suffix }));
  const removeImages = () => env.IMAGES.delete(images.map((im) => im.id)).catch(() => {});
  try {
    for (const im of images) {
      await env.IMAGES.put(im.id, im.bytes, {
        httpMetadata: { contentType: im.type },
        customMetadata: { receiptNo, name, mode: im.mode, productType, side: im.label },
      });
    }
  } catch (e) {
    await removeImages();
    throw e;
  }
  const frontId = images[0].id;
  const backId = productType === 'キーホルダー' ? images[1].id : '';

  // 2) カード払いなら Square で決済
  let payment = null;
  if (method === 'card') {
    const result = await createCardPayment(env, {
      sourceId: String(data.sourceId),
      idempotencyKey: String(data.idempotencyKey || crypto.randomUUID()).slice(0, 45),
      amount,
      referenceId: receiptNo,
      note: productType + (multi ? ' ×' + quantity : '') + ' / ' + name + ' / 受付番号 ' + receiptNo + ' / ' + PHASE_LABELS[phase],
      email,
    });
    if (!result.ok) {
      await removeImages();
      return { status: 'error', code: 'payment', message: 'カード決済に失敗しました：' + result.message };
    }
    payment = result.payment;
  }

  // 3) 記録（画像と決済は完了しているので、記録に失敗しても成功を返す）
  const rec = {
    created_at: new Date().toISOString(), event: EVENT_NAME, receipt_no: receiptNo, name, booth_order: orderId,
    email, note, front_id: frontId, back_id: backId, border_mode: mode, product_type: productType,
    quantity, images: JSON.stringify(images.map((im) => ({ id: im.id, label: im.label, mode: im.mode }))),
    payment_method: PAYMENT_LABELS[method], amount: method === 'booth' ? null : amount,
    square_payment_id: payment ? payment.id : '',
    payment_status: payment ? payment.status
      : (method === 'cash' ? '未収' : (method === 'coupon' ? '無料' : (method === 'booth_later' ? '購入待ち' : ''))),
    square_receipt: payment ? (payment.receipt_url || '') : '',
    x_account: xAccount, discord, phase: PHASE_LABELS[phase],
  };
  let orderRowId = null;
  try {
    const cols = Object.keys(rec);
    const r = await env.DB.prepare(`INSERT INTO orders (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
      .bind(...cols.map((c) => rec[c])).run();
    orderRowId = r.meta.last_row_id;
  } catch (e) {
    // マイグレーション 0004（discord 列）より前の D1 でも記録を落とさない：Discord は備考に入れて記録し直す
    if (/discord/i.test(String(e && e.message || e))) {
      try {
        const { discord: d, ...rest } = rec;
        if (d) rest.note = (rest.note ? rest.note + '\n' : '') + 'Discord: ' + d;
        const cols = Object.keys(rest);
        const r = await env.DB.prepare(`INSERT INTO orders (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
          .bind(...cols.map((c) => rest[c])).run();
        orderRowId = r.meta.last_row_id;
      } catch (e2) {
        console.error('記録に失敗しました', JSON.stringify(rec), e2 && e2.stack || e2);
      }
    } else {
      // 記録に失敗しても、Square とログ（Workers Logs）には残る
      console.error('記録に失敗しました', JSON.stringify(rec), e && e.stack || e);
    }
  }

  // 4) 受付完了メール（メールアドレスがあるときだけ。送れなくても注文は成功扱い）
  let mailSent = false;
  if (isEmail(email)) {
    try {
      const mail = buildConfirmationMail({
        name, receiptNo, productType, mode, quantity: multi ? quantity : 0, method, amount, orderId,
        receiptUrl: payment ? (payment.receipt_url || '') : '',
        note, phase, boothItemUrl: boothItemUrl(env, productType), referenceCount: refs.images.length,
      });
      await sendMail(env, email, mail.subject, mail.body);
      mailSent = true;
    } catch (e) {
      console.log('受付完了メールの送信に失敗しました', receiptNo, String(e && e.message || e));
    }
    if (orderRowId) await env.DB.prepare('UPDATE orders SET mail_status = ? WHERE id = ?').bind(mailSent ? '送信済み' : '失敗', orderRowId).run().catch(() => {});
  }

  return {
    status: 'ok', mailSent, phase, receiptNo, paymentMethod: method, quantity,
    amount: method === 'booth' ? 0 : amount,
    paymentStatus: payment ? payment.status : '',
    receiptUrl: payment ? (payment.receipt_url || '') : '',
    boothItemUrl: method === 'booth_later' ? boothItemUrl(env, productType) : '',
  };
}

// ───────────── 印刷アプリ用の管理 API（GAS と同じ形） ─────────────
// row は orders.id。images は印刷する画像のリスト [{ fileId（R2 のキー）, label, mode }]。
// frontId / backId / mode は以前の印刷アプリ向けに残してある

async function handleAdmin(data, env) {
  if (!env.ADMIN_PASSWORD || !sameText(data.adminPassword, env.ADMIN_PASSWORD)) {
    return { status: 'error', code: 'auth', message: '管理用パスワードが違います' };
  }
  switch (data.action) {
    case 'admin_list': return adminList(env);
    case 'admin_image': return adminImage(env, String(data.fileId || ''));
    case 'admin_mark': return { status: 'error', message: '印刷状況は記録しなくなりました' };
    case 'admin_refund': return adminRefund(env, Number(data.row), String(data.receiptNo || ''));
    case 'admin_payment': return adminPayment(env, Number(data.row), String(data.receiptNo || ''), data.paid === true);
    default: return { status: 'error', message: '不明な操作です' };
  }
}

/** 受付一覧。決済IDは返さない（連絡先は管理画面と印刷アプリで見せるため返す）。画面確認用のサンプル注文（受付番号 SAMPLE-…）は出さない */
async function adminList(env) {
  const { results } = await env.DB.prepare('SELECT * FROM orders WHERE receipt_no NOT LIKE ? ORDER BY id')
    .bind(SAMPLE_RECEIPT_PREFIX + '%').all();
  const orders = results.map((r) => ({
    row: r.id, at: r.created_at, receiptNo: r.receipt_no, name: r.name, note: r.note,
    productType: r.product_type, mode: r.border_mode, payment: r.payment_method, amount: Number(r.amount) || 0,
    paymentStatus: r.payment_status, frontId: r.front_id, backId: r.back_id,
    images: orderImages(r), quantity: Number(r.quantity) || 1,
    email: r.email || '', xAccount: r.x_account, discord: r.discord || '', phase: r.phase, event: r.event,
    boothOrder: r.booth_order || '',
  }));
  // 支払い状況は Square だけで持つ。受付番号（reference_id）で照合する。BOOTH は Square を通らないので支払い済み。
  // BOOTH（購入待ち）は BOOTH 側で確かめるので、ここでは確認できない（null）
  let oldest = null;
  for (const o of orders) { const d = new Date(o.at); if (!isNaN(d) && (!oldest || d < oldest)) oldest = d; }
  const known = orders.length
    ? await paidByReference(env, oldest ? new Date(oldest.getTime() - 24 * 3600 * 1000) : null)
    : { ok: true, paid: {} };
  for (const o of orders) {
    o.paid = (o.payment === PAYMENT_LABELS.booth || o.payment === PAYMENT_LABELS.coupon) ? true
      : (o.payment === PAYMENT_LABELS.booth_later ? null : (known.ok ? !!known.paid[o.receiptNo] : null));
  }
  return { status: 'ok', orders, squareOk: known.ok, squareError: known.ok ? '' : known.message };
}

/** 受付の画像だけを base64 で返す */
async function adminImage(env, fileId) {
  if (!/^\d{6}-[0-9A-F]{4}-([FB]|\d{1,2}|R\d)$/.test(fileId)) return { status: 'error', message: 'ファイルIDが不正です' };
  return imagePayload(env, fileId);
}

/** R2 の画像を base64 で返す（fileId は呼ぶ側で確かめておく） */
async function imagePayload(env, fileId) {
  const obj = await env.IMAGES.get(fileId);
  if (!obj) return { status: 'error', message: '画像が見つかりません' };
  const bytes = new Uint8Array(await obj.arrayBuffer());
  const m = obj.customMetadata || {};
  const ext = (obj.httpMetadata && obj.httpMetadata.contentType || '').includes('jpeg') ? 'jpg' : 'png';
  return {
    status: 'ok', fileId,
    name: [m.receiptNo || fileId, m.name || 'noname', m.side || '', m.mode || ''].filter(Boolean).join('_') + '.' + ext,
    mimeType: (obj.httpMetadata && obj.httpMetadata.contentType) || 'image/png',
    data: toBase64(bytes),
  };
}

async function findOrder(env, row, receiptNo) {
  if (!(row >= 1)) return { error: '行番号が範囲外です' };
  const o = await env.DB.prepare('SELECT * FROM orders WHERE id = ?').bind(row).first();
  if (!o) return { error: '行番号が範囲外です' };
  if (o.receipt_no !== receiptNo) return { error: '受付番号が一致しません（行が変わった可能性があります）' };
  return { order: o };
}

/**
 * 会場払い（現金）の受け取りを Square に記録する（支払い状況は Square だけで持つ）。
 * 冪等キーを受付番号から作るので、二度押しても Square の支払いは 1 件。取り消しは返金。
 */
async function adminPayment(env, row, receiptNo, paid) {
  if (!paid) return { status: 'error', message: '取り消すときは返金してください（返金すると未収に戻ります）' };
  const f = await findOrder(env, row, receiptNo);
  if (f.error) return { status: 'error', message: f.error };
  const o = f.order;
  if (o.payment_method !== PAYMENT_LABELS.cash) return { status: 'error', message: '会場払い（現金）の注文ではありません' };
  const since = new Date(new Date(o.created_at).getTime() - 24 * 3600 * 1000);
  const known = await paidByReference(env, since);
  if (!known.ok) return { status: 'error', message: 'Square の決済を確認できません: ' + known.message };
  if (known.paid[receiptNo]) return { status: 'ok', row, paid: true, paymentId: known.paid[receiptNo].id, already: true };
  const amount = Number(o.amount);
  if (!(amount > 0)) return { status: 'error', message: '金額が読めません' };
  const result = await createCashPayment(env, receiptNo, amount, o.event, known.refunded[receiptNo] || 0);
  if (!result.ok) return { status: 'error', message: 'Square に記録できませんでした: ' + result.message };
  return { status: 'ok', row, paid: true, paymentId: result.payment.id };
}

/** 注文の Square の支払いを返金する（カード・現金とも。残りの全額） */
async function adminRefund(env, row, receiptNo) {
  const f = await findOrder(env, row, receiptNo);
  if (f.error) return { status: 'error', message: f.error };
  const since = new Date(new Date(f.order.created_at).getTime() - 24 * 3600 * 1000);
  const known = await paidByReference(env, since);
  if (!known.ok) return { status: 'error', message: 'Square の決済を確認できません: ' + known.message };
  const p = known.paid[receiptNo];
  if (!p || !(p.remaining > 0)) return { status: 'error', message: 'Square に返金できる支払いがありません' };
  const r = await refundPayment(env, p.id, p.remaining, receiptNo);
  if (!r.ok) return { status: 'error', message: '返金できませんでした: ' + r.message };
  return { status: 'ok', row, refundId: r.refund.id, refundStatus: r.refund.status, amount: p.remaining };
}

// ───────────── 注文管理画面（/admin）。Cloudflare Access の内側 ─────────────
// 処理の中身は印刷アプリ用の admin_*（adminList / adminRefund / adminPayment）をそのまま使う

const ADMIN_FILE_ID = /^\d{6}-[0-9A-F]{4}-([FB]|\d{1,2}|R\d)$/;

async function adminWeb(request, env, url) {
  const path = url.pathname;
  const isApi = path === '/admin/api';
  // 入口チェック（Access の JWT と ADMIN_EMAILS）。通らなければ何も返さない
  if (!(await adminEmail(request, env))) {
    if (isApi) return json({ status: 'error', code: 'auth', message: '管理画面に入る権限がありません' }, { status: 403 });
    return new Response('403 アクセスできません', { status: 403, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });
  }
  const readOnly = request.method === 'GET' || request.method === 'HEAD';
  if (path === '/admin') return new Response(null, { status: 302, headers: { Location: '/admin/' } });
  if (path === '/admin/') {
    if (!readOnly) return new Response(null, { status: 405 });
    return html(adminHtml);
  }
  if (path.startsWith('/admin/image/')) {
    if (!readOnly) return new Response(null, { status: 405 });
    let fileId = '';
    try { fileId = decodeURIComponent(path.slice('/admin/image/'.length)); } catch (e) { /* 不正 */ }
    if (!ADMIN_FILE_ID.test(fileId)) return new Response('Bad Request', { status: 400 });
    const obj = await env.IMAGES.get(fileId);
    if (!obj) return new Response('Not Found', { status: 404 });
    return new Response(obj.body || await obj.arrayBuffer(), {
      headers: {
        'Content-Type': (obj.httpMetadata && obj.httpMetadata.contentType) || 'image/png',
        'Cache-Control': 'private, max-age=3600',
        'X-Robots-Tag': 'noindex, nofollow',
      },
    });
  }
  if (isApi) {
    if (request.method !== 'POST') return new Response(null, { status: 405 });
    let data;
    try { data = JSON.parse(await request.text() || '{}'); } catch (e) {
      return json({ status: 'error', message: '送られた内容が読めません' }, { status: 400 });
    }
    const action = String(data.action || '');
    if (action === 'list') return json(await adminList(env));
    if (action === 'refund' || action === 'payment') {
      // 書き込み系は、別のサイトから送られた要求を断る（Origin があれば同じオリジンだけ通す）
      const origin = request.headers.get('Origin');
      if (origin && origin !== url.origin) return json({ status: 'error', message: '不正なリクエストです' }, { status: 403 });
      const row = Number(data.row);
      const receiptNo = String(data.receiptNo || '');
      return json(action === 'refund' ? await adminRefund(env, row, receiptNo) : await adminPayment(env, row, receiptNo, true));
    }
    return json({ status: 'error', message: '不明な操作です' });
  }
  return new Response('Not Found', { status: 404 });
}

// ───────────── ゆるくる工房さん向けの注文状況（/yurukuru） ─────────────
// 見せるのは YURUKURU_PRODUCTS の注文だけ。お客さんの連絡先（メールアドレス・Xアカウント・Discord）は見せる。金額と決済の情報は返さない

async function handlePartner(data, env) {
  if (!env.YURUKURU_PASSWORD) return { status: 'error', code: 'unset', message: 'パスワードが設定されていません' };
  if (!sameText(data.partnerPassword, env.YURUKURU_PASSWORD)) {
    await new Promise((r) => setTimeout(r, 800)); // 総当たりを遅くする
    return { status: 'error', code: 'auth', message: 'パスワードが違います' };
  }
  switch (data.action) {
    case 'partner_list': return partnerList(env);
    case 'partner_image': return partnerImage(env, String(data.fileId || ''));
    default: return { status: 'error', message: '不明な操作です' };
  }
}

const yurukuruWhere = () => 'product_type IN (' + YURUKURU_PRODUCTS.map(() => '?').join(', ') + ')';

/** 注文の一覧（新しい順）。サンプル注文には sample: true を付ける */
export function partnerOrder(r) {
  return {
    receiptNo: r.receipt_no, at: r.created_at, productType: r.product_type,
    productLabel: PRODUCT_LABELS[r.product_type] || r.product_type,
    name: r.name, note: r.note, phase: r.phase,
    email: r.email || '', xAccount: r.x_account || '', discord: r.discord || '',
    images: orderImages(r).map((im) => ({ fileId: im.fileId, label: im.label })),
    sample: String(r.receipt_no).startsWith(SAMPLE_RECEIPT_PREFIX),
  };
}

async function partnerList(env) {
  const { results } = await env.DB.prepare(`SELECT * FROM orders WHERE ${yurukuruWhere()} ORDER BY created_at DESC, id DESC`)
    .bind(...YURUKURU_PRODUCTS).all();
  return { status: 'ok', orders: results.map(partnerOrder) };
}

/** 画像は、見せてよい商品の注文の画像だけ返す */
async function partnerImage(env, fileId) {
  const m = fileId.match(/^((?:\d{6}-[0-9A-F]{4})|(?:SAMPLE-[A-Z0-9]{1,8}))-(F|R\d)$/);
  if (!m) return { status: 'error', message: 'ファイルIDが不正です' };
  const r = await env.DB.prepare(`SELECT * FROM orders WHERE receipt_no = ? AND ${yurukuruWhere()}`)
    .bind(m[1], ...YURUKURU_PRODUCTS).first();
  if (!r || !orderImages(r).some((im) => im.fileId === fileId)) return { status: 'error', message: '画像が見つかりません' };
  return imagePayload(env, fileId);
}
