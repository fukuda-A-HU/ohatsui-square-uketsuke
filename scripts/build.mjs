// 公開用サイトを site/ に組み立てる。
//  - 公開期間内: index.html をパスワードで暗号化（AES-GCM / PBKDF2）した入口ページを出力
//  - 公開期間外: 「受付は終了しました」ページだけを出力
//
// 使い方: PAGE_PASSWORD=xxxx node scripts/build.mjs
//   OPEN_UNTIL（ISO8601）を環境変数で渡すと期限を上書きできる。
import { readFileSync, writeFileSync, mkdirSync, rmSync, copyFileSync } from 'node:fs';
import { webcrypto as crypto } from 'node:crypto';

// gas/コード.gs の OPEN_UNTIL と同じ値にする（VketReal 2026 Winter 新宿 12/19 18:00）
const OPEN_UNTIL = process.env.OPEN_UNTIL || '2026-12-19T18:00:00+09:00';
const ITERATIONS = 310000;
const password = process.env.PAGE_PASSWORD;

rmSync('site', { recursive: true, force: true });
mkdirSync('site');
writeFileSync('site/.nojekyll', '');
copyFileSync('CNAME', 'site/CNAME'); // カスタムドメイン print-form.a-kun-xr.com

const closedHtml = readFileSync('closed.html', 'utf8');
if (Date.now() > Date.parse(OPEN_UNTIL)) {
  writeFileSync('site/index.html', closedHtml);
  console.log('公開期間外のため終了ページを出力しました');
  process.exit(0);
}
if (!password) {
  console.error('PAGE_PASSWORD が未設定です');
  process.exit(1);
}

const enc = new TextEncoder();
const b64 = (u8) => Buffer.from(u8).toString('base64');
const salt = crypto.getRandomValues(new Uint8Array(16));
const iv = crypto.getRandomValues(new Uint8Array(12));
const baseKey = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey']);
const key = await crypto.subtle.deriveKey(
  { name: 'PBKDF2', salt, iterations: ITERATIONS, hash: 'SHA-256' },
  baseKey, { name: 'AES-GCM', length: 256 }, false, ['encrypt']);
const cipher = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(readFileSync('index.html', 'utf8'))));

const gate = readFileSync('gate.html', 'utf8')
  .replace('__PAYLOAD__', JSON.stringify({ s: b64(salt), i: b64(iv), c: b64(cipher), n: ITERATIONS }))
  .replace('__OPEN_UNTIL__', OPEN_UNTIL);
writeFileSync('site/index.html', gate);
console.log(`暗号化した入口ページを出力しました（期限 ${OPEN_UNTIL}）`);
