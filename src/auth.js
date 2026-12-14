// 登入：用 Google 帳號登入，只放行名單上的 email，登入後用簽章過的 cookie 記住。
//
// 流程：
// 1. 頁面上的 Google 登入按鈕把使用者帶去 Google，登入後 Google 把一張「身分憑證」POST 回 /api/login。
// 2. 這裡驗證憑證真的是 Google 簽的、是發給這個 App 的、沒過期，而且 email 在允許名單裡。
// 3. 通過就發一個 cookie（內容是 email 和到期時間，加上只有這個 Worker 算得出來的簽章）。
// 4. 之後每個 /api 請求都驗這個 cookie；驗不過一律當作沒登入。
//
// 設定（wrangler.jsonc 的 vars）：
//   GOOGLE_CLIENT_ID      Google 用戶端 ID
//   ALLOWED_EMAIL_HASHES  允許登入的 email 的 SHA-256（小寫 email 算出來的十六進位字串，多個用逗號分開）。
//                         存雜湊而不是 email 本身，是因為這個專案是公開的。
// 本機開發：.dev.vars 設 DEV_EMAIL，只在 localhost 生效。

const enc = new TextEncoder(), dec = new TextDecoder();
const COOKIE = "__Host-tb";
const SESSION_DAYS = 90;
const GOOGLE_CERTS = "https://www.googleapis.com/oauth2/v3/certs";
const GOOGLE_ISS = ["https://accounts.google.com", "accounts.google.com"];

function b64urlDecode(s) {
  const b = atob(s.replace(/-/g, "+").replace(/_/g, "/"));
  const u = new Uint8Array(b.length);
  for (let i = 0; i < b.length; i++) u[i] = b.charCodeAt(i);
  return u;
}
function b64urlEncode(u) {
  let s = "";
  for (const c of new Uint8Array(u)) s += String.fromCharCode(c);
  return btoa(s).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
const hex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");

export async function emailHash(email) {
  return hex(await crypto.subtle.digest("SHA-256", enc.encode(String(email).trim().toLowerCase())));
}

async function isAllowed(env, email) {
  const list = String(env.ALLOWED_EMAIL_HASHES || "").toLowerCase().split(",").map((s) => s.trim()).filter(Boolean);
  if (!list.length) return false; // 名單是空的就誰都不放行
  return list.includes(await emailHash(email));
}

// ---- Google 身分憑證 ----
let certCache = { at: 0, keys: new Map() };
async function googleKeys(force) {
  if (!force && Date.now() - certCache.at < 3600e3 && certCache.keys.size) return certCache.keys;
  const r = await fetch(GOOGLE_CERTS);
  if (!r.ok) throw new Error("certs " + r.status);
  const keys = new Map();
  for (const k of (await r.json()).keys || []) {
    keys.set(k.kid, await crypto.subtle.importKey("jwk", k, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]));
  }
  certCache = { at: Date.now(), keys };
  return keys;
}

// 驗過回傳小寫 email，否則回傳 null
export async function verifyGoogleToken(token, clientId) {
  if (!clientId) return null;
  const parts = String(token || "").split(".");
  if (parts.length !== 3) return null;
  let header, p;
  try { header = JSON.parse(dec.decode(b64urlDecode(parts[0]))); p = JSON.parse(dec.decode(b64urlDecode(parts[1]))); } catch (e) { return null; }
  if (header.alg !== "RS256" || !header.kid) return null;
  let keys = await googleKeys(false);
  if (!keys.has(header.kid)) keys = await googleKeys(true); // 金鑰輪替
  const key = keys.get(header.kid);
  if (!key) return null;
  let sig; try { sig = b64urlDecode(parts[2]); } catch (e) { return null; }
  if (!(await crypto.subtle.verify("RSASSA-PKCS1-v1_5", key, sig, enc.encode(parts[0] + "." + parts[1])))) return null;
  const now = Date.now() / 1000;
  if (typeof p.exp !== "number" || p.exp < now) return null;
  if (!GOOGLE_ISS.includes(p.iss)) return null;
  if (p.aud !== clientId) return null;
  if (p.email_verified !== true && p.email_verified !== "true") return null;
  return p.email ? String(p.email).toLowerCase() : null;
}

