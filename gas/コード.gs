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
 * 受付区分:
 *   - 事前受付（OPEN_FROM 〜 PREORDER_UNTIL）… カード払いのみ。メールアドレスか X アカウントのどちらかが必須。
 *     事前受付分は前日までに印刷しておき、当日ブースで渡す
 *   - 当日受付（PREORDER_UNTIL 〜 OPEN_UNTIL）… カード・現金・BOOTH。連絡先は任意
 *
 * 秘密情報はコードに書かず、Script Properties に入れます（gas/README.md 参照）:
 *   ACCESS_PASSWORD      … 受付ページのパスワード（ページ側と同じもの）
 *   SQUARE_ACCESS_TOKEN  … Square アクセストークン（絶対に公開しない）
 *   SQUARE_ENV           … 'production' にすると本番。未設定なら sandbox
 *   ADMIN_PASSWORD       … 印刷アプリ（qx20_print_app）用の管理パスワード。未設定なら管理 API は使えない
 * アプリID・ロケーションIDは下の SQUARE_IDS に記載（Script Properties の SQUARE_APP_ID / SQUARE_LOCATION_ID で上書き可）
 */

// ▼▼▼ 設定 ▼▼▼
const FOLDER_ID   = '';                       // 保存先フォルダID。空なら FOLDER_NAME を自動作成
const FOLDER_NAME = '画像受付_Square決済';      // FOLDER_ID が空のときに使う保存先フォルダ名
const SHEET_ID    = '';                       // 記録用スプレッドシートID。空なら LOG_SHEET_NAME のシートを探して使い回す（無ければ作成）
const LOG_SHEET_NAME = '画像受付_Square決済ログ';

// 受付期間（日本時間）。この期間外の送信・決済はすべて拒否する
// VketReal 2026 Winter（新宿住友ビル 三角広場）12/19（土）出展用。開場 10:00、ブースエリアは 18:00 まで
const OPEN_FROM      = new Date('2026-12-10T00:00:00+09:00');
const PREORDER_UNTIL = new Date('2026-12-19T10:00:00+09:00'); // この時刻までは事前受付（カードのみ・連絡先必須）
const OPEN_UNTIL     = new Date('2026-12-19T18:00:00+09:00');

// 受付完了メールに書く、事前受付分の受け取り方
const PICKUP_NOTE = '12月19日（土）VketReal 2026 Winter（新宿住友ビル 三角広場）のブースで、受付番号をお伝えください。';

// いまのイベント名。記録は全イベントで1つのスプレッドシートにまとめ、「イベント」列にこの名前を入れる
const EVENT_NAME = '新宿';
// 以前はイベントごとに別のフォルダ（FOLDER_NAME + '_新宿'）に画像を保存していた。その画像も印刷アプリから読めるようにする
const LEGACY_EVENT_SUFFIXES = ['_新宿'];

// 価格（円・税込）。カード決済の金額はここで決まる
const PRICES = {
  'キーホルダー': 1000,
  '缶バッジ': 500,
  'ステッカー': 200     // キーホルダーの表面と同じ 54×72mm の画像1枚（裏面・NFCなし）
};

const SQUARE_API_VERSION = '2025-01-23';

// 受付完了メールの差出人名（送信元アドレスはこの GAS をデプロイした Google アカウント）
const MAIL_FROM_NAME = 'A-kun Factory';

// Square のアプリID・ロケーションID（公開してよい値）。Script Properties に値があればそちらを優先
const SQUARE_IDS = {
  sandbox:    { appId: 'sandbox-sq0idb-R3Qb5OIv_0R3NTBW6y-Krw', locationId: 'LQGKERFQBD4YD' },
  production: { appId: 'sq0idp-ufzNw4oixb1HQUKQ-cAzbA', locationId: 'LPHTTCPGJ9DKC' }
};
// ▲▲▲ 設定 ▲▲▲

const PAYMENT_LABELS = { card: 'カード（Square）', cash: '現金（会場払い・未収）', booth: 'BOOTH注文済み' };
const PHASE_LABELS = { preorder: '事前受付', venue: '当日受付' };

/** 疎通確認用。デプロイ後にブラウザで /exec を開くと OK 表示になります（秘密情報は返しません）。 */
function doGet() {
  return jsonOut({ status: 'ok', message: 'receiver is running', open: isOpen_(), phase: isOpen_() ? currentPhase_() : '' });
}

