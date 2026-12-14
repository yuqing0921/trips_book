// 旅遊行程 App 的後端。靜態檔案（public/）由 Cloudflare 直接提供，只有 /api/* 會進到這裡。
import { identify, login, logout } from "./auth.js";
import { ensureSchema } from "./migrations.js";

const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (!url.pathname.startsWith("/api/")) return env.ASSETS.fetch(request);
    try {
      await ensureSchema(env.DB);
      // 不用登入就能用的只有這三個：登入設定、登入、登出
      if (url.pathname === "/api/config" && request.method === "GET") return json({ ok: true, google_client_id: env.GOOGLE_CLIENT_ID || "" });
      if (url.pathname === "/api/login" && request.method === "POST") return login(request, env);
      // 改資料的請求只收自己網頁送來的，擋掉別的網站借用登入狀態
      if (request.method !== "GET") {
        const origin = request.headers.get("Origin");
        if (origin && origin !== url.origin) return json({ ok: false, error: "bad origin" }, 403);
      }
      if (url.pathname === "/api/logout" && request.method === "POST") return logout();
      const who = await identify(request, env);
      if (!who) return json({ ok: false, error: "unauthorized" }, 401);
      return await route(request, url, env, who);
    } catch (err) {
      console.error(err && err.stack ? err.stack : err);
      return json({ ok: false, error: "server error" }, 500);
    }
  },
};

async function route(request, url, env, who) {
  const seg = url.pathname.split("/").filter(Boolean).slice(1).map(decodeURIComponent);
  const m = request.method;
  if (m === "GET" && seg.length === 1 && seg[0] === "me") return json({ ok: true, email: who.email, via: who.via });
  if (m === "GET" && seg.length === 1 && seg[0] === "trips") return listTrips(env.DB);
  if (seg[0] === "trips" && seg[1]) {
    const trip = await env.DB.prepare(`SELECT * FROM trips WHERE slug = ?`).bind(seg[1]).first();
    if (!trip) return json({ ok: false, error: "trip not found" }, 404);
    if (m === "GET" && seg.length === 2) return fullTrip(env.DB, trip);
    if (m === "POST" && seg.length === 3 && seg[2] === "import") return importTrip(env.DB, trip, await readJson(request));
  }
  return json({ ok: false, error: "not found" }, 404);
}

async function readJson(request) {
  const text = await request.text();
  if (text.length > 2_000_000) throw new Error("body too large");
  return JSON.parse(text);
}

const parse = (s, fallback) => { try { return s ? JSON.parse(s) : fallback; } catch (e) { return fallback; } };

function tripOut(t) {
  return { slug: t.slug, name: t.name, start_date: t.start_date, end_date: t.end_date, subtitle: t.subtitle, stamp: t.stamp, year: t.year, budget_cols: parse(t.budget_cols, ["", ""]) };
}

async function listTrips(db) {
  const { results } = await db.prepare(`SELECT * FROM trips ORDER BY start_date DESC`).all();
  return json({ ok: true, trips: results.map(tripOut) });
}

async function fullTrip(db, trip) {
  const [days, stops, spots, expenses, prep] = await db.batch([
    db.prepare(`SELECT date, title FROM trip_days WHERE trip_id = ? ORDER BY date`).bind(trip.id),
    db.prepare(`SELECT id, date, sort, time, name, type, spot_id, stay_min, leave_time, note, next_min, next_mode, park, mapq FROM stops WHERE trip_id = ? ORDER BY date, sort`).bind(trip.id),
    db.prepare(`SELECT * FROM spots WHERE id IN (SELECT spot_id FROM stops WHERE trip_id = ? AND spot_id IS NOT NULL) ORDER BY sort, id`).bind(trip.id),
    db.prepare(`SELECT id, kind, name, amount, currency, text_a, text_b FROM expenses WHERE trip_id = ? ORDER BY kind, sort`).bind(trip.id),
    db.prepare(`SELECT id, kind, title, text, done FROM prep WHERE trip_id = ? ORDER BY sort`).bind(trip.id),
  ]);
  return json({
    ok: true,
    trip: tripOut(trip),
    days: days.results,
    stops: stops.results,
    spots: spots.results.map((s) => ({
      id: s.id, zh: s.zh, ja: s.ja, region: s.region, short: s.short, summary: s.summary, history: s.history, story: s.story,
      legend: !!s.legend, tips: parse(s.tips, []), buy: parse(s.buy, []), extra: parse(s.extra, null), fun: parse(s.fun, []), badges: parse(s.badges, []),
      mapq: s.mapq, lat: s.lat, lon: s.lon, wiki_zh: s.wiki_zh, wiki_ja: s.wiki_ja, source_url: s.source_url, verified: !!s.verified,
    })),
    expenses: expenses.results,
    prep: prep.results.map((p) => ({ ...p, done: !!p.done })),
  });
}

