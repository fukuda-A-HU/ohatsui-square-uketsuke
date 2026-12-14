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

/** http / https の URL だけ通す（それ以外は空にする） */
export function cleanHttpUrl(v, max) {
  const s = String(v || '').trim();
  return (s.length <= max && /^https?:\/\/[^\s<>"]+$/i.test(s)) ? s : '';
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