function doPost(e) {
  try {
    const data = JSON.parse(e.postData.contents);

    // 印刷アプリ用の管理 API。受付期間に関係なく、ADMIN_PASSWORD で守る
    if (String(data.action || '').indexOf('admin_') === 0) {
      return handleAdmin_(data);
    }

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
  const productType = (data.productType === '缶バッジ' || data.productType === 'ステッカー') ? data.productType : 'キーホルダー';
  const isBadge = productType === '缶バッジ';
  const needsBack = productType === 'キーホルダー';   // 裏面があるのはキーホルダーだけ
  const method = ['card', 'cash', 'booth'].indexOf(data.paymentMethod) >= 0 ? data.paymentMethod : '';
  if (!method) return jsonOut({ status: 'error', message: '支払い方法を選んでください' });

  // 受付区分ごとの制限（ブラウザ側の表示に関係なく、ここで必ず止める）
  const phase = currentPhase_();
  const email = String(data.email || '').trim();
  if (email && !isEmail_(email)) {
    return jsonOut({ status: 'error', message: 'メールアドレスの形式が正しくありません' });
  }
  const xRaw = String(data.xAccount || '').trim();
  const xAccount = normalizeXAccount_(xRaw);
  if (xRaw && !xAccount) {
    return jsonOut({ status: 'error', message: 'Xアカウントの形式が正しくありません（例：@akun）' });
  }
  if (phase === 'preorder') {
    if (method !== 'card') {
      return jsonOut({ status: 'error', code: 'preorder', message: '事前受付はクレジットカード払いのみです' });
    }
    if (!email && !xAccount) {
      return jsonOut({ status: 'error', code: 'preorder', message: '事前受付では、メールアドレスかXアカウントのどちらかを入力してください' });
    }
  }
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
    if (pair[0] === 'Back' && !needsBack) return;   // 缶バッジ・ステッカーは裏面を保存しない
    const dataUrl = data['image' + pair[0]];
    if (!dataUrl) return;
    const m = String(dataUrl).match(/^data:(image\/[\w.+-]+);base64,(.+)$/);
    if (!m) return;
    const blob = Utilities.newBlob(Utilities.base64Decode(m[2]), m[1],
      base + '_' + pair[1] + '_' + mode + '_' + stamp + '.png');
    files[pair[0]] = folder.createFile(blob);
  });
  const trashAll = () => Object.keys(files).forEach(k => { try { files[k].setTrashed(true); } catch (e) {} });

  if (!files.Front || (needsBack && !files.Back)) {
    trashAll();
    return jsonOut({ status: 'error', message: needsBack ? '表面・裏面の画像がそろっていません' : '画像がありません' });
  }

  // 2) カード払いなら Square で決済
  let payment = null;
  if (method === 'card') {
    const result = createSquarePayment_({
      sourceId: data.sourceId,
      idempotencyKey: String(data.idempotencyKey || Utilities.getUuid()).slice(0, 45),
      amount: amount,
      referenceId: receiptNo,
      note: productType + ' / ' + (data.name || '') + ' / 受付番号 ' + receiptNo + ' / ' + PHASE_LABELS[phase],
      email: email
    });
    if (!result.ok) {
      trashAll();
      return jsonOut({ status: 'error', code: 'payment', message: 'カード決済に失敗しました：' + result.message });
    }
    payment = result.payment;
  }

  // 2.5) ARキャラを選んでいたら、keychain-ar にキーホルダーを登録して NFC の URL をもらう。
  //      失敗しても注文は成功のまま（記録に残してスタッフが対応する）
  let nfcUrl = needsBack ? String(data.nfcUrl || '') : '';
  let ar = null;
  if (needsBack && data.arPickToken) {
    ar = linkArKeychain_({
      pickToken: String(data.arPickToken), receiptNo: receiptNo,
      imageFront: data.imageFront, imageBack: data.imageBack
    });
    if (ar.ok) nfcUrl = ar.viewUrl;
  }

  // 3) スプレッドシートに記録（画像と決済は完了しているので、記録失敗でも成功を返す）
  //    列は見出しの名前で探して書く（印刷アプリが足した「印刷状況」列などとずれないように）
  try {
    appendLogRow_(getLogSheet_(), Object.assign({
      'イベント': EVENT_NAME, '日時': new Date(), '受付番号': receiptNo, 'お名前': data.name || '', 'BOOTH注文番号': data.orderId || '',
      'メール': email, '備考': data.note || '',
      '表URL': files.Front.getUrl(), '裏URL': files.Back ? files.Back.getUrl() : '', 'フチ設定': mode,
      'NFC URL': nfcUrl, '商品タイプ': productType,
      '支払い方法': PAYMENT_LABELS[method], '金額': method === 'booth' ? '' : amount,
      'Square決済ID': payment ? payment.id : '',
      '決済ステータス': payment ? payment.status : (method === 'cash' ? '未収' : ''),
      'Squareレシート': payment ? (payment.receipt_url || '') : '',
      'Xアカウント': xAccount, '受付区分': PHASE_LABELS[phase]
    }, ar ? {
      'ARユーザーID': ar.userId || '', 'ARキャラ': ar.characterName || '',
      'AR連携': ar.ok ? '登録済み' : ('失敗：' + ar.message)
    } : {}));
  } catch (logErr) {
    Logger.log('スプレッドシート記録に失敗しました: ' + logErr);
  }

  // 4) 受付完了メール（メールアドレスがあるときだけ。送れなくても注文は成功扱い）
  let mailSent = false;
  if (isEmail_(email)) {
    try {
      const mail = buildConfirmationMail_({
        name: data.name, receiptNo: receiptNo, productType: productType, mode: mode, method: method,
        amount: amount, orderId: data.orderId, receiptUrl: payment ? (payment.receipt_url || '') : '',
        nfcUrl: nfcUrl, arCharacter: ar && ar.ok ? (ar.characterName || 'キャラ') : '',
        note: data.note, phase: phase
      });
      MailApp.sendEmail({ to: email, subject: mail.subject, body: mail.body, name: MAIL_FROM_NAME });
      mailSent = true;
    } catch (mailErr) {
      Logger.log('受付完了メールの送信に失敗しました: ' + mailErr);
    }
  }

  return jsonOut({
    status: 'ok',
    mailSent: mailSent,
    phase: phase,
    receiptNo: receiptNo,
    paymentMethod: method,
    amount: method === 'booth' ? 0 : amount,
    paymentStatus: payment ? payment.status : '',
    arLinked: !!(ar && ar.ok),
    receiptUrl: payment ? (payment.receipt_url || '') : ''
  });
}