// ---- 匯入：把試算表的資料整批換進某一趟旅程 ----
// 收的格式跟舊的 Apps Script 回傳的一樣：{ rows, paid, budget, prep }，或外面再包一層 { ok, trip: {…} }。
const MODE = { 開車: "car", 步行: "walk", 搭船: "ship", 飛行: "plane", 大眾運輸: "transit" };
const TYPES = ["交通", "住宿", "餐廳", "景點", "購物", "體驗"];
const str = (v, max = 4000) => String(v == null ? "" : v).slice(0, max);
const hhmm = (v) => { const m = /^(\d{1,2})\s*[:：]\s*(\d{2})$/.exec(str(v).trim()); return m ? m[1].padStart(2, "0") + ":" + m[2] : ""; };
const posInt = (v) => { const n = parseInt(v, 10); return n > 0 ? n : null; };

function isoDate(trip, mmdd) {
  const m = /^(\d{1,2})\s*\/\s*(\d{1,2})$/.exec(str(mmdd).trim());
  if (!m) return "";
  const mo = +m[1], d = +m[2];
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return "";
  // 跨年的旅程：月份比出發月小就算隔年
  const y = mo < +trip.start_date.slice(5, 7) ? trip.year + 1 : trip.year;
  return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

async function importTrip(db, trip, body) {
  const t = body && body.trip && Array.isArray(body.trip.rows) ? body.trip : body;
  if (!t || !Array.isArray(t.rows)) return json({ ok: false, error: "bad format" }, 400);
  if (t.rows.length > 1000) return json({ ok: false, error: "too many rows" }, 400);
  const known = new Set((await db.prepare(`SELECT id FROM spots`).all()).results.map((r) => r.id));

  const st = [
    db.prepare(`DELETE FROM stops WHERE trip_id = ?`).bind(trip.id),
    db.prepare(`DELETE FROM trip_days WHERE trip_id = ?`).bind(trip.id),
    db.prepare(`DELETE FROM expenses WHERE trip_id = ?`).bind(trip.id),
    db.prepare(`DELETE FROM prep WHERE trip_id = ?`).bind(trip.id),
  ];
  const count = { stops: 0, days: 0, paid: 0, budget: 0, prep: 0, skipped: 0 };
  const titles = new Map(), order = new Map();
  for (const r of t.rows) {
    const date = isoDate(trip, r && r.date), name = str(r && r.name, 200).trim();
    if (!date || !name) { count.skipped++; continue; }
    if (!titles.has(date)) titles.set(date, "");
    if (!titles.get(date) && str(r.area).trim()) titles.set(date, str(r.area, 100).trim());
    const sort = (order.get(date) || 0) + 1; order.set(date, sort);
    const spot = str(r.spot, 60).trim();
    const park = r.park === "顯示" ? "show" : r.park === "不顯示" ? "hide" : "";
    const nextMin = posInt(r.nextM);
    st.push(db.prepare(
      `INSERT INTO stops (trip_id, date, sort, time, name, type, spot_id, stay_min, leave_time, note, next_min, next_mode, park, mapq) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    ).bind(trip.id, date, sort, hhmm(r.time), name, TYPES.includes(r.type) ? r.type : "景點", known.has(spot) ? spot : null,
      posInt(r.stay), hhmm(r.leave), str(r.note), nextMin, nextMin ? (MODE[str(r.nextK).trim()] || "car") : "", park, str(r.mapq, 200).trim()));
    count.stops++;
  }
  for (const [date, title] of titles) {
    st.push(db.prepare(`INSERT INTO trip_days (trip_id, date, title) VALUES (?,?,?)`).bind(trip.id, date, title));
    count.days++;
  }
  (Array.isArray(t.paid) ? t.paid : []).forEach((x, i) => {
    if (!x || !str(x.name).trim() || !(Number(x.amt) > 0)) return;
    st.push(db.prepare(`INSERT INTO expenses (trip_id, kind, name, amount, currency, sort) VALUES (?,?,?,?,?,?)`)
      .bind(trip.id, "paid", str(x.name, 300), Number(x.amt), str(x.cur).toUpperCase() === "JPY" ? "JPY" : "TWD", i));
    count.paid++;
  });
  (Array.isArray(t.budget) ? t.budget : []).forEach((x, i) => {
    if (!x || !str(x.name).trim()) return;
    st.push(db.prepare(`INSERT INTO expenses (trip_id, kind, name, text_a, text_b, sort) VALUES (?,?,?,?,?,?)`)
      .bind(trip.id, "budget", str(x.name, 300), str(x.a, 100), str(x.b, 100), i));
    count.budget++;
  });
  (Array.isArray(t.prep) ? t.prep : []).forEach((x, i) => {
    if (!x || !str(x.text).trim()) return;
    const kind = x.kind === "已訂" || x.kind === "期限" ? x.kind : "清單";
    st.push(db.prepare(`INSERT INTO prep (trip_id, kind, title, text, sort) VALUES (?,?,?,?,?)`).bind(trip.id, kind, str(x.title, 100), str(x.text), i));
    count.prep++;
  });
  if (!count.stops) return json({ ok: false, error: "no valid rows" }, 400);
  await db.batch(st); // 一筆交易：中途失敗的話舊資料原封不動
  return json({ ok: true, imported: count });
}
