/**
 * 画像受付＋Square決済 — Cloudflare Workers 版（もとは gas/コード.gs）
 *
 *   GET  /               … パスワード入口（gate.html）。期間後は終了ページ（closed.html）
 *   POST /api            … フォームと印刷アプリからの操作（{ action, ... } の JSON）
 *                          page   … パスワードが合えば受付フォーム本体（index.html）を返す
 *                          config … 決済フォームの初期化に要る公開情報
 *                          （action なし）… 注文の送信
 *                          admin_* … 印刷アプリ用（ADMIN_PASSWORD）。GAS と同じ形で返す
 *   GET  /api            … 疎通確認
 *   /gmail               … 受付完了メールの送信元（Gmail）をつなぐページ（ADMIN_PASSWORD）
 *
 * 記録は D1（orders）、画像は R2。秘密は wrangler secret put で入れる（README 参照）
 */
import gateHtml from '../gate.html';
import formHtml from '../index.html';
import closedHtml from '../closed.html';
import {
  OPEN_FROM, PREORDER_UNTIL, OPEN_UNTIL, EVENT_NAME, PRICES, PAYMENT_LABELS, PHASE_LABELS,
  NFC_URL_MAX, AR_LINK_MAX, IMAGE_MAX_BYTES,
} from './config.js';
import {
  json, html, sameText, newReceiptNo, isEmail, normalizeXAccount, cleanHttpUrl, decodeDataUrl, toBase64,
} from './lib.js';
import {
  isProduction, squareIds, squareReady, createCardPayment, createCashPayment, refundPayment, paidByReference,
} from './square.js';
import { buildConfirmationMail, sendMail, gmailPage } from './mail.js';

const isOpen = () => { const now = Date.now(); return now >= OPEN_FROM.getTime() && now <= OPEN_UNTIL.getTime(); };
const currentPhase = () => (Date.now() < PREORDER_UNTIL.getTime() ? 'preorder' : 'venue');

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;
    try {
      if (path === '/' || path === '/index.html') {
        if (request.method !== 'GET' && request.method !== 'HEAD') return new Response(null, { status: 405 });
        return html(Date.now() > OPEN_UNTIL.getTime() ? closedHtml : gateHtml);
      }
      if (path === '/api' || path === '/api/') return await apiEntry(request, env);
      if (path === '/gmail' || path === '/gmail/callback') return await gmailPage(request, env, url);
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

    if (!env.ACCESS_PASSWORD || !sameText(data.password, env.ACCESS_PASSWORD)) {
      return json({ status: 'error', code: 'auth', message: 'パスワードが違います' });
    }
    if (!isOpen()) return json({ status: 'error', code: 'closed', message: '受付期間外です' });
    if (data.action === 'page') return json({ status: 'ok', html: formHtml });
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
    openUntil: OPEN_UNTIL.toISOString(),
    phase: currentPhase(),
    preorderUntil: PREORDER_UNTIL.toISOString(),
    square: {
      env: isProduction(env) ? 'production' : 'sandbox',
      appId: ids.appId,
      locationId: ids.locationId,
      enabled: !!(ids.appId && squareReady(env)),
    },
  };
}