/**
 * keychain-ar（プリントキーホルダーAR）の GAS に、キーホルダーの登録を頼む。
 * Script Properties の AR_LINK_URL（keychain-ar の /exec）と AR_LINK_SECRET（向こうの LINK_SECRET と同じ値）が要る。
 * 戻り値：{ ok, userId, characterName, viewUrl, message }
 */
function linkArKeychain_(p) {
  const props = PropertiesService.getScriptProperties();
  const url = props.getProperty('AR_LINK_URL');
  const secret = props.getProperty('AR_LINK_SECRET');
  if (!url || !secret) return { ok: false, message: 'AR連携が未設定です' };
  try {
    const res = UrlFetchApp.fetch(url, {
      method: 'post', contentType: 'text/plain;charset=utf-8', muteHttpExceptions: true,
      payload: JSON.stringify({
        action: 'link_keychain', secret: secret, pickToken: p.pickToken, receiptNo: p.receiptNo,
        imageFront: p.imageFront, imageBack: p.imageBack
      })
    });
    const json = JSON.parse(res.getContentText() || '{}');
    if (json.status !== 'ok' || !/^https:\/\//.test(String(json.viewUrl || '')) || String(json.viewUrl).length > 130) {
      return { ok: false, message: String(json.message || ('HTTP ' + res.getResponseCode())).slice(0, 100) };
    }
    return { ok: true, userId: json.userId, characterName: json.characterName, viewUrl: json.viewUrl };
  } catch (err) {
    Logger.log('AR連携に失敗しました: ' + err);
    return { ok: false, message: String(err).slice(0, 100) };
  }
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
  if (isEmail_(p.email)) body.buyer_email_address = String(p.email).trim();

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

function isEmail_(s) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(s || '').trim());
}

/**
 * X（旧Twitter）のアカウントを「@ユーザー名」にそろえる。形式が違えば空文字。
 * 受け付ける形：akun / @akun / ＠akun / https://x.com/akun / twitter.com/akun?s=20
 */
