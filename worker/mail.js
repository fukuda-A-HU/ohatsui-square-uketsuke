// 受付完了メール。Gmail API（gmail.send）で、/gmail でつないだ Google アカウントから送る。
// つないでいないときは送らない（注文は成功のまま、mailSent: false）
import { MAIL_FROM_NAME, PICKUP_NOTE, PRODUCT_LABELS } from './config.js';
import { base64Url, mimeWord, mimeBody, isEmail, randomToken, sameText, escapeHtml, html } from './lib.js';

const SCOPES = 'openid email https://www.googleapis.com/auth/gmail.send';
let cachedToken = null; // { token, exp } … 同じ isolate の中だけで使い回す

async function getSetting(env, key) {
  const row = await env.DB.prepare('SELECT value FROM settings WHERE key = ?').bind(key).first();
  return row ? row.value : '';
}
async function setSetting(env, key, value) {
  await env.DB.prepare('INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at')
    .bind(key, value, new Date().toISOString()).run();
}

export async function mailAccount(env) {
  return getSetting(env, 'gmail_email');
}

// 差出人のアドレス。MAIL_FROM があればそれ、なければつないだアカウント。
// MAIL_FROM は、つないだ Gmail の「他のメールアドレスを追加」で確認済みのアドレスにする
// （確認していないアドレスだと、Gmail が差出人をつないだアカウントに書き換える）
export async function fromAddress(env) {
  const alias = String(env.MAIL_FROM || '').trim();
  return alias || mailAccount(env);
}

async function accessToken(env) {
  if (cachedToken && cachedToken.exp > Date.now() + 60000) return cachedToken.token;
  const refresh = await getSetting(env, 'gmail_refresh_token');
  if (!refresh || !env.GMAIL_CLIENT_ID || !env.GMAIL_CLIENT_SECRET) throw new Error('Gmail がつながっていません');
  const res = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env.GMAIL_CLIENT_ID, client_secret: env.GMAIL_CLIENT_SECRET,
      refresh_token: refresh, grant_type: 'refresh_token',
    }),
  });
  const d = await res.json().catch(() => ({}));
  if (!res.ok || !d.access_token) throw new Error('Gmail のトークンを更新できません: ' + (d.error || res.status));
  cachedToken = { token: d.access_token, exp: Date.now() + (Number(d.expires_in) || 3000) * 1000 };
  return cachedToken.token;
}

export async function sendMail(env, to, subject, body) {
  if (!await mailAccount(env)) throw new Error('Gmail がつながっていません');
  const from = await fromAddress(env);
  const raw = [
    'From: ' + mimeWord(MAIL_FROM_NAME) + ' <' + from + '>',
    'To: ' + to,
    'Subject: ' + mimeWord(subject),
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    mimeBody(body),
  ].join('\r\n');
  const res = await fetch('https://gmail.googleapis.com/gmail/v1/users/me/messages/send', {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + await accessToken(env), 'Content-Type': 'application/json' },
    body: JSON.stringify({ raw: base64Url(raw) }),
  });
  if (!res.ok) throw new Error('Gmail で送れませんでした: HTTP ' + res.status + ' ' + (await res.text()).slice(0, 200));
}