async function handleSubmit(data, env) {
  const productType = (data.productType === '缶バッジ' || data.productType === 'ステッカー') ? data.productType : 'キーホルダー';
  const isBadge = productType === '缶バッジ';
  const needsBack = productType === 'キーホルダー'; // 裏面があるのはキーホルダーだけ
  const method = ['card', 'cash', 'booth'].includes(data.paymentMethod) ? data.paymentMethod : '';
  if (!method) return { status: 'error', message: '支払い方法を選んでください' };

  // 受付区分ごとの制限（ブラウザ側の表示に関係なく、ここで必ず止める）
  const phase = currentPhase();
  const email = String(data.email || '').trim();
  if (email && !isEmail(email)) return { status: 'error', message: 'メールアドレスの形式が正しくありません' };
  const xRaw = String(data.xAccount || '').trim();
  const xAccount = normalizeXAccount(xRaw);
  if (xRaw && !xAccount) return { status: 'error', message: 'Xアカウントの形式が正しくありません（例：@akun）' };
  if (phase === 'preorder') {
    if (method !== 'card') return { status: 'error', code: 'preorder', message: '事前受付はクレジットカード払いのみです' };
    if (!email && !xAccount) return { status: 'error', code: 'preorder', message: '事前受付では、メールアドレスかXアカウントのどちらかを入力してください' };
  }
  if (method === 'booth' && !String(data.orderId || '').trim()) return { status: 'error', message: 'BOOTHの注文番号を入力してください' };
  if (method === 'card' && !data.sourceId) return { status: 'error', message: 'カード情報が読み取れませんでした' };

  const mode = isBadge ? '缶バッジ' : ((data.borderMode === 'フチあり' || data.borderMode === 'フチなし') ? data.borderMode : '未指定');
  const amount = PRICES[productType];
  const receiptNo = newReceiptNo();
  const name = String(data.name || '').slice(0, 100);
  const orderId = String(data.orderId || '').slice(0, 100);
  const note = String(data.note || '').slice(0, 2000);

  // 1) 画像を先に保存（決済が失敗したら消す）
  const front = decodeDataUrl(data.imageFront);
  const back = needsBack ? decodeDataUrl(data.imageBack) : null;
  if (!front || (needsBack && !back)) {
    return { status: 'error', message: needsBack ? '表面・裏面の画像がそろっていません' : '画像がありません' };
  }
  if (front.bytes.length > IMAGE_MAX_BYTES || (back && back.bytes.length > IMAGE_MAX_BYTES)) {
    return { status: 'error', message: '画像が大きすぎます' };
  }
  const meta = { receiptNo, name, mode, productType };
  const frontId = receiptNo + '-F';
  const backId = back ? receiptNo + '-B' : '';
  await env.IMAGES.put(frontId, front.bytes, { httpMetadata: { contentType: front.type }, customMetadata: { ...meta, side: '表' } });
  if (back) await env.IMAGES.put(backId, back.bytes, { httpMetadata: { contentType: back.type }, customMetadata: { ...meta, side: '裏' } });
  const removeImages = () => env.IMAGES.delete([frontId, backId].filter(Boolean)).catch(() => {});

  // 2) カード払いなら Square で決済
  let payment = null;
  if (method === 'card') {
    const result = await createCardPayment(env, {
      sourceId: String(data.sourceId),
      idempotencyKey: String(data.idempotencyKey || crypto.randomUUID()).slice(0, 45),
      amount,
      referenceId: receiptNo,
      note: productType + ' / ' + name + ' / 受付番号 ' + receiptNo + ' / ' + PHASE_LABELS[phase],
      email,
    });
    if (!result.ok) {
      await removeImages();
      return { status: 'error', code: 'payment', message: 'カード決済に失敗しました：' + result.message };
    }
    payment = result.payment;
  }

  // 2.5) ARキャラを選んでいたら、keychain-ar にキーホルダーを登録して NFC の URL をもらう。
  //      AR の登録に失敗しても注文は成功のまま（タグはお客さんのURLにし、記録に残してスタッフが対応する）
  const customerUrl = needsBack ? cleanHttpUrl(data.nfcUrl, AR_LINK_MAX) : '';
  let nfcUrl = customerUrl.length <= NFC_URL_MAX ? customerUrl : '';
  let ar = null;
  if (needsBack && data.arPickToken) {
    ar = await linkArKeychain(env, {
      pickToken: String(data.arPickToken), receiptNo,
      imageFront: data.imageFront, imageBack: data.imageBack, linkUrl: customerUrl,
    });
    if (ar.ok) nfcUrl = ar.viewUrl;
  }

  // 3) 記録（画像と決済は完了しているので、記録に失敗しても成功を返す）
  const rec = {
    created_at: new Date().toISOString(), event: EVENT_NAME, receipt_no: receiptNo, name, booth_order: orderId,
    email, note, front_id: frontId, back_id: backId, border_mode: mode, nfc_url: nfcUrl, product_type: productType,
    payment_method: PAYMENT_LABELS[method], amount: method === 'booth' ? null : amount,
    square_payment_id: payment ? payment.id : '',
    payment_status: payment ? payment.status : (method === 'cash' ? '未収' : ''),
    square_receipt: payment ? (payment.receipt_url || '') : '',
    x_account: xAccount, phase: PHASE_LABELS[phase],
    ar_user_id: ar ? (ar.userId || '') : '', ar_character: ar ? (ar.characterName || '') : '',
    ar_status: ar ? (ar.ok ? '登録済み' : '失敗：' + ar.message) : '', customer_link: ar ? customerUrl : '',
  };
  let orderRowId = null;
  try {
    const cols = Object.keys(rec);
    const r = await env.DB.prepare(`INSERT INTO orders (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
      .bind(...cols.map((c) => rec[c])).run();
    orderRowId = r.meta.last_row_id;
  } catch (e) {
    // 記録に失敗しても、Square とログ（Workers Logs）には残る
    console.error('記録に失敗しました', JSON.stringify(rec), e && e.stack || e);
  }

  // 4) 受付完了メール（メールアドレスがあるときだけ。送れなくても注文は成功扱い）
  let mailSent = false;
  if (isEmail(email)) {
    try {
      const mail = buildConfirmationMail({
        name, receiptNo, productType, mode, method, amount, orderId,
        receiptUrl: payment ? (payment.receipt_url || '') : '', nfcUrl,
        arCharacter: ar && ar.ok ? (ar.characterName || 'キャラ') : '', arLink: ar && ar.ok ? customerUrl : '',
        note, phase,
      });
      await sendMail(env, email, mail.subject, mail.body);
      mailSent = true;
    } catch (e) {
      console.log('受付完了メールの送信に失敗しました', receiptNo, String(e && e.message || e));
    }
    if (orderRowId) await env.DB.prepare('UPDATE orders SET mail_status = ? WHERE id = ?').bind(mailSent ? '送信済み' : '失敗', orderRowId).run().catch(() => {});
  }

  return {
    status: 'ok', mailSent, phase, receiptNo, paymentMethod: method,
    amount: method === 'booth' ? 0 : amount,
    paymentStatus: payment ? payment.status : '',
    arLinked: !!(ar && ar.ok),
    receiptUrl: payment ? (payment.receipt_url || '') : '',
  };
}

/**
 * keychain-ar（プリントキーホルダーAR）に、キーホルダーの登録を頼む。
 * サービスバインディング KAR（なければ AR_LINK_URL）と AR_LINK_SECRET（向こうの LINK_SECRET と同じ値）が要る。
 */
async function linkArKeychain(env, p) {
  const target = env.AR_LINK_URL || 'https://keyholder-ar.a-kun-xr.com/api';
  if (!env.AR_LINK_SECRET) return { ok: false, message: 'AR連携が未設定です' };
  try {
    const req = new Request(target, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({
        action: 'link_keychain', secret: env.AR_LINK_SECRET, pickToken: p.pickToken, receiptNo: p.receiptNo,
        imageFront: p.imageFront, imageBack: p.imageBack, linkUrl: p.linkUrl || '',
      }),
    });
    const res = env.KAR ? await env.KAR.fetch(req) : await fetch(req);
    const d = await res.json().catch(() => ({}));
    if (d.status !== 'ok' || !/^https:\/\//.test(String(d.viewUrl || '')) || String(d.viewUrl).length > NFC_URL_MAX) {
      return { ok: false, message: String(d.message || ('HTTP ' + res.status)).slice(0, 100) };
    }
    return { ok: true, userId: d.userId, characterName: d.characterName, viewUrl: d.viewUrl };
  } catch (e) {
    console.log('AR連携に失敗しました', String(e));
    return { ok: false, message: String(e).slice(0, 100) };
  }
}

// ───────────── 印刷アプリ用の管理 API（GAS と同じ形） ─────────────
// row は orders.id、frontId/backId は R2 のキー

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

/** 受付一覧。メールアドレスと決済IDは返さない */
async function adminList(env) {
  const { results } = await env.DB.prepare('SELECT * FROM orders ORDER BY id').all();
  const orders = results.map((r) => ({
    row: r.id, at: r.created_at, receiptNo: r.receipt_no, name: r.name, note: r.note,
    productType: r.product_type, mode: r.border_mode, payment: r.payment_method, amount: Number(r.amount) || 0,
    paymentStatus: r.payment_status, frontId: r.front_id, backId: r.back_id,
    nfcUrl: r.nfc_url, customerLink: r.customer_link, xAccount: r.x_account, phase: r.phase, event: r.event,
  }));
  // 支払い状況は Square だけで持つ。受付番号（reference_id）で照合する。BOOTH は Square を通らないので支払い済み
  let oldest = null;
  for (const o of orders) { const d = new Date(o.at); if (!isNaN(d) && (!oldest || d < oldest)) oldest = d; }
  const known = orders.length
    ? await paidByReference(env, oldest ? new Date(oldest.getTime() - 24 * 3600 * 1000) : null)
    : { ok: true, paid: {} };
  for (const o of orders) {
    o.paid = o.payment === PAYMENT_LABELS.booth ? true : (known.ok ? !!known.paid[o.receiptNo] : null);
  }
  return { status: 'ok', orders, squareOk: known.ok, squareError: known.ok ? '' : known.message };
}

/** 受付の画像だけを base64 で返す */
async function adminImage(env, fileId) {
  if (!/^\d{6}-[0-9A-F]{4}-[FB]$/.test(fileId)) return { status: 'error', message: 'ファイルIDが不正です' };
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
