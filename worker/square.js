// Square（決済・現金の記録・返金・支払いの照合）
import { SQUARE_API_VERSION, SQUARE_IDS } from './config.js';
import { isEmail } from './lib.js';

export const isProduction = (env) => env.SQUARE_ENV === 'production';
const baseUrl = (env) => (isProduction(env) ? 'https://connect.squareup.com' : 'https://connect.squareupsandbox.com');

export function squareIds(env) {
  const d = SQUARE_IDS[isProduction(env) ? 'production' : 'sandbox'];
  return { appId: env.SQUARE_APP_ID || d.appId, locationId: env.SQUARE_LOCATION_ID || d.locationId };
}

/** SQUARE_ENV に合うアクセストークン（本番は SQUARE_ACCESS_TOKEN、sandbox は SQUARE_SANDBOX_ACCESS_TOKEN） */
export const squareToken = (env) => (isProduction(env) ? env.SQUARE_ACCESS_TOKEN : env.SQUARE_SANDBOX_ACCESS_TOKEN) || '';

export const squareReady = (env) => !!(squareToken(env) && squareIds(env).locationId);

async function call(env, method, path, body) {
  const res = await fetch(baseUrl(env) + path, {
    method,
    headers: {
      Authorization: 'Bearer ' + squareToken(env),
      'Square-Version': SQUARE_API_VERSION,
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = {};
  try { data = await res.json(); } catch (e) { /* 空 */ }
  const errors = (data.errors || []).map((er) => er.detail || er.code).join(' / ');
  if (res.status >= 300) console.log('Square error', res.status, path, JSON.stringify(data.errors || []));
  return { status: res.status, data, errors };
}

/** カード決済。https://developer.squareup.com/reference/square/payments-api/create-payment */
export async function createCardPayment(env, p) {
  if (!squareReady(env)) return { ok: false, message: '決済の設定が未完了です（管理者にお問い合わせください）' };
  const body = {
    idempotency_key: p.idempotencyKey,
    source_id: p.sourceId,
    amount_money: { amount: p.amount, currency: 'JPY' },
    location_id: squareIds(env).locationId,
    autocomplete: true,
    reference_id: p.referenceId,
    note: String(p.note).slice(0, 500),
  };
  if (isEmail(p.email)) body.buyer_email_address = String(p.email).trim();
  const r = await call(env, 'POST', '/v2/payments', body);
  if (r.status >= 300 || !r.data.payment) return { ok: false, message: r.errors || ('HTTP ' + r.status) };
  const st = r.data.payment.status;
  if (st !== 'COMPLETED' && st !== 'APPROVED') return { ok: false, message: 'ステータス ' + st };
  return { ok: true, payment: r.data.payment };
}

/** 会場で受け取った現金を Square に記録する（source_id: CASH） */
export async function createCashPayment(env, receiptNo, amount, event, refundedBefore) {
  if (!squareReady(env)) return { ok: false, message: '決済の設定が未完了です' };
  const money = { amount, currency: 'JPY' };
  const r = await call(env, 'POST', '/v2/payments', {
    // 同じ受付番号なら同じキー。返金した後に受け取り直すときは別のキーにする
    idempotency_key: ('cash-' + receiptNo + (refundedBefore ? '-' + refundedBefore : '')).slice(0, 45),
    source_id: 'CASH',
    amount_money: money,
    cash_details: { buyer_supplied_money: money, change_back_money: { amount: 0, currency: 'JPY' } },
    location_id: squareIds(env).locationId,
    autocomplete: true,
    reference_id: receiptNo,
    note: ('会場払い（現金） 受付番号 ' + receiptNo + (event ? ' / ' + event : '')).slice(0, 500),
  });
  if (r.status >= 300 || !r.data.payment) return { ok: false, message: r.errors || ('HTTP ' + r.status) };
  if (r.data.payment.status !== 'COMPLETED') return { ok: false, message: 'ステータス ' + r.data.payment.status };
  return { ok: true, payment: r.data.payment };
}

/** 残りの全額を返金する（冪等キーは支払いIDから作るので二度押しでも1回） */
export async function refundPayment(env, paymentId, amount, receiptNo) {
  const r = await call(env, 'POST', '/v2/refunds', {
    idempotency_key: ('refund-' + paymentId).slice(0, 45),
    payment_id: paymentId,
    amount_money: { amount, currency: 'JPY' },
    reason: ('印刷アプリから返金 受付番号 ' + receiptNo).slice(0, 192),
  });
  if (r.status >= 300 || !r.data.refund) return { ok: false, message: r.errors || ('HTTP ' + r.status) };
  const st = r.data.refund.status;
  if (st === 'FAILED' || st === 'REJECTED') return { ok: false, message: st };
  return { ok: true, refund: r.data.refund };
}

/**
 * Square の支払いを受付番号（reference_id）で引けるようにする。since 以降の支払いを取って照合する。
 * 完了していて全額返金されていない支払いだけを「支払い済み」とする。
 * 戻り値: { ok: true, paid: { 受付番号: { id, remaining } }, refunded: { 受付番号: 全額返金済みの件数 } } / { ok: false, message }
 */
export async function paidByReference(env, since) {
  if (!squareReady(env)) return { ok: false, message: '決済の設定が未完了です' };
  const paid = {};
  const refunded = {};
  let cursor = '';
  for (let page = 0; page < 50; page++) {
    const q = new URLSearchParams({ location_id: squareIds(env).locationId, limit: '100', sort_order: 'ASC' });
    if (since) q.set('begin_time', since.toISOString());
    if (cursor) q.set('cursor', cursor);
    const r = await call(env, 'GET', '/v2/payments?' + q.toString());
    if (r.status >= 300) return { ok: false, message: r.errors || ('HTTP ' + r.status) };
    for (const p of r.data.payments || []) {
      const ref = String(p.reference_id || '');
      if (!ref || p.status !== 'COMPLETED') continue;
      const total = Number((p.total_money || p.amount_money || {}).amount || 0);
      const back = Number((p.refunded_money || {}).amount || 0);
      if (back >= total && total > 0) { refunded[ref] = (refunded[ref] || 0) + 1; continue; }
      paid[ref] = { id: p.id, remaining: total - back };
    }
    cursor = r.data.cursor || '';
    if (!cursor) return { ok: true, paid, refunded };
  }
  return { ok: false, message: '支払いが多すぎて照合しきれません' };
}