/** 受付完了メールの件名と本文（プレーンテキスト） */
export function buildConfirmationMail(o) {
  const yen = (n) => '¥' + Number(n).toLocaleString('ja-JP');
  const names = { '写真入れ替え': 'キーホルダーの写真入れ替え', ...PRODUCT_LABELS };
  const product = (names[o.productType] || o.productType) + (o.quantity ? ' ' + o.quantity + '枚' : '');
  const boothForm = o.phase === 'booth'; // BOOTH 受付（画像入稿フォーム）。会場・ブースの案内は出さない
  const lines = [
    String(o.name || '').trim() ? String(o.name).trim() + ' 様' : 'お客様',
    '',
    o.method === 'booth_later' || boothForm
      ? 'A-kun Factory の受付フォームで、画像を受け付けました。'
      : 'A-kun Factory の受付フォームから、ご注文を受け付けました。',
    'ご注文の内容は次のとおりです。',
    '',
    '受付番号：' + o.receiptNo,
    '商品：' + product,
  ];
  if (o.productType !== '缶バッジ' && o.mode) lines.push('仕上げ：' + o.mode);
  if (o.method === 'card') {
    lines.push('お支払い方法：クレジットカード');
    lines.push('お支払い金額：' + yen(o.amount) + '（お支払い済み）');
    if (o.receiptUrl) lines.push('領収書：' + o.receiptUrl);
  } else if (o.method === 'cash') {
    lines.push('お支払い方法：現金（会場でお支払い）');
    lines.push('お支払い金額：' + yen(o.amount) + '（未払い）');
  } else if (o.method === 'coupon') {
    lines.push('お支払い方法：クーポン（お支払いはありません）');
  } else if (o.method === 'booth_later') {
    lines.push('お支払い方法：BOOTH');
    lines.push('お支払い金額：' + yen(o.amount) + '（BOOTHでお支払い）');
  } else {
    lines.push('お支払い方法：BOOTH（ご注文済み）');
    lines.push('BOOTHの注文番号：' + String(o.orderId || '').trim());
  }
  if (o.referenceCount) lines.push('参考画像：' + o.referenceCount + '枚');
  if (o.note) lines.push('備考：' + o.note);
  lines.push('');
  if (o.phase === 'preorder' && o.method !== 'booth_later') {
    lines.push('事前受付のご注文は、前日までに印刷してご用意します。');
    lines.push('お受け取り：' + PICKUP_NOTE);
    lines.push('');
  }
  if (o.method === 'cash') {
    lines.push('会場でこの受付番号をスタッフに伝えて、' + yen(o.amount) + ' を現金でお支払いください。');
    lines.push('');
  } else if (o.method === 'booth') {
    if (boothForm) {
      lines.push('BOOTHのご注文（注文番号 ' + String(o.orderId || '').trim() + '）と照合して製作し、BOOTHから発送します。');
    } else {
      lines.push('BOOTHのご注文と照合して製作します。');
    }
    lines.push('');
  } else if (o.method === 'booth_later') {
    lines.push('まだ購入は完了していません。次の手順でBOOTHから購入してください。');
    lines.push('1. BOOTHの商品ページを開いて購入する');
    if (o.boothItemUrl) lines.push('   ' + o.boothItemUrl);
    lines.push('2. BOOTHのメッセージで受付番号を送る');
    lines.push('3. 入金を確認したら製作を始めます。');
    lines.push('商品は匿名配送（あんしんBOOTHパック）でお届けします。');
    lines.push('');
  }
  lines.push('このメールは、受付フォームから送信したときに自動でお送りしています。');
  lines.push('');
  lines.push(MAIL_FROM_NAME);
  const what = (o.method === 'booth_later' || boothForm) ? '画像' : 'ご注文';
  return { subject: '【A-kun Factory】' + what + 'を受け付けました（受付番号 ' + o.receiptNo + '）', body: lines.join('\n') };
}

// ───────────── /gmail（Gmail をつなぐ管理ページ。ADMIN_PASSWORD で守る） ─────────────

function page(title, inner) {
  return html(`<!DOCTYPE html><html lang="ja"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0">
<meta name="robots" content="noindex,nofollow"><title>${escapeHtml(title)}</title>
<style>body{font-family:-apple-system,"Segoe UI","Hiragino Kaku Gothic ProN","Noto Sans JP",sans-serif;background:#eef6f4;color:#2d3748;margin:0;padding:24px;}
.card{max-width:440px;margin:0 auto;background:#fff;border-radius:16px;padding:24px;box-shadow:0 4px 16px rgba(40,60,80,.08);}
h1{font-size:19px;margin:0 0 12px;} p{font-size:14px;line-height:1.7;} input{width:100%;box-sizing:border-box;padding:11px;border:1px solid #e2e8f0;border-radius:10px;font-size:16px;margin:6px 0;}
button{width:100%;padding:12px;border:none;border-radius:10px;background:#ff6b6b;color:#fff;font-size:15px;font-weight:700;margin-top:8px;cursor:pointer;}
button.sub{background:#4a5568;}</style></head><body><div class="card">${inner}</div></body></html>`);
}

