// 小さな道具（JSON の応答、パスワード照合、日本時間、base64 など）
import { Buffer } from 'node:buffer';

export function json(obj, init = {}) {
  const headers = new Headers(init.headers || {});
  headers.set('Content-Type', 'application/json; charset=utf-8');
  headers.set('Cache-Control', 'no-store');
  return new Response(JSON.stringify(obj), { ...init, headers });
}

export function html(text, init = {}) {
  const headers = new Headers(init.headers || {});
  headers.set('Content-Type', 'text/html; charset=utf-8');
  headers.set('Cache-Control', 'no-store');
  headers.set('X-Robots-Tag', 'noindex, nofollow');
  headers.set('Referrer-Policy', 'same-origin');
  return new Response(text, { ...init, headers });
}

/** 長さに関係なく同じ時間で比べる（パスワード照合用） */
export function sameText(a, b) {
  const x = new TextEncoder().encode(String(a ?? ''));
  const y = new TextEncoder().encode(String(b ?? ''));
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] || 0) ^ (y[i] || 0);
  return diff === 0;
}

/** 日本時間の Date 部品 */
function jstParts(d = new Date()) {
  const j = new Date(d.getTime() + 9 * 3600 * 1000);
  const p = (n) => String(n).padStart(2, '0');
  return {
    yyyy: String(j.getUTCFullYear()), MM: p(j.getUTCMonth() + 1), dd: p(j.getUTCDate()),
    HH: p(j.getUTCHours()), mm: p(j.getUTCMinutes()), ss: p(j.getUTCSeconds()),
  };
}

/** 受付番号：日本時間の ddHHmm-XXXX（会場での照合用） */
export function newReceiptNo() {
  const t = jstParts();
  return t.dd + t.HH + t.mm + '-' + crypto.randomUUID().replace(/-/g, '').slice(0, 4).toUpperCase();
}

export function isEmail(s) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(s || '').trim());
}

/**
 * X（旧Twitter）のアカウントを「@ユーザー名」にそろえる。形式が違えば空文字。
 * 受け付ける形：akun / @akun / ＠akun / https://x.com/akun / twitter.com/akun?s=20
 */
