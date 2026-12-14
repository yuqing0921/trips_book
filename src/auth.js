// 登入驗證。網站前面由 Cloudflare Access 擋著，這裡再確認一次請求真的通過了 Access，
// 這樣就算 Access 設定被關掉，API 也不會把資料給沒登入的人（預設拒絕）。
//
// 依序嘗試三種方式：
// 1. ctx.access：Worker 開了 Access 之後 Cloudflare 直接提供的身分。
// 2. Cf-Access-Jwt-Assertion 標頭：自己驗簽章。需要設定 TEAM_DOMAIN 和 POLICY_AUD 兩個變數。
// 3. 本機開發：只有在 localhost 而且 .dev.vars 設了 DEV_EMAIL 才會生效。

const enc = new TextEncoder();
let keyCache = { at: 0, team: "", keys: new Map() };

function b64url(s) {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  const u = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i);
  return u;
}

async function accessKeys(team) {
  if (keyCache.team === team && Date.now() - keyCache.at < 3600e3 && keyCache.keys.size) return keyCache.keys;
  const r = await fetch(team + "/cdn-cgi/access/certs");
  if (!r.ok) throw new Error("certs " + r.status);
  const j = await r.json();
  const keys = new Map();
  for (const k of j.keys || []) {
    keys.set(k.kid, await crypto.subtle.importKey("jwk", k, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]));
  }
  keyCache = { at: Date.now(), team, keys };
  return keys;
}

async function verifyAccessJwt(token, team, aud) {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const header = JSON.parse(new TextDecoder().decode(b64url(parts[0])));
  if (header.alg !== "RS256") return null;
  let keys = await accessKeys(team);
  if (!keys.has(header.kid)) { keyCache.at = 0; keys = await accessKeys(team); } // 金鑰輪替
  const key = keys.get(header.kid);
  if (!key) return null;
  const ok = await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, b64url(parts[2]), enc.encode(parts[0] + "." + parts[1]));
  if (!ok) return null;
  const p = JSON.parse(new TextDecoder().decode(b64url(parts[1])));
  const now = Date.now() / 1000;
  if (typeof p.exp !== "number" || p.exp < now) return null;
  if (typeof p.nbf === "number" && p.nbf > now + 60) return null;
  if (p.iss !== team) return null;
  const auds = Array.isArray(p.aud) ? p.aud : [p.aud];
  if (!auds.includes(aud)) return null;
  return p.email ? String(p.email).toLowerCase() : null;
}

// 回傳 { email, via }；沒登入回傳 null
export async function identify(request, env, ctx) {
  if (ctx && ctx.access) {
    try {
      const id = await ctx.access.getIdentity();
      if (id && id.email) return { email: String(id.email).toLowerCase(), via: "access" };
    } catch (e) {}
  }
  const team = String(env.TEAM_DOMAIN || "").replace(/\/+$/, "");
  const aud = String(env.POLICY_AUD || "");
  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (token && team && aud) {
    try {
      const email = await verifyAccessJwt(token, team, aud);
      if (email) return { email, via: "jwt" };
    } catch (e) {}
  }
  const host = new URL(request.url).hostname;
  if (env.DEV_EMAIL && (host === "localhost" || host === "127.0.0.1")) {
    return { email: String(env.DEV_EMAIL).toLowerCase(), via: "dev" };
  }
  return null;
}