function normalizeXAccount_(s) {
  let v = String(s || '').trim().replace(/^＠/, '@');
  const m = v.match(/^(?:https?:\/\/)?(?:www\.|mobile\.)?(?:x|twitter)\.com\/@?([^\/?#\s]+)/i);
  if (m) v = m[1];
  v = v.replace(/^@/, '');
  return /^[A-Za-z0-9_]{1,15}$/.test(v) ? '@' + v : '';
}

/** 受付完了メールの件名と本文（プレーンテキスト） */
function buildConfirmationMail_(o) {
  const yen = (n) => '¥' + Number(n).toLocaleString('ja-JP');
  const product = o.productType === '缶バッジ' ? '缶バッジ' : o.productType + '（' + o.mode + '）';
  const lines = [
    String(o.name || '').trim() ? String(o.name).trim() + ' 様' : 'お客様',
    '',
    'A-kun Factory の画像受付フォームから、ご注文を受け付けました。',
    'ご注文の内容は次のとおりです。',
    '',
    '受付番号：' + o.receiptNo,
    '商品：' + product
  ];
  if (o.method === 'card') {
    lines.push('お支払い方法：クレジットカード');
    lines.push('お支払い金額：' + yen(o.amount) + '（お支払い済み）');
    if (o.receiptUrl) lines.push('領収書：' + o.receiptUrl);
  } else if (o.method === 'cash') {
    lines.push('お支払い方法：現金（会場でお支払い）');
    lines.push('お支払い金額：' + yen(o.amount) + '（未払い）');
  } else {
    lines.push('お支払い方法：BOOTH（ご注文済み）');
    lines.push('BOOTHの注文番号：' + String(o.orderId || '').trim());
  }
  if (o.arCharacter) lines.push('ARキャラ：' + o.arCharacter + '（キーホルダーにスマホをかざすとARで出ます）');
  if (o.nfcUrl) lines.push('キーホルダーにかざしたとき開くURL：' + o.nfcUrl);
  if (o.note) lines.push('備考：' + o.note);
  lines.push('');
  if (o.phase === 'preorder') {
    lines.push('事前受付のご注文は、前日までに印刷してご用意します。');
    lines.push('お受け取り：' + PICKUP_NOTE);
    lines.push('');
  }
  if (o.method === 'cash') {
    lines.push('会場でこの受付番号をスタッフに伝えて、' + yen(o.amount) + ' を現金でお支払いください。');
    lines.push('');
  } else if (o.method === 'booth') {
    lines.push('BOOTHのご注文と照合して製作します。');
    lines.push('');
  }
  lines.push('このメールは、受付フォームから送信したときに自動でお送りしています。');
  lines.push('');
  lines.push(MAIL_FROM_NAME);
  return {
    subject: '【A-kun Factory】ご注文を受け付けました（受付番号 ' + o.receiptNo + '）',
    body: lines.join('\n')
  };
}

/**
 * 受付完了メールの見本を自分宛てに送る。メール送信の権限を承認するときにも使う
 * （スクリプトエディタでこの関数を選んで「実行」）。
 */
function sendTestMail() {
  const me = Session.getEffectiveUser().getEmail();
  [['card', 'preorder'], ['cash', 'venue']].forEach(function (pair) {
    const method = pair[0];
    const mail = buildConfirmationMail_({
      name: 'テスト', receiptNo: '000000-TEST', productType: 'キーホルダー', mode: 'フチあり', method: method,
      amount: PRICES['キーホルダー'], orderId: '', receiptUrl: method === 'card' ? 'https://squareup.com/receipt/preview/xxxx' : '',
      nfcUrl: 'https://example.com/', note: '', phase: pair[1]
    });
    MailApp.sendEmail({ to: me, subject: '[見本] ' + mail.subject, body: mail.body, name: MAIL_FROM_NAME });
  });
  Logger.log('見本を ' + me + ' に送りました');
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
    phase: currentPhase_(),
    preorderUntil: PREORDER_UNTIL.toISOString(),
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

/** 'preorder'（事前受付）か 'venue'（当日受付）。期間外の判定は isOpen_ で別にする */
function currentPhase_() {
  return new Date() < PREORDER_UNTIL ? 'preorder' : 'venue';
}

/** FOLDER_ID があればそれを、無ければ FOLDER_NAME のフォルダを取得（無ければ作成）。 */
function getUploadFolder_() {
  if (FOLDER_ID) return DriveApp.getFolderById(FOLDER_ID);
  const it = DriveApp.getFoldersByName(FOLDER_NAME);
  return it.hasNext() ? it.next() : DriveApp.createFolder(FOLDER_NAME);
}

/** 印刷アプリが画像を読んでよいフォルダの ID（いまの保存先＋以前のイベント別フォルダ） */
function readableFolderIds_() {
  const ids = [getUploadFolder_().getId()];
  if (!FOLDER_ID) {
    LEGACY_EVENT_SUFFIXES.forEach(function (suffix) {
      const it = DriveApp.getFoldersByName(FOLDER_NAME + suffix);
      while (it.hasNext()) ids.push(it.next().getId());
    });
  }
  return ids;
}

const LOG_HEADER = ['イベント', '日時', '受付番号', 'お名前', 'BOOTH注文番号', 'メール', '備考', '表URL', '裏URL', 'フチ設定',
  'NFC URL', '商品タイプ', '支払い方法', '金額', 'Square決済ID', '決済ステータス', 'Squareレシート',
  'Xアカウント', '受付区分'];

/**
 * 記録用スプレッドシート（全イベント共通）の先頭シート。
 * SHEET_ID → Script Properties の LOG_SHEET_ID → 同じ名前のスプレッドシート → 新規作成 の順で探す
 */
function getLogSheet_() {
  if (SHEET_ID) return SpreadsheetApp.openById(SHEET_ID).getSheets()[0];
  const props = PropertiesService.getScriptProperties();
  const savedId = props.getProperty('LOG_SHEET_ID');
  if (savedId) return SpreadsheetApp.openById(savedId).getSheets()[0];
  let ss;
  const it = DriveApp.getFilesByName(LOG_SHEET_NAME);
  while (it.hasNext()) {
    const f = it.next();
    if (f.getMimeType() === MimeType.GOOGLE_SHEETS && !f.isTrashed()) { ss = SpreadsheetApp.openById(f.getId()); break; }
  }
  if (!ss) {
    ss = SpreadsheetApp.create(LOG_SHEET_NAME);
    ss.getSheets()[0].appendRow(LOG_HEADER);
  }
  props.setProperty('LOG_SHEET_ID', ss.getId());
  return ss.getSheets()[0];
}

/** 見出しの名前で列を探して1行足す。見出しに無い列は右端に足す */
function appendLogRow_(sheet, record) {
  const lastCol = Math.max(sheet.getLastColumn(), 1);
  const header = sheet.getRange(1, 1, 1, lastCol).getValues()[0].map(String);
  let width = header.filter(String).length ? lastCol : 0;
  Object.keys(record).forEach(function (name) {
    if (header.indexOf(name) < 0) {
      sheet.getRange(1, width + 1).setValue(name);
      header[width] = name;
      width++;
    }
  });
  const row = [];
  for (let i = 0; i < width; i++) {
    row.push(Object.prototype.hasOwnProperty.call(record, header[i]) ? record[header[i]] : '');
  }
  sheet.appendRow(row);
}

// ───────────── 印刷アプリ用の管理 API ─────────────
// photo-layout-web-print の Android アプリ（qx20_print_app）が、受付一覧と画像を取り、
// 印刷したら「印刷状況」列に書き戻すために使う。
// Script Properties の ADMIN_PASSWORD が未設定なら、すべて拒否する。

const PRINT_STATUS_HEADER = '印刷状況';

function handleAdmin_(data) {
  const expected = PropertiesService.getScriptProperties().getProperty('ADMIN_PASSWORD');
  if (!expected || String(data.adminPassword || '') !== expected) {
    return jsonOut({ status: 'error', code: 'auth', message: '管理用パスワードが違います' });
  }
  if (data.action === 'admin_list') return jsonOut(adminList_());
  if (data.action === 'admin_image') return jsonOut(adminImage_(String(data.fileId || '')));
  if (data.action === 'admin_mark') return jsonOut(adminMark_(Number(data.row), String(data.receiptNo || ''), String(data.text || '')));
  if (data.action === 'admin_refund') return jsonOut(adminRefund_(Number(data.row), String(data.receiptNo || '')));
  if (data.action === 'admin_payment') return jsonOut(adminPayment_(Number(data.row), String(data.receiptNo || ''), data.paid === true));
  return jsonOut({ status: 'error', message: '不明な操作です' });
}

/** 「印刷状況」列の列番号（1始まり）。無ければ見出しを足す */
function printStatusColumn_(sheet) {
  const lastCol = Math.max(sheet.getLastColumn(), 1);
  const header = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  const idx = header.indexOf(PRINT_STATUS_HEADER);
  if (idx >= 0) return idx + 1;
  sheet.getRange(1, lastCol + 1).setValue(PRINT_STATUS_HEADER);
  return lastCol + 1;
}

function driveFileId_(url) {
  const m = String(url || '').match(/\/d\/([\w-]{20,})/) || String(url || '').match(/[?&]id=([\w-]{20,})/);
  return m ? m[1] : '';
}

/** 受付一覧。メールアドレスと決済IDは返さない */
function adminList_() {
  const sheet = getLogSheet_();
  const statusCol = printStatusColumn_(sheet);
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return { status: 'ok', orders: [] };
  const values = sheet.getRange(1, 1, lastRow, sheet.getLastColumn()).getValues();
  const header = values[0];
  const col = (name) => header.indexOf(name);
  const eventCol = col('イベント');
  const orders = [];
  for (let i = 1; i < values.length; i++) {
    const r = values[i];
    const receiptNo = String(r[col('受付番号')] || '');
    if (!receiptNo) continue;
    // イベントでは絞り込まない（印刷アプリが全件を新着順に出す）。どのイベントの注文かは event で返す
    const event = eventCol >= 0 ? String(r[eventCol] || '') : '';
    const at = r[col('日時')];
    orders.push({
      row: i + 1,
      at: at instanceof Date ? at.toISOString() : String(at || ''),
      receiptNo: receiptNo,
      name: String(r[col('お名前')] || ''),
      note: String(r[col('備考')] || ''),
      productType: String(r[col('商品タイプ')] || ''),
      mode: String(r[col('フチ設定')] || ''),
      payment: String(r[col('支払い方法')] || ''),
      amount: col('金額') >= 0 ? (Number(r[col('金額')]) || 0) : 0,
      paymentStatus: String(r[col('決済ステータス')] || ''),
      frontId: driveFileId_(r[col('表URL')]),
      backId: driveFileId_(r[col('裏URL')]),
      // キーホルダーの NFC タグに書く URL（印刷アプリが QR コードで出す）。無い注文は空
      nfcUrl: col('NFC URL') >= 0 ? String(r[col('NFC URL')] || '') : '',
      printStatus: String(r[statusCol - 1] || ''),
      // 新宿から足した項目（古い記録には無いので空）
      xAccount: col('Xアカウント') >= 0 ? String(r[col('Xアカウント')] || '') : '',
      phase: col('受付区分') >= 0 ? String(r[col('受付区分')] || '') : '',
      event: event
    });
  }
  // 支払い状況は Square だけで持つ。受付番号（reference_id）で照合する。BOOTH は Square を通らないので支払い済み
  let oldest = null;
  orders.forEach(o => { const d = new Date(o.at); if (!isNaN(d) && (!oldest || d < oldest)) oldest = d; });
  const known = orders.length ? squarePaidByReference_(oldest ? new Date(oldest.getTime() - 24 * 3600 * 1000) : null) : { ok: true, paid: {} };
  orders.forEach(o => {
    if (o.payment === PAYMENT_LABELS.booth) o.paid = true;
    else o.paid = known.ok ? !!known.paid[o.receiptNo] : null;
  });
  return { status: 'ok', orders: orders, squareOk: known.ok, squareError: known.ok ? '' : known.message };
}

/** 受付フォルダの中の画像だけを base64 で返す（他の Drive ファイルは読ませない） */
function adminImage_(fileId) {
  if (!/^[\w-]{20,}$/.test(fileId)) return { status: 'error', message: 'ファイルIDが不正です' };
  const file = DriveApp.getFileById(fileId);
  const folderIds = readableFolderIds_();
  let inFolder = false;
  const parents = file.getParents();
  while (parents.hasNext()) {
    if (folderIds.indexOf(parents.next().getId()) >= 0) { inFolder = true; break; }
  }
  if (!inFolder) return { status: 'error', message: '受付フォルダの画像ではありません' };
  const blob = file.getBlob();
  return {
    status: 'ok',
    fileId: fileId,
    name: file.getName(),
    mimeType: blob.getContentType(),
    data: Utilities.base64Encode(blob.getBytes())
  };
}

/** 「印刷状況」列に書き込む。行がずれていないか受付番号で確かめる */
function adminMark_(row, receiptNo, text) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sheet = getLogSheet_();
    if (!(row >= 2 && row <= sheet.getLastRow())) return { status: 'error', message: '行番号が範囲外です' };
    const header = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    const receiptCol = header.indexOf('受付番号') + 1;
    const actual = String(sheet.getRange(row, receiptCol).getValue() || '');
    if (actual !== receiptNo) return { status: 'error', message: '受付番号が一致しません（行が変わった可能性があります）' };
    const statusCol = printStatusColumn_(sheet);
    const value = text.slice(0, 200) || ('印刷済み ' + Utilities.formatDate(new Date(), 'Asia/Tokyo', 'yyyy-MM-dd HH:mm'));
    sheet.getRange(row, statusCol).setValue(value);
    return { status: 'ok', row: row, printStatus: value };
  } finally {
    lock.releaseLock();
  }
}

/**
 * 会場払い（現金）の受け取りを Square に記録する（シートには書かない。支払い状況は Square だけで持つ）。
 * 冪等キーを受付番号から作るので、二度押しても Square の支払いは 1 件。
 * 取り消しは返金（admin_refund または Square のダッシュボード）。返金すると一覧で未収に戻る。
 * 現金以外の注文、行と受付番号が合わないとき、すでに Square に支払いがあるときは記録しない。
 */
function adminPayment_(row, receiptNo, paid) {
  if (!paid) return { status: 'error', message: '取り消すときは返金してください（返金すると未収に戻ります）' };
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sheet = getLogSheet_();
    if (!(row >= 2 && row <= sheet.getLastRow())) return { status: 'error', message: '行番号が範囲外です' };
    const header = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    const cell = (name) => header.indexOf(name) + 1;
    if (!cell('受付番号') || !cell('支払い方法') || !cell('金額')) return { status: 'error', message: 'シートに必要な列がありません' };
    const get = (name) => sheet.getRange(row, cell(name)).getValue();
    if (String(get('受付番号') || '') !== receiptNo) {
      return { status: 'error', message: '受付番号が一致しません（行が変わった可能性があります）' };
    }
    if (String(get('支払い方法') || '') !== PAYMENT_LABELS.cash) {
      return { status: 'error', message: '会場払い（現金）の注文ではありません' };
    }
    const at = get('日時');
    const since = at instanceof Date ? new Date(at.getTime() - 24 * 3600 * 1000) : null;
    const known = squarePaidByReference_(since);
    if (!known.ok) return { status: 'error', message: 'Square の決済を確認できません: ' + known.message };
    if (known.paid[receiptNo]) return { status: 'ok', row: row, paid: true, paymentId: known.paid[receiptNo].id, already: true };
    const amount = Number(get('金額'));
    if (!(amount > 0)) return { status: 'error', message: '金額が読めません' };
    const event = cell('イベント') ? String(get('イベント') || '') : '';
    const result = createSquareCashPayment_(receiptNo, amount, event, known.refunded[receiptNo] || 0);
    if (!result.ok) return { status: 'error', message: 'Square に記録できませんでした: ' + result.message };
    return { status: 'ok', row: row, paid: true, paymentId: result.payment.id };
  } finally {
    lock.releaseLock();
  }
}

/**
 * 注文の Square の支払いを返金する（カード・現金とも。残りの全額）。
 * 冪等キーを支払いIDから作るので、二度押しても返金は 1 回。
 * 支払いが無い（未収・返金済み）ときや、行と受付番号が合わないときは何もしない。
 */
function adminRefund_(row, receiptNo) {
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const sheet = getLogSheet_();
    if (!(row >= 2 && row <= sheet.getLastRow())) return { status: 'error', message: '行番号が範囲外です' };
    const header = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
    const cell = (name) => header.indexOf(name) + 1;
    const get = (name) => sheet.getRange(row, cell(name)).getValue();
    if (!cell('受付番号') || String(get('受付番号') || '') !== receiptNo) {
      return { status: 'error', message: '受付番号が一致しません（行が変わった可能性があります）' };
    }
    const at = cell('日時') ? get('日時') : null;
    const since = at instanceof Date ? new Date(at.getTime() - 24 * 3600 * 1000) : null;
    const known = squarePaidByReference_(since);
    if (!known.ok) return { status: 'error', message: 'Square の決済を確認できません: ' + known.message };
    const p = known.paid[receiptNo];
    if (!p || !(p.remaining > 0)) return { status: 'error', message: 'Square に返金できる支払いがありません' };

    const token = PropertiesService.getScriptProperties().getProperty('SQUARE_ACCESS_TOKEN');
    const res = UrlFetchApp.fetch(squareBaseUrl_() + '/v2/refunds', {
      method: 'post',
      contentType: 'application/json',
      headers: { 'Authorization': 'Bearer ' + token, 'Square-Version': SQUARE_API_VERSION },
      payload: JSON.stringify({
        idempotency_key: ('refund-' + p.id).slice(0, 45),
        payment_id: p.id,
        amount_money: { amount: p.remaining, currency: 'JPY' },
        reason: ('印刷アプリから返金 受付番号 ' + receiptNo).slice(0, 192)
      }),
      muteHttpExceptions: true
    });
    const json = JSON.parse(res.getContentText() || '{}');
    if (res.getResponseCode() >= 300 || !json.refund) {
      const errs = (json.errors || []).map(er => er.detail || er.code).join(' / ');
      Logger.log('Square refund error ' + res.getResponseCode() + ': ' + res.getContentText());
      return { status: 'error', message: '返金できませんでした: ' + (errs || ('HTTP ' + res.getResponseCode())) };
    }
    if (json.refund.status === 'FAILED' || json.refund.status === 'REJECTED') {
      return { status: 'error', message: '返金できませんでした（' + json.refund.status + '）' };
    }
    return { status: 'ok', row: row, refundId: json.refund.id, refundStatus: json.refund.status, amount: p.remaining };
  } finally {
    lock.releaseLock();
  }
}

