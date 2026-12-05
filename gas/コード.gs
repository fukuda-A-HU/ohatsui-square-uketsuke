/**
 * 画像受付＋Square決済 — 受け取り用 Google Apps Script
 *
 * index.html から送られてくる画像を Google Drive に保存し、
 * 支払い方法に応じて Square でカード決済したうえで、スプレッドシートに1行ずつ記録します。
 *
 * 支払い方法 (paymentMethod):
 *   - card  … Square でカード決済（金額はこのファイルの PRICES で決定。ブラウザ側の金額は信用しない）
 *   - cash  … 会場で現金払い（決済はせず「現金・未収」として記録）
 *   - booth … BOOTH で注文済み（注文番号必須、決済なし）
 *
 * 秘密情報はコードに書かず、Script Properties に入れます（gas/README.md 参照）:
 *   ACCESS_PASSWORD      … 受付ページのパスワード（ページ側と同じもの）
 *   SQUARE_ACCESS_TOKEN  … Square アクセストークン（絶対に公開しない）
 *   SQUARE_ENV           … 'production' にすると本番。未設定なら sandbox
 * アプリID・ロケーションIDは下の SQUARE_IDS に記載（Script Properties の SQUARE_APP_ID / SQUARE_LOCATION_ID で上書き可）
 */

// ▼▼▼ 設定 ▼▼▼
const FOLDER_ID   = '';                       // 保存先フォルダID。空なら FOLDER_NAME を自動作成
const FOLDER_NAME = '画像受付_Square決済';      // FOLDER_ID が空のときに使う保存先フォルダ名
const SHEET_ID    = '';                       // 記録用スプレッドシートID。空なら自動作成して以降使い回す

// 受付期間（日本時間）。この期間外の送信・決済はすべて拒否する
const OPEN_FROM  = new Date('2026-12-05T00:00:00+09:00');
const OPEN_UNTIL = new Date('2026-12-06T23:59:59+09:00');

// 価格（円・税込）。カード決済の金額はここで決まる
const PRICES = {
  'キーホルダー': 1000,
  '缶バッジ': 500
};

const SQUARE_API_VERSION = '2025-01-23';

// Square のアプリID・ロケーションID（公開してよい値）。Script Properties に値があればそちらを優先
const SQUARE_IDS = {
  sandbox:    { appId: 'sandbox-sq0idb-R3Qb5OIv_0R3NTBW6y-Krw', locationId: 'LQGKERFQBD4YD' },
  production: { appId: 'sq0idp-ufzNw4oixb1HQUKQ-cAzbA', locationId: 'LPHTTCPGJ9DKC' }
};
// ▲▲▲ 設定 ▲▲▲

const PAYMENT_LABELS = { card: 'カード（Square）', cash: '現金（会場払い・未収）', booth: 'BOOTH注文済み' };

/** 疎通確認用。デプロイ後にブラウザで /exec を開くと OK 表示になります（秘密情報は返しません）。 */
function doGet() {
  return jsonOut({ status: 'ok', message: 'receiver is running', open: isOpen_() });
}

function doPost(e) {
  try {
    const data = JSON.parse(e.postData.contents);

    if (!checkPassword_(data.password)) {
      return jsonOut({ status: 'error', code: 'auth', message: 'パスワードが違います' });
    }
    if (!isOpen_()) {
      return jsonOut({ status: 'error', code: 'closed', message: '受付期間外です' });
    }

    // ページ表示時に呼ぶ：決済フォームの初期化に必要な公開情報だけを返す
    if (data.action === 'config') {
      return jsonOut(publicConfig_());
    }
    return handleSubmit_(data);
  } catch (err) {
    return jsonOut({ status: 'error', message: String(err) });
  }
}