export function normalizeXAccount(s) {
  let v = String(s || '').trim().replace(/^＠/, '@');
  const m = v.match(/^(?:https?:\/\/)?(?:www\.|mobile\.)?(?:x|twitter)\.com\/@?([^/?#\s]+)/i);
  if (m) v = m[1];
  v = v.replace(/^@/, '');
  return /^[A-Za-z0-9_]{1,15}$/.test(v) ? '@' + v : '';
}

/**
 * Discord のユーザー名をそろえる。形式が違えば空文字。
 * いまのユーザー名（英小文字・数字・_・. の 2〜32 文字。先頭の @ は外す）と、以前の「名前#1234」を受け付ける
 */
export function normalizeDiscord(s) {
  const v = String(s || '').trim().replace(/^[@＠]/, '');
  if (/^[^#@:\s][^#@:]{0,30}[^#@:\s]#\d{4}$/.test(v)) return v;
  const lower = v.toLowerCase();
  return /^[a-z0-9_.]{2,32}$/.test(lower) && !lower.includes('..') ? lower : '';
}

/** data:image/...;base64,... を { type, bytes } にする。形式が違えば null */
export function decodeDataUrl(dataUrl) {
  const m = String(dataUrl || '').match(/^data:(image\/[\w.+-]+);base64,(.+)$/s);
  if (!m) return null;
  const bytes = new Uint8Array(Buffer.from(m[2], 'base64'));
  return bytes.length ? { type: m[1], bytes } : null;
}

export function toBase64(bytes) {
  return Buffer.from(bytes).toString('base64');
}

export function base64Url(text) {
  return Buffer.from(text, 'utf8').toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/** RFC 2047 のヘッダー（日本語の件名・差出人名） */
export function mimeWord(text) {
  return '=?UTF-8?B?' + Buffer.from(String(text), 'utf8').toString('base64') + '?=';
}

/** 本文を base64 にして 76 文字で折り返す */
export function mimeBody(text) {
  return (Buffer.from(String(text), 'utf8').toString('base64').match(/.{1,76}/g) || []).join('\r\n');
}

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function randomToken(n = 24) {
  const a = new Uint8Array(n);
  crypto.getRandomValues(a);
  return Buffer.from(a).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const BORDER_MODES = ['フチあり', 'フチなし'];

/**
 * 送られてきた画像を、保存する形のリストにする。1枚ごとにフチあり／フチなしを持つ。
 *   キーホルダー … 表・裏の2枚（suffix F / B）
 *   枚数を選べる商品 … 1〜maxQuantity 枚（suffix 1, 2, …）
 *   缶バッジ・むにゅっとキーホルダー（noBorder）… 1枚（suffix F。フチの指定なし）
 * 以前の形（imageFront / imageBack / borderMode）も受け付ける。
 * 返り値は { images: [{ suffix, label, mode, type, bytes }] } か { error }
 */
export function collectImages(data, productType, { multi, noBorder = productType === '缶バッジ', maxQuantity, maxBytes }) {
  let list = Array.isArray(data.images) ? data.images : null;
  if (!list) {
    list = [data.imageFront, data.imageBack].filter(Boolean).map((d) => ({ data: d, mode: data.borderMode }));
  }
  const isBadge = productType === '缶バッジ';
  const isKeychain = productType === 'キーホルダー';
  if (isKeychain && list.length !== 2) return { error: '表面・裏面の画像がそろっていません' };
  if (noBorder && list.length !== 1) return { error: '画像がありません' };
  if (multi) {
    if (list.length < 1) return { error: '画像がありません' };
    if (list.length > maxQuantity) return { error: '一度に注文できるのは ' + maxQuantity + ' 枚までです' };
  }
  const images = [];
  for (let i = 0; i < list.length; i++) {
    const item = list[i] || {};
    const img = decodeDataUrl(item.data);
    const label = isKeychain ? (i === 0 ? '表' : '裏') : (multi ? (i + 1) + '枚目' : '');
    if (!img) return { error: (label ? label + 'の' : '') + '画像が読み取れません' };
    if (img.bytes.length > maxBytes) return { error: (label ? label + 'の' : '') + '画像が大きすぎます' };
    const mode = isBadge ? '缶バッジ' : (noBorder ? '' : (BORDER_MODES.includes(item.mode) ? item.mode : '未指定'));
    images.push({ suffix: isKeychain ? (i === 0 ? 'F' : 'B') : (multi ? String(i + 1) : 'F'), label, mode, type: img.type, bytes: img.bytes });
  }
  return { images };
}

/**
 * 参考画像（印刷には使わず、製作の参考にする画像）を保存する形のリストにする。suffix は R1, R2, …、label は「参考1」…
 * required なら1枚以上必要。返り値は { images: [{ suffix, label, mode: '', type, bytes }] } か { error }
 */
export function collectReferenceImages(data, { required = false, max, maxBytes }) {
  const list = Array.isArray(data.referenceImages) ? data.referenceImages : [];
  if (required && list.length < 1) return { error: '参考画像を1枚以上選んでください' };
  if (list.length > max) return { error: '参考画像は ' + max + ' 枚までです' };
  const images = [];
  for (let i = 0; i < list.length; i++) {
    const label = '参考' + (i + 1);
    const img = decodeDataUrl(list[i]);
    if (!img) return { error: label + 'の画像が読み取れません' };
    if (img.bytes.length > maxBytes) return { error: label + 'の画像が大きすぎます' };
    images.push({ suffix: 'R' + (i + 1), label, mode: '', type: img.type, bytes: img.bytes });
  }
  return { images };
}

/** フチの指定を1行にまとめる。全部同じならその値、違えば「表：フチあり／裏：フチなし」 */
export function summarizeModes(images) {
  const modes = [...new Set(images.map((im) => im.mode))];
  if (modes.length <= 1) return modes[0] || '';
  return images.map((im) => im.label + '：' + im.mode).join('／');
}

/**
 * 記録（orders の1行）から、印刷アプリに渡す画像のリスト [{ fileId, label, mode }] を作る。
 * images 列が空の古い記録は front_id / back_id / border_mode から組み立てる
 */
export function orderImages(row) {
  try {
    const list = JSON.parse(row.images || '[]');
    if (Array.isArray(list) && list.length) {
      return list.map((im) => ({ fileId: String(im.id || ''), label: String(im.label || ''), mode: String(im.mode || '') }));
    }
  } catch (e) { /* 下の古い形にする */ }
  const out = [];
  if (row.front_id) out.push({ fileId: row.front_id, label: row.back_id ? '表' : '', mode: row.border_mode || '' });
  if (row.back_id) out.push({ fileId: row.back_id, label: '裏', mode: row.border_mode || '' });
  return out;
}

/**
 * BOOTH の注文番号をそろえる。全角数字は半角に、前後の空白と先頭の # は除く。
 * 数字だけ（1〜20 桁）なら正規化した文字列、そうでなければ空文字
 */
export function normalizeBoothOrderId(s) {
  const half = String(s == null ? '' : s).replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xFEE0));
  const v = half.trim().replace(/^[#＃]/, '').trim();
  return /^\d{1,20}$/.test(v) ? v : '';
}