/**
 * Square の支払いを受付番号（reference_id）で引けるようにする。
 * ListPayments は reference_id で絞り込めないので、since 以降の支払いを取って照合する。
 * 完了していて全額返金されていない支払いだけを「支払い済み」とする。
 * 戻り値: { ok: true, paid: { 受付番号: { id, remaining } }, refunded: { 受付番号: 全額返金済みの件数 } } / { ok: false, message }
 */
function squarePaidByReference_(since) {
  const props = PropertiesService.getScriptProperties();
  const token = props.getProperty('SQUARE_ACCESS_TOKEN');
  const locationId = squareIds_().locationId;
  if (!token || !locationId) return { ok: false, message: '決済の設定が未完了です' };
  const paid = {};
  const refundedCount = {};
  let cursor = '';
  for (let page = 0; page < 50; page++) {
    const q = ['location_id=' + encodeURIComponent(locationId), 'limit=100', 'sort_order=ASC'];
    if (since) q.push('begin_time=' + encodeURIComponent(since.toISOString()));
    if (cursor) q.push('cursor=' + encodeURIComponent(cursor));
    const res = UrlFetchApp.fetch(squareBaseUrl_() + '/v2/payments?' + q.join('&'), {
      method: 'get',
      headers: { 'Authorization': 'Bearer ' + token, 'Square-Version': SQUARE_API_VERSION },
      muteHttpExceptions: true
    });
    const json = JSON.parse(res.getContentText() || '{}');
    if (res.getResponseCode() >= 300) {
      const errs = (json.errors || []).map(er => er.detail || er.code).join(' / ');
      Logger.log('Square list error ' + res.getResponseCode() + ': ' + res.getContentText());
      return { ok: false, message: errs || ('HTTP ' + res.getResponseCode()) };
    }
    (json.payments || []).forEach(p => {
      const ref = String(p.reference_id || '');
      if (!ref || p.status !== 'COMPLETED') return;
      const total = Number((p.total_money || p.amount_money || {}).amount || 0);
      const refunded = Number((p.refunded_money || {}).amount || 0);
      if (refunded >= total && total > 0) { refundedCount[ref] = (refundedCount[ref] || 0) + 1; return; }
      paid[ref] = { id: p.id, remaining: total - refunded };
    });
    cursor = json.cursor || '';
    if (!cursor) return { ok: true, paid: paid, refunded: refundedCount };
  }
  return { ok: false, message: '支払いが多すぎて照合しきれません' };
}

