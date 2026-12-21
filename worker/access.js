// 管理画面の入口チェック。Cloudflare Access が付けた JWT（Cf-Access-Jwt-Assertion）を確かめる
// ACCESS_TEAM・ACCESS_AUD（vars）と ADMIN_EMAILS（secret、カンマ区切り）が全部そろっていないと誰も入れない

let certCache = { team: '', at: 0, keys: [] };

function b64urlToBytes(s) {
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
const decodePart = (s) => JSON.parse(new TextDecoder().decode(b64urlToBytes(s)));

async function teamKeys(team) {
  if (certCache.team === team && Date.now() - certCache.at < 3600000) return certCache.keys;
  const res = await fetch(`https://${team}.cloudflareaccess.com/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error('Access の鍵を取得できませんでした');
  const { keys = [] } = await res.json();
  certCache = { team, at: Date.now(), keys };
  return keys;
}

/** 入ってよい人ならメールアドレス、だめなら '' */
export async function adminEmail(request, env) {
  const host = new URL(request.url).hostname;
  // 手元（wrangler dev）だけの抜け道。本番のホスト名では使えない
  if (env.DEV_ADMIN_EMAIL && (host === 'localhost' || host === '127.0.0.1')) return env.DEV_ADMIN_EMAIL;

  const team = String(env.ACCESS_TEAM || '').trim();
  const aud = String(env.ACCESS_AUD || '').trim();
  const allowed = String(env.ADMIN_EMAILS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  const token = request.headers.get('Cf-Access-Jwt-Assertion') || '';
  if (!team || !aud || !allowed.length || !token) return '';
  try {
    const [h, p, sig] = token.split('.');
    const header = decodePart(h);
    const payload = decodePart(p);
    if (header.alg !== 'RS256') return '';
    const jwk = (await teamKeys(team)).find((k) => k.kid === header.kid);
    if (!jwk) return '';
    const key = await crypto.subtle.importKey('jwk', jwk, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
    const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, b64urlToBytes(sig), new TextEncoder().encode(h + '.' + p));
    if (!ok) return '';
    const now = Date.now() / 1000;
    const auds = Array.isArray(payload.aud) ? payload.aud : [payload.aud];
    if (!auds.includes(aud)) return '';
    if (payload.iss !== `https://${team}.cloudflareaccess.com`) return '';
    if (!(payload.exp > now) || (payload.nbf && payload.nbf > now + 60)) return '';
    const email = String(payload.email || '').toLowerCase();
    return allowed.includes(email) ? email : '';
  } catch (e) {
    console.error('access', e && e.message);
    return '';
  }
}