function handleSubmit_(data) {
  const productType = (data.productType === '缶バッジ') ? '缶バッジ' : 'キーホルダー';
  const isBadge = productType === '缶バッジ';
  const method = ['card', 'cash', 'booth'].indexOf(data.paymentMethod) >= 0 ? data.paymentMethod : '';
  if (!method) return jsonOut({ status: 'error', message: '支払い方法を選んでください' });
  if (method === 'booth' && !String(data.orderId || '').trim()) {
    return jsonOut({ status: 'error', message: 'BOOTHの注文番号を入力してください' });
  }
  if (method === 'card' && !data.sourceId) {
    return jsonOut({ status: 'error', message: 'カード情報が読み取れませんでした' });
  }

  const mode = isBadge
    ? '缶バッジ'
    : ((data.borderMode === 'フチあり' || data.borderMode === 'フチなし') ? data.borderMode : '未指定');
  const amount = PRICES[productType];
  // 受付番号：会場での照合用（現金払いの方はこの番号をスタッフに見せる）
  const receiptNo = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'ddHHmm') + '-' +
    Utilities.getUuid().slice(0, 4).toUpperCase();

  const safe = (s) => String(s || '').replace(/[\\/:*?"<>|]/g, '_').trim().slice(0, 50);
  const stamp = Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyyMMdd_HHmmss');
  const orderPart = method === 'booth' ? (safe(data.orderId) || 'noorder') : method;
  const base = receiptNo + '_' + orderPart + '_' + (safe(data.name) || 'noname');

  // 1) 画像を先に保存（決済が失敗したら消す）
  const folder = getUploadFolder_();
  const files = {};
  [['Front', '表'], ['Back', '裏']].forEach(function (pair) {
    const dataUrl = data['image' + pair[0]];
    if (!dataUrl) return;
    const m = String(dataUrl).match(/^data:(image\/[\w.+-]+);base64,(.+)$/);
    if (!m) return;
    const blob = Utilities.newBlob(Utilities.base64Decode(m[2]), m[1],
      base + '_' + pair[1] + '_' + mode + '_' + stamp + '.png');
    files[pair[0]] = folder.createFile(blob);
  });
  const trashAll = () => Object.keys(files).forEach(k => { try { files[k].setTrashed(true); } catch (e) {} });

  if (!files.Front || (!isBadge && !files.Back)) {
    trashAll();
    return jsonOut({ status: 'error', message: isBadge ? '画像がありません' : '表面・裏面の画像がそろっていません' });
  }

  // 2) カード払いなら Square で決済
  let payment = null;
  if (method === 'card') {
    const result = createSquarePayment_({
      sourceId: data.sourceId,
      idempotencyKey: String(data.idempotencyKey || Utilities.getUuid()).slice(0, 45),
      amount: amount,
      referenceId: receiptNo,
      note: productType + ' / ' + (data.name || '') + ' / 受付番号 ' + receiptNo,
      email: data.email
    });
    if (!result.ok) {
      trashAll();
      return jsonOut({ status: 'error', code: 'payment', message: 'カード決済に失敗しました：' + result.message });
    }
    payment = result.payment;
  }

  // 3) スプレッドシートに記録（画像と決済は完了しているので、記録失敗でも成功を返す）
  try {
    getLogSheet_().appendRow([
      new Date(), receiptNo, data.name || '', data.orderId || '', data.email || '', data.note || '',
      files.Front.getUrl(), files.Back ? files.Back.getUrl() : '', mode, data.nfcUrl || '', productType,
      PAYMENT_LABELS[method], method === 'booth' ? '' : amount,
      payment ? payment.id : '', payment ? payment.status : (method === 'cash' ? '未収' : ''),
      payment ? (payment.receipt_url || '') : ''
    ]);
  } catch (logErr) {
    Logger.log('スプレッドシート記録に失敗しました: ' + logErr);
  }

  return jsonOut({
    status: 'ok',
    receiptNo: receiptNo,
    paymentMethod: method,
    amount: method === 'booth' ? 0 : amount,
    paymentStatus: payment ? payment.status : '',
    receiptUrl: payment ? (payment.receipt_url || '') : ''
  });
}

/** Square CreatePayment を呼ぶ。https://developer.squareup.com/reference/square/payments-api/create-payment */
function createSquarePayment_(p) {
  const props = PropertiesService.getScriptProperties();
  const token = props.getProperty('SQUARE_ACCESS_TOKEN');
  const locationId = squareIds_().locationId;
  if (!token || !locationId) return { ok: false, message: '決済の設定が未完了です（管理者にお問い合わせください）' };

  const body = {
    idempotency_key: p.idempotencyKey,
    source_id: p.sourceId,
    amount_money: { amount: p.amount, currency: 'JPY' },
    location_id: locationId,
    autocomplete: true,
    reference_id: p.referenceId,
    note: String(p.note).slice(0, 500)
  };
  if (p.email && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(p.email)) body.buyer_email_address = p.email;

  const res = UrlFetchApp.fetch(squareBaseUrl_() + '/v2/payments', {
    method: 'post',
    contentType: 'application/json',
    headers: { 'Authorization': 'Bearer ' + token, 'Square-Version': SQUARE_API_VERSION },
    payload: JSON.stringify(body),
    muteHttpExceptions: true
  });
  const json = JSON.parse(res.getContentText() || '{}');
  if (res.getResponseCode() >= 300 || !json.payment) {
    const errs = (json.errors || []).map(er => er.detail || er.code).join(' / ');
    Logger.log('Square error ' + res.getResponseCode() + ': ' + res.getContentText());
    return { ok: false, message: errs || ('HTTP ' + res.getResponseCode()) };
  }
  if (json.payment.status !== 'COMPLETED' && json.payment.status !== 'APPROVED') {
    return { ok: false, message: 'ステータス ' + json.payment.status };
  }
  return { ok: true, payment: json.payment };
}

function squareBaseUrl_() {
  return isProduction_() ? 'https://connect.squareup.com' : 'https://connect.squareupsandbox.com';
}
function squareIds_() {
  const props = PropertiesService.getScriptProperties();
  const d = SQUARE_IDS[isProduction_() ? 'production' : 'sandbox'];
  return {
    appId: props.getProperty('SQUARE_APP_ID') || d.appId,
    locationId: props.getProperty('SQUARE_LOCATION_ID') || d.locationId
  };
}
function isProduction_() {
  return PropertiesService.getScriptProperties().getProperty('SQUARE_ENV') === 'production';
}

/** ブラウザに渡してよい情報だけ（アプリID・ロケーションIDは公開前提の値。アクセストークンは返さない） */
function publicConfig_() {
  const props = PropertiesService.getScriptProperties();
  const ids = squareIds_();
  const appId = ids.appId;
  const locationId = ids.locationId;
  return {
    status: 'ok',
    prices: PRICES,
    openUntil: OPEN_UNTIL.toISOString(),
    square: {
      env: isProduction_() ? 'production' : 'sandbox',
      appId: appId,
      locationId: locationId,
      enabled: !!(appId && locationId && props.getProperty('SQUARE_ACCESS_TOKEN'))
    }
  };
}

function checkPassword_(pw) {
  const expected = PropertiesService.getScriptProperties().getProperty('ACCESS_PASSWORD');
  if (!expected) return false; // 未設定なら誰も通さない
  return String(pw || '') === expected;
}

function isOpen_() {
  const now = new Date();
  return now >= OPEN_FROM && now <= OPEN_UNTIL;
}

/** FOLDER_ID があればそれを、無ければ FOLDER_NAME のフォルダを取得（無ければ作成）。 */
function getUploadFolder_() {
  if (FOLDER_ID) return DriveApp.getFolderById(FOLDER_ID);
  const it = DriveApp.getFoldersByName(FOLDER_NAME);
  return it.hasNext() ? it.next() : DriveApp.createFolder(FOLDER_NAME);
}

/** 記録用スプレッドシートの先頭シート。SHEET_ID → Script Properties の LOG_SHEET_ID → 新規作成 の順で探す */
function getLogSheet_() {
  const HEADER = ['日時', '受付番号', 'お名前', 'BOOTH注文番号', 'メール', '備考', '表URL', '裏URL', 'フチ設定',
    'NFC URL', '商品タイプ', '支払い方法', '金額', 'Square決済ID', '決済ステータス', 'Squareレシート'];
  if (SHEET_ID) return SpreadsheetApp.openById(SHEET_ID).getSheets()[0];
  const props = PropertiesService.getScriptProperties();
  const savedId = props.getProperty('LOG_SHEET_ID');
  if (savedId) return SpreadsheetApp.openById(savedId).getSheets()[0];
  const ss = SpreadsheetApp.create('画像受付_Square決済ログ');
  const sheet = ss.getSheets()[0];
  sheet.appendRow(HEADER);
  props.setProperty('LOG_SHEET_ID', ss.getId());
  return sheet;
}

function jsonOut(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/**
 * 初回セットアップ補助：スクリプトエディタでこの関数を開き、値を書き換えて1回だけ実行する。
 * 実行後はこの関数内の値を消しておくこと（トークンをコードに残さない）。
 */
function setupProperties() {
  const values = {
    ACCESS_PASSWORD: '',      // 受付ページと同じパスワード
    SQUARE_ENV: '',           // 'sandbox' または 'production'
    SQUARE_APP_ID: '',
    SQUARE_LOCATION_ID: '',
    SQUARE_ACCESS_TOKEN: ''
  };
  const props = PropertiesService.getScriptProperties();
  Object.keys(values).forEach(k => { if (values[k]) props.setProperty(k, values[k]); }); // 空欄は既存値を残す
  Logger.log(JSON.stringify(publicConfig_()));
}