/**
 * 会場で受け取った現金を Square に記録する（CreatePayment の source_id: CASH）。
 * https://developer.squareup.com/docs/payments-api/take-payments/cash-payments
 */
function createSquareCashPayment_(receiptNo, amount, event, refundedBefore) {
  const props = PropertiesService.getScriptProperties();
  const token = props.getProperty('SQUARE_ACCESS_TOKEN');
  const locationId = squareIds_().locationId;
  if (!token || !locationId) return { ok: false, message: '決済の設定が未完了です' };
  const money = { amount: amount, currency: 'JPY' };
  const body = {
    // 同じ受付番号なら同じキー。二度押し・再送でも二重に記録しない。返金した後に受け取り直すときは別のキーにする
    idempotency_key: ('cash-' + receiptNo + (refundedBefore ? '-' + refundedBefore : '')).slice(0, 45),
    source_id: 'CASH',
    amount_money: money,
    cash_details: { buyer_supplied_money: money, change_back_money: { amount: 0, currency: 'JPY' } },
    location_id: locationId,
    autocomplete: true,
    reference_id: receiptNo,
    note: ('会場払い（現金） 受付番号 ' + receiptNo + (event ? ' / ' + event : '')).slice(0, 500)
  };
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
    Logger.log('Square cash error ' + res.getResponseCode() + ': ' + res.getContentText());
    return { ok: false, message: errs || ('HTTP ' + res.getResponseCode()) };
  }
  if (json.payment.status !== 'COMPLETED') return { ok: false, message: 'ステータス ' + json.payment.status };
  return { ok: true, payment: json.payment };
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
    ADMIN_PASSWORD: '',       // 印刷アプリ用（受付ページとは別の値にする）
    SQUARE_ENV: '',           // 'sandbox' または 'production'
    SQUARE_APP_ID: '',
    SQUARE_LOCATION_ID: '',
    SQUARE_ACCESS_TOKEN: '',
    AR_LINK_URL: '',          // ARキャラ連携：keychain-ar の GAS /exec（使わないなら空のまま）
    AR_LINK_SECRET: ''        // keychain-ar の LINK_SECRET と同じ値
  };
  const props = PropertiesService.getScriptProperties();
  Object.keys(values).forEach(k => { if (values[k]) props.setProperty(k, values[k]); }); // 空欄は既存値を残す
  Logger.log(JSON.stringify(publicConfig_()));
}