export async function gmailPage(request, env, url) {
  const redirectUri = url.origin + '/gmail/callback';
  if (url.pathname === '/gmail/callback') {
    const state = url.searchParams.get('state') || '';
    const code = url.searchParams.get('code') || '';
    const del = await env.DB.prepare('DELETE FROM oauth_states WHERE state = ? AND expires_at >= ?').bind(state, Date.now()).run();
    if (!state || !code || !del.meta.changes) return page('Gmail', '<h1>つなげませんでした</h1><p>時間が切れたか、操作が正しくありません。<a href="/gmail">もう一度</a></p>');
    const res = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code, client_id: env.GMAIL_CLIENT_ID, client_secret: env.GMAIL_CLIENT_SECRET,
        redirect_uri: redirectUri, grant_type: 'authorization_code',
      }),
    });
    const d = await res.json().catch(() => ({}));
    if (!res.ok || !d.refresh_token || !d.id_token) {
      return page('Gmail', '<h1>つなげませんでした</h1><p>Google から必要な返事がありませんでした（' + escapeHtml(d.error || res.status) + '）。<a href="/gmail">もう一度</a></p>');
    }
    // id_token は Google から TLS で直接受け取ったものなので、中のメールアドレスだけ読む
    let email = '';
    try { email = JSON.parse(atob(d.id_token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/'))).email || ''; } catch (e) { /* 空 */ }
    if (!isEmail(email)) return page('Gmail', '<h1>つなげませんでした</h1><p>メールアドレスを読めませんでした。</p>');
    await setSetting(env, 'gmail_refresh_token', d.refresh_token);
    await setSetting(env, 'gmail_email', email);
    cachedToken = null;
    return page('Gmail', `<h1>Gmail をつなぎました</h1><p>受付完了メールは <b>${escapeHtml(await fromAddress(env))}</b> から送ります。</p><p><a href="/gmail">戻る</a></p>`);
  }

  if (request.method === 'POST') {
    const form = await request.formData();
    if (!env.ADMIN_PASSWORD || !sameText(form.get('adminPassword'), env.ADMIN_PASSWORD)) {
      return page('Gmail', '<h1>管理用パスワードが違います</h1><p><a href="/gmail">戻る</a></p>');
    }
    if (form.get('op') === 'test') {
      const me = await mailAccount(env);
      if (!me) return page('Gmail', '<h1>まだつながっていません</h1><p><a href="/gmail">戻る</a></p>');
      try {
        const m = buildConfirmationMail({ name: 'テスト', receiptNo: '000000-TEST', productType: 'キーホルダー', mode: 'フチあり', method: 'card', amount: 1000, receiptUrl: '', phase: 'preorder' });
        await sendMail(env, me, '[見本] ' + m.subject, m.body);
        return page('Gmail', `<h1>見本を送りました</h1><p>${escapeHtml(me)} の受信箱を見てください。</p><p><a href="/gmail">戻る</a></p>`);
      } catch (e) {
        return page('Gmail', '<h1>送れませんでした</h1><p>' + escapeHtml(e.message) + '</p><p><a href="/gmail">戻る</a></p>');
      }
    }
    if (!env.GMAIL_CLIENT_ID || !env.GMAIL_CLIENT_SECRET) return page('Gmail', '<h1>Google の OAuth クライアントが未設定です</h1><p>GMAIL_CLIENT_ID と GMAIL_CLIENT_SECRET を入れてください（README）。</p>');
    const state = randomToken();
    await env.DB.prepare('DELETE FROM oauth_states WHERE expires_at < ?').bind(Date.now()).run();
    await env.DB.prepare('INSERT INTO oauth_states (state, expires_at) VALUES (?, ?)').bind(state, Date.now() + 10 * 60000).run();
    const q = new URLSearchParams({
      client_id: env.GMAIL_CLIENT_ID, redirect_uri: redirectUri, response_type: 'code', scope: SCOPES,
      access_type: 'offline', prompt: 'consent', state,
    });
    return Response.redirect('https://accounts.google.com/o/oauth2/v2/auth?' + q.toString(), 303);
  }

  const me = await mailAccount(env);
  const from = me ? await fromAddress(env) : '';
  const via = me && from !== me ? '（つないだアカウントは ' + escapeHtml(me) + '）' : '';
  return page('Gmail', `<h1>受付完了メールの送信元</h1>
<p>${me ? 'いまは <b>' + escapeHtml(from) + '</b> から送っています' + via + '。' : 'まだ Gmail がつながっていません（メールは送られません）。'}</p>
<form method="post"><input type="password" name="adminPassword" placeholder="管理用パスワード" required autocomplete="current-password">
<button name="op" value="connect">${me ? 'Gmail をつなぎ直す' : 'Gmail をつなぐ'}</button>
${me ? '<button class="sub" name="op" value="test">見本を自分に送る</button>' : ''}</form>`);
}