// ---- 登入狀態 cookie ----
// 簽章用的密鑰第一次用到時隨機產生，存在資料庫裡，不進版控。
let secretKey = null;
async function sessionKey(db) {
  if (secretKey) return secretKey;
  let row = await db.prepare(`SELECT value FROM _config WHERE key = 'session_secret'`).first();
  if (!row) {
    const fresh = b64urlEncode(crypto.getRandomValues(new Uint8Array(32)));
    await db.prepare(`INSERT OR IGNORE INTO _config (key, value) VALUES ('session_secret', ?)`).bind(fresh).run();
    row = await db.prepare(`SELECT value FROM _config WHERE key = 'session_secret'`).first();
  }
  secretKey = await crypto.subtle.importKey("raw", b64urlDecode(row.value), { name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
  return secretKey;
}

async function makeSession(db, email) {
  const body = b64urlEncode(enc.encode(JSON.stringify({ email, exp: Math.floor(Date.now() / 1000) + SESSION_DAYS * 86400 })));
  const sig = b64urlEncode(await crypto.subtle.sign("HMAC", await sessionKey(db), enc.encode(body)));
  return body + "." + sig;
}

async function readSession(db, value) {
  const [body, sig] = String(value || "").split(".");
  if (!body || !sig) return null;
  let sigBytes; try { sigBytes = b64urlDecode(sig); } catch (e) { return null; }
  if (!(await crypto.subtle.verify("HMAC", await sessionKey(db), sigBytes, enc.encode(body)))) return null;
  let p; try { p = JSON.parse(dec.decode(b64urlDecode(body))); } catch (e) { return null; }
  if (!p || typeof p.exp !== "number" || p.exp < Date.now() / 1000 || !p.email) return null;
  return String(p.email).toLowerCase();
}

function cookies(request) {
  const out = {};
  for (const part of (request.headers.get("Cookie") || "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}
const setCookie = (value, maxAge) => `${COOKIE}=${value}; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=${maxAge}`;

// 回傳 { email, via }；沒登入回傳 null
export async function identify(request, env) {
  const host = new URL(request.url).hostname;
  if (env.DEV_EMAIL && (host === "localhost" || host === "127.0.0.1")) {
    return { email: String(env.DEV_EMAIL).toLowerCase(), via: "dev" };
  }
  const email = await readSession(env.DB, cookies(request)[COOKIE]);
  // 每次都重查名單：把人從名單拿掉後，他手上還沒過期的 cookie 也立刻失效
  if (email && (await isAllowed(env, email))) return { email, via: "session" };
  return null;
}

// POST /api/login：Google 登入完成後把憑證送到這裡
export async function login(request, env) {
  const back = (q) => new Response(null, { status: 303, headers: { Location: "/" + (q ? "?login=" + q : ""), "Cache-Control": "no-store" } });
  let form;
  try { form = await request.formData(); } catch (e) { return back("failed"); }
  // Google 會同時在 cookie 和表單各放一份同樣的隨機值，兩邊對得上才是從我們頁面發起的登入
  const csrf = form.get("g_csrf_token");
  if (!csrf || csrf !== cookies(request)["g_csrf_token"]) return back("failed");
  let email = null;
  try { email = await verifyGoogleToken(form.get("credential"), env.GOOGLE_CLIENT_ID); } catch (e) { console.error(e); }
  if (!email) return back("failed");
  if (!(await isAllowed(env, email))) return back("denied");
  const res = back("");
  res.headers.append("Set-Cookie", setCookie(await makeSession(env.DB, email), SESSION_DAYS * 86400));
  return res;
}

export function logout() {
  return new Response(JSON.stringify({ ok: true }), {
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Set-Cookie": setCookie("", 0) },
  });
}
