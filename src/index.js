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
      const res = await route(request, url, env, who);
      // 改資料的請求帶 ?full=旅遊書代號：順便回那本的最新內容，前端存完不用再抓一次
      const full = request.method !== "GET" && res.status === 200 ? url.searchParams.get("full") : "";
      return full ? withFull(env.DB, res, full) : res;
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
  if (m === "POST" && seg.length === 1 && seg[0] === "trips") return createTrip(env.DB, await readJson(request));
  if (m === "POST" && seg.length === 1 && seg[0] === "spots") return createSpot(env.DB, await readJson(request));
  if (m === "PATCH" && seg.length === 2 && seg[0] === "spots") return updateSpot(env.DB, seg[1], await readJson(request));
  if (m === "DELETE" && seg.length === 2 && seg[0] === "spots") return deleteSpot(env.DB, seg[1]);
  if (m === "POST" && seg.length === 2 && seg[0] === "trips" && seg[1] === "from-file") return createFromFile(env.DB, await readJson(request));
  if (seg[0] === "trips" && seg[1]) {
    const db = env.DB;
    const trip = await db.prepare(`SELECT * FROM trips WHERE slug = ?`).bind(seg[1]).first();
    if (!trip) return json({ ok: false, error: "trip not found" }, 404);
    if (m === "GET" && seg.length === 2) return fullTrip(db, trip);
    if (m === "DELETE" && seg.length === 2) return deleteTrip(db, trip);
    if (m === "PATCH" && seg.length === 2) return updateTrip(db, trip, await readJson(request));
    if (m === "POST" && seg.length === 3 && seg[2] === "import") return importTrip(db, trip, await readJson(request));
    if (m === "POST" && seg.length === 3 && seg[2] === "stops") return addStop(db, trip, await readJson(request));
    if (seg.length === 4 && seg[2] === "stops" && /^\d+$/.test(seg[3])) {
      if (m === "PATCH") return updateStop(db, trip, +seg[3], await readJson(request));
      if (m === "DELETE") return deleteStop(db, trip, +seg[3]);
    }
    if (m === "POST" && seg.length === 3 && seg[2] === "prep") return addPrep(db, trip, await readJson(request));
    if (seg.length === 4 && seg[2] === "prep" && /^\d+$/.test(seg[3])) {
      if (m === "PATCH") return updatePrep(db, trip, +seg[3], await readJson(request));
      if (m === "DELETE") return deletePrep(db, trip, +seg[3]);
    }
    if (m === "POST" && seg.length === 3 && seg[2] === "costs") return saveCost(db, trip, null, await readJson(request));
    if (seg.length === 4 && seg[2] === "costs" && /^\d+$/.test(seg[3])) {
      if (m === "PATCH") return saveCost(db, trip, +seg[3], await readJson(request));
      if (m === "DELETE") return deleteCost(db, trip, +seg[3]);
    }
    if (m === "PUT" && seg.length === 4 && seg[2] === "days" && ISO.test(seg[3])) return updateDay(db, trip, seg[3], await readJson(request));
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
  return { slug: t.slug, name: t.name, start_date: t.start_date, end_date: t.end_date, subtitle: t.subtitle, stamp: t.stamp, year: t.year, theme: t.theme || "journal", modes: parse(t.modes, []), budget_cols: parse(t.budget_cols, ["", ""]) };
}

async function listTrips(db) {
  const { results } = await db.prepare(`SELECT * FROM trips ORDER BY start_date DESC`).all();
  return json({ ok: true, trips: results.map(tripOut) });
}

// 存檔已經成功了，這裡讀不到就照原本的回，讓前端自己重抓
async function withFull(db, res, slug) {
  const body = await res.json();
  try {
    const trip = await db.prepare(`SELECT * FROM trips WHERE slug = ?`).bind(slug).first();
    if (trip) { const { ok, ...full } = await (await fullTrip(db, trip)).json(); body.full = full; }
  } catch (err) { console.error(err && err.stack ? err.stack : err); }
  return json(body);
}

async function fullTrip(db, trip) {
  const [days, stops, spots, expenses, prep, allSpots] = await db.batch([
    db.prepare(`SELECT date, title, note FROM trip_days WHERE trip_id = ? ORDER BY date`).bind(trip.id),
    db.prepare(`SELECT id, date, sort, time, name, type, spot_id, stay_min, leave_time, note, next_min, next_mode, park, mapq FROM stops WHERE trip_id = ? ORDER BY date, sort`).bind(trip.id),
    db.prepare(`SELECT * FROM spots WHERE id IN (SELECT spot_id FROM stops WHERE trip_id = ? AND spot_id IS NOT NULL) ORDER BY sort, id`).bind(trip.id),
    db.prepare(`SELECT id, kind, name, amount, currency, text_a, text_b FROM expenses WHERE trip_id = ? ORDER BY kind, sort`).bind(trip.id),
    db.prepare(`SELECT id, kind, title, text, done FROM prep WHERE trip_id = ? ORDER BY sort`).bind(trip.id),
    db.prepare(`SELECT id, zh, region FROM spots ORDER BY sort, id`), // 編輯站點時的景點選單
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
    all_spots: allSpots.results,
  });
}

// ---- 旅程 ----
const ISO = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
const bad = (msg) => json({ ok: false, error: msg }, 400);

const MODES = ["car", "walk", "bus", "coach", "train", "hsr", "transit", "ship", "plane"];
const THEMES = ["journal", "sakura", "sea", "maple", "snow", "lake", "hokkaido", "taiwan"];
function tripFields(b) {
  const name = str(b && b.name, 100).trim();
  const start = str(b && b.start_date, 10), end = str(b && b.end_date, 10);
  if (!name) return { error: "name required" };
  if (!ISO.test(start) || !ISO.test(end) || isNaN(Date.parse(start)) || isNaN(Date.parse(end))) return { error: "bad date" };
  if (end < start) return { error: "end before start" };
  if ((Date.parse(end) - Date.parse(start)) / 86400e3 > 366) return { error: "trip too long" };
  return { name, start, end, subtitle: str(b.subtitle, 200).trim(), stamp: str(b.stamp, 60).trim(), year: +start.slice(0, 4), theme: THEMES.includes(b.theme) ? b.theme : "journal",
    modes: JSON.stringify(Array.isArray(b.modes) ? MODES.filter((m) => b.modes.includes(m)) : []) };
}

async function createTrip(db, body) {
  const f = tripFields(body);
  if (f.error) return bad(f.error);
  return json({ ok: true, slug: await insertTrip(db, f) });
}
// 用行程檔建立整本：{ trip: {名稱、日期…}, spots, days, rows, prep, paid, budget }
async function createFromFile(db, body) {
  const f = tripFields(body && body.trip);
  if (f.error) return bad(f.error);
  const slug = await insertTrip(db, f);
  const trip = await db.prepare(`SELECT * FROM trips WHERE slug = ?`).bind(slug).first();
  let r;
  try { r = await importTrip(db, trip, body); } catch (e) { await db.prepare(`DELETE FROM trips WHERE id = ?`).bind(trip.id).run(); throw e; }
  // 內容讀不進去就不要留下一本空的
  if (r.status !== 200) { await db.prepare(`DELETE FROM trips WHERE id = ?`).bind(trip.id).run(); return r; }
  return json({ ok: true, slug, imported: (await r.json()).imported });
}
async function insertTrip(db, f) {
  const rand = [...crypto.getRandomValues(new Uint8Array(3))].map((x) => x.toString(16).padStart(2, "0")).join("");
  const slug = `t${f.start.replace(/-/g, "")}-${rand}`;
  await db.prepare(`INSERT INTO trips (slug, name, start_date, end_date, subtitle, stamp, year, theme, modes) VALUES (?,?,?,?,?,?,?,?,?)`)
    .bind(slug, f.name, f.start, f.end, f.subtitle, f.stamp, f.year, f.theme, f.modes).run();
  return slug;
}

// 整本刪掉：行程、花費、行前準備一起刪；景點故事是每本共用的，留著
async function deleteTrip(db, trip) {
  await db.batch([
    ...["stops", "trip_days", "expenses", "prep", "members"].map((t) => db.prepare(`DELETE FROM ${t} WHERE trip_id = ?`).bind(trip.id)),
    db.prepare(`DELETE FROM trips WHERE id = ?`).bind(trip.id),
  ]);
  return json({ ok: true });
}
async function updateTrip(db, trip, body) {
  const f = tripFields(body);
  if (f.error) return bad(f.error);
  await db.prepare(`UPDATE trips SET name = ?, start_date = ?, end_date = ?, subtitle = ?, stamp = ?, year = ?, theme = ?, modes = ? WHERE id = ?`)
    .bind(f.name, f.start, f.end, f.subtitle, f.stamp, f.year, f.theme, f.modes, trip.id).run();
  return json({ ok: true });
}

// ---- 站點 ----
async function stopFields(db, b) {
  const date = str(b && b.date, 10), name = str(b && b.name, 200).trim();
  if (!ISO.test(date) || isNaN(Date.parse(date))) return { error: "bad date" };
  if (!name) return { error: "name required" };
  const spot = str(b.spot_id, 60).trim();
  if (spot && !(await db.prepare(`SELECT id FROM spots WHERE id = ?`).bind(spot).first())) return { error: "unknown spot" };
  const nextMin = posInt(b.next_min);
  return {
    date, name, time: hhmm(b.time), type: TYPES.includes(b.type) ? b.type : "景點", spot_id: spot || null,
    stay_min: posInt(b.stay_min), leave_time: hhmm(b.leave_time), note: str(b.note),
    // 交通方式可以先選、時間之後再填
    next_min: nextMin, next_mode: MODES.includes(b.next_mode) ? b.next_mode : nextMin ? "car" : "",
    park: b.park === "show" || b.park === "hide" ? b.park : "", mapq: str(b.mapq, 200).trim(),
  };
}
const nextSort = (db, trip, date) =>
  db.prepare(`SELECT COALESCE(MAX(sort), 0) + 1 AS n FROM stops WHERE trip_id = ? AND date = ?`).bind(trip.id, date).first("n");

// 排順序用的時間：抵達時間，沒填就看離開時間；都沒填是空字串
const clock = (s) => s.time || s.leave_time || "";
// 有填時間的站，插在「第一個比它晚的站」前面；沒填時間、或沒有更晚的站就排最後。
// 其他站的相對順序不變（沒填時間的、手動拖過的都一樣）。rows 要照目前順序排好
async function placeStop(db, trip, f, rows) {
  const at = clock(f), later = at && rows.find((r) => clock(r) > at);
  if (!later) return { sort: await nextSort(db, trip, f.date), shift: [] };
  return { sort: later.sort, shift: [db.prepare(`UPDATE stops SET sort = sort + 1 WHERE trip_id = ? AND date = ? AND sort >= ?`).bind(trip.id, f.date, later.sort)] };
}
const dayRows = async (db, trip, date) =>
  (await db.prepare(`SELECT id, sort, time, leave_time FROM stops WHERE trip_id = ? AND date = ? ORDER BY sort, id`).bind(trip.id, date).all()).results;
// 放在第 i 個位置，和前後最近、有填時間的站比，時間順不順
function fits(rows, i, at) {
  const prev = rows.slice(0, i).reverse().find(clock), next = rows.slice(i + 1).find(clock);
  return !at || ((!prev || clock(prev) <= at) && (!next || clock(next) >= at));
}

// 一次改同一天好幾站的時間：times: [{ id, time, leave_time }]。內容不對回傳 null
function timeUpdates(db, trip, have, times) {
  const st = [];
  for (const t of Array.isArray(times) ? times : []) {
    const id = Number(t && t.id), time = hhmm(t && t.time), leave = hhmm(t && t.leave_time);
    if (!have.includes(id) || (!time && !leave) || (t.time && !time) || (t.leave_time && !leave)) return null;
    st.push(db.prepare(`UPDATE stops SET time = ?, leave_time = ? WHERE id = ? AND trip_id = ?`).bind(time, leave, id, trip.id));
  }
  return st;
}

// body.after：加在哪一站後面；body.shift：後面一起順延的站，和新增在同一筆交易裡
async function addStop(db, trip, body) {
  const f = await stopFields(db, body);
  if (f.error) return bad(f.error);
  const rows = await dayRows(db, trip, f.date), times = timeUpdates(db, trip, rows.map((r) => r.id), body.shift);
  if (!times) return bad("bad times");
  const i = body.after ? rows.findIndex((r) => r.id === Number(body.after)) : -1;
  let { sort, shift } = i < 0 ? await placeStop(db, trip, f, rows) : { sort: i + 2, shift: [] };
  // 指定位置：整天重新編號，空出那一格
  if (i >= 0) rows.forEach((r, k) => shift.push(db.prepare(`UPDATE stops SET sort = ? WHERE id = ? AND trip_id = ?`).bind(k <= i ? k + 1 : k + 2, r.id, trip.id)));
  shift = [...shift, ...times];
  const res = await db.batch([
    ...shift,
    db.prepare(`INSERT INTO stops (trip_id, date, sort, time, name, type, spot_id, stay_min, leave_time, note, next_min, next_mode, park, mapq) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(trip.id, f.date, sort, f.time, f.name, f.type, f.spot_id, f.stay_min, f.leave_time, f.note, f.next_min, f.next_mode, f.park, f.mapq),
    db.prepare(`INSERT OR IGNORE INTO trip_days (trip_id, date, title) VALUES (?,?,'')`).bind(trip.id, f.date),
  ]);
  return json({ ok: true, id: res[shift.length].meta.last_row_id });
}

async function updateStop(db, trip, id, body) {
  const old = await db.prepare(`SELECT date, sort, time, leave_time FROM stops WHERE id = ? AND trip_id = ?`).bind(id, trip.id).first();
  if (!old) return json({ ok: false, error: "stop not found" }, 404);
  const f = await stopFields(db, body);
  if (f.error) return bad(f.error);
  // 換了日期：照時間插進新的那一天。同一天只改時間：原本順、改完不順了才移動這一站；
  // 原本就不照時間排的（例如拖到最後的半夜行程）是她自己排的，不動
  const rows = await dayRows(db, trip, f.date), i = rows.findIndex((r) => r.id === id);
  const times = timeUpdates(db, trip, rows.filter((r) => r.id !== id).map((r) => r.id), body.shift);
  if (!times) return bad("bad times");
  // 後面的站一起順延的話，用順延後的時間判斷順不順
  const moved = new Map((Array.isArray(body.shift) ? body.shift : []).map((t) => [Number(t.id), t]));
  const then = rows.map((r) => (moved.has(r.id) ? { ...r, time: hhmm(moved.get(r.id).time), leave_time: hhmm(moved.get(r.id).leave_time) } : r));
  const stay = f.date === old.date && (clock(f) === clock(old) || fits(then, i, clock(f)) || !fits(rows, i, clock(old)));
  const { sort, shift } = stay ? { sort: old.sort, shift: [] } : await placeStop(db, trip, f, then.filter((r) => r.id !== id));
  await db.batch([
    ...shift, ...times,
    db.prepare(`UPDATE stops SET date = ?, sort = ?, time = ?, name = ?, type = ?, spot_id = ?, stay_min = ?, leave_time = ?, note = ?, next_min = ?, next_mode = ?, park = ?, mapq = ? WHERE id = ? AND trip_id = ?`)
      .bind(f.date, sort, f.time, f.name, f.type, f.spot_id, f.stay_min, f.leave_time, f.note, f.next_min, f.next_mode, f.park, f.mapq, id, trip.id),
    db.prepare(`INSERT OR IGNORE INTO trip_days (trip_id, date, title) VALUES (?,?,'')`).bind(trip.id, f.date),
  ]);
  return json({ ok: true });
}

async function deleteStop(db, trip, id) {
  const r = await db.prepare(`DELETE FROM stops WHERE id = ? AND trip_id = ?`).bind(id, trip.id).run();
  if (!r.meta.changes) return json({ ok: false, error: "stop not found" }, 404);
  return json({ ok: true });
}

// 當天的標題、站點順序、時間（order 是這一天全部站點的 id，照新的順序排）
async function updateDay(db, trip, date, body) {
  const st = [];
  if (body && typeof body.title === "string") {
    st.push(db.prepare(`INSERT INTO trip_days (trip_id, date, title) VALUES (?,?,?) ON CONFLICT (trip_id, date) DO UPDATE SET title = excluded.title`)
      .bind(trip.id, date, str(body.title, 100).trim()));
  }
  if (body && Array.isArray(body.order)) {
    const have = (await db.prepare(`SELECT id FROM stops WHERE trip_id = ? AND date = ?`).bind(trip.id, date).all()).results.map((r) => r.id);
    const want = body.order.map(Number);
    if (want.length !== have.length || new Set(want).size !== want.length || !want.every((id) => have.includes(id))) return bad("order mismatch");
    want.forEach((id, i) => st.push(db.prepare(`UPDATE stops SET sort = ? WHERE id = ? AND trip_id = ?`).bind(i + 1, id, trip.id)));
  }
  // 順延：一次改好幾站的時間，要嘛全部成功，要嘛都不動
  if (body && Array.isArray(body.times)) {
    const have = (await db.prepare(`SELECT id FROM stops WHERE trip_id = ? AND date = ?`).bind(trip.id, date).all()).results.map((r) => r.id);
    const times = timeUpdates(db, trip, have, body.times);
    if (!times) return bad("bad times");
    st.push(...times);
  }
  if (!st.length) return bad("nothing to update");
  await db.batch(st);
  return json({ ok: true });
}

// ---- 景點故事：不綁旅程，每本旅遊書共用 ----
const arr = (v, n, max) => (Array.isArray(v) ? v.slice(0, n).map((x) => str(x, max).trim()).filter(Boolean) : []);
const numIn = (v, lo, hi) => { if (v === "" || v == null) return null; const n = Number(v); return Number.isFinite(n) && n >= lo && n <= hi ? n : null; };
const SPOT_SET = ["zh", "ja", "region", "short", "summary", "history", "story", "legend", "tips", "buy", "fun", "badges", "mapq", "lat", "lon", "wiki_zh", "wiki_ja", "source_url", "verified"];

function spotFields(b) {
  const zh = str(b && b.zh, 60).trim();
  if (!zh) return { error: "name required" };
  const url = str(b.source_url, 500).trim();
  if (url && !/^https?:\/\//i.test(url)) return { error: "bad url" };
  const buy = Array.isArray(b.buy)
    ? b.buy.slice(0, 20).map((x) => (Array.isArray(x) ? [str(x[0], 100).trim(), str(x[1], 300).trim()] : [str(x, 100).trim(), ""])).filter((x) => x[0])
    : [];
  return {
    zh, ja: str(b.ja, 100).trim(), region: str(b.region, 30).trim(), short: str(b.short, 60).trim(),
    summary: str(b.summary, 4000).trim(), history: str(b.history, 4000).trim(), story: str(b.story, 8000).trim(), legend: b.legend ? 1 : 0,
    tips: JSON.stringify(arr(b.tips, 30, 300)), buy: JSON.stringify(buy), fun: JSON.stringify(arr(b.fun, 20, 300)), badges: JSON.stringify(arr(b.badges, 8, 40)),
    mapq: str(b.mapq, 300).trim(), lat: numIn(b.lat, -90, 90), lon: numIn(b.lon, -180, 180),
    wiki_zh: str(b.wiki_zh, 200).trim(), wiki_ja: str(b.wiki_ja, 200).trim(), source_url: url, verified: b.verified ? 1 : 0,
  };
}

async function createSpot(db, body) {
  const f = spotFields(body);
  if (f.error) return bad(f.error);
  const id = "s" + [...crypto.getRandomValues(new Uint8Array(4))].map((x) => x.toString(16).padStart(2, "0")).join("");
  const sort = await db.prepare(`SELECT COALESCE(MAX(sort), 0) + 1 AS n FROM spots`).first("n");
  await db.prepare(`INSERT INTO spots (id, ${SPOT_SET.join(", ")}, sort) VALUES (?, ${SPOT_SET.map(() => "?").join(", ")}, ?)`)
    .bind(id, ...SPOT_SET.map((k) => f[k]), sort).run();
  return json({ ok: true, id });
}

async function updateSpot(db, id, body) {
  const f = spotFields(body);
  if (f.error) return bad(f.error);
  const r = await db.prepare(`UPDATE spots SET ${SPOT_SET.map((k) => k + " = ?").join(", ")}, updated_at = datetime('now') WHERE id = ?`)
    .bind(...SPOT_SET.map((k) => f[k]), id).run();
  if (!r.meta.changes) return json({ ok: false, error: "spot not found" }, 404);
  return json({ ok: true });
}

// 刪掉景點故事：用到它的站還在，只是不再連到故事
async function deleteSpot(db, id) {
  const [, r] = await db.batch([
    db.prepare(`UPDATE stops SET spot_id = NULL WHERE spot_id = ?`).bind(id),
    db.prepare(`DELETE FROM spots WHERE id = ?`).bind(id),
  ]);
  if (!r.meta.changes) return json({ ok: false, error: "spot not found" }, 404);
  return json({ ok: true });
}

// ---- 行前準備 ----
const PREP_KINDS = ["已訂", "期限", "清單"];
async function addPrep(db, trip, b) {
  const text = str(b && b.text, 2000).trim();
  if (!text) return bad("text required");
  const sort = await db.prepare(`SELECT COALESCE(MAX(sort), 0) + 1 AS n FROM prep WHERE trip_id = ?`).bind(trip.id).first("n");
  const r = await db.prepare(`INSERT INTO prep (trip_id, kind, title, text, sort) VALUES (?,?,?,?,?)`)
    .bind(trip.id, PREP_KINDS.includes(b.kind) ? b.kind : "清單", str(b.title, 100).trim(), text, sort).run();
  return json({ ok: true, id: r.meta.last_row_id });
}
// 只送 done 是打勾；送 text 是改內容
async function updatePrep(db, trip, id, b) {
  const old = await db.prepare(`SELECT kind, title, text, done FROM prep WHERE id = ? AND trip_id = ?`).bind(id, trip.id).first();
  if (!old) return json({ ok: false, error: "prep not found" }, 404);
  const text = b && typeof b.text === "string" ? str(b.text, 2000).trim() : old.text;
  if (!text) return bad("text required");
  await db.prepare(`UPDATE prep SET kind = ?, title = ?, text = ?, done = ? WHERE id = ? AND trip_id = ?`).bind(
    b && PREP_KINDS.includes(b.kind) ? b.kind : old.kind, b && typeof b.title === "string" ? str(b.title, 100).trim() : old.title,
    text, b && typeof b.done === "boolean" ? (b.done ? 1 : 0) : old.done, id, trip.id).run();
  return json({ ok: true });
}
async function deletePrep(db, trip, id) {
  const r = await db.prepare(`DELETE FROM prep WHERE id = ? AND trip_id = ?`).bind(id, trip.id).run();
  if (!r.meta.changes) return json({ ok: false, error: "prep not found" }, 404);
  return json({ ok: true });
}

// ---- 花費：已付（paid）或預算（budget），新增和修改共用 ----
async function saveCost(db, trip, id, b) {
  const name = str(b && b.name, 300).trim();
  if (!name) return bad("name required");
  if (b.kind !== "paid" && b.kind !== "budget") return bad("bad kind");
  const paid = b.kind === "paid", amount = paid ? numIn(b.amount, 0.01, 1e9) : null;
  if (paid && amount == null) return bad("amount required");
  const cur = paid && b.currency === "JPY" ? "JPY" : "TWD";
  const a = paid ? "" : str(b.text_a, 100).trim(), z = paid ? "" : str(b.text_b, 100).trim();
  if (!paid && !a && !z) return bad("amount required");
  const next = () => db.prepare(`SELECT COALESCE(MAX(sort), 0) + 1 AS n FROM expenses WHERE trip_id = ? AND kind = ?`).bind(trip.id, b.kind).first("n");
  if (id == null) {
    const r = await db.prepare(`INSERT INTO expenses (trip_id, kind, name, amount, currency, text_a, text_b, sort) VALUES (?,?,?,?,?,?,?,?)`)
      .bind(trip.id, b.kind, name, amount, cur, a, z, await next()).run();
    return json({ ok: true, id: r.meta.last_row_id });
  }
  const old = await db.prepare(`SELECT kind, sort FROM expenses WHERE id = ? AND trip_id = ?`).bind(id, trip.id).first();
  if (!old) return json({ ok: false, error: "cost not found" }, 404);
  await db.prepare(`UPDATE expenses SET kind = ?, name = ?, amount = ?, currency = ?, text_a = ?, text_b = ?, sort = ? WHERE id = ? AND trip_id = ?`)
    .bind(b.kind, name, amount, cur, a, z, old.kind === b.kind ? old.sort : await next(), id, trip.id).run();
  return json({ ok: true });
}
async function deleteCost(db, trip, id) {
  const r = await db.prepare(`DELETE FROM expenses WHERE id = ? AND trip_id = ?`).bind(id, trip.id).run();
  if (!r.meta.changes) return json({ ok: false, error: "cost not found" }, 404);
  return json({ ok: true });
}

// ---- 匯入：把試算表的資料整批換進某一趟旅程 ----
// 收的格式跟舊的 Apps Script 回傳的一樣：{ rows, paid, budget, prep }，或外面再包一層 { ok, trip: {…} }。
const MODE = { 開車: "car", 步行: "walk", 搭船: "ship", 飛行: "plane", 大眾運輸: "transit" };
const TYPES = ["交通", "機場", "住宿", "餐廳", "景點", "購物", "體驗"];
const str = (v, max = 4000) => String(v == null ? "" : v).slice(0, max);
const hhmm = (v) => { const m = /^(\d{1,2})\s*[:：]\s*(\d{2})$/.exec(str(v).trim()); return m ? m[1].padStart(2, "0") + ":" + m[2] : ""; };
const posInt = (v) => { const n = parseInt(v, 10); return n > 0 ? n : null; };

function isoDate(trip, mmdd) {
  if (ISO.test(str(mmdd).trim())) return str(mmdd).trim();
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

  // 行程一定整批換掉；花費、行前準備只有檔案裡有才換，沒有就保留原本的
  const hasCost = Array.isArray(t.paid) || Array.isArray(t.budget), hasPrep = Array.isArray(t.prep);
  const st = [
    db.prepare(`DELETE FROM stops WHERE trip_id = ?`).bind(trip.id),
    db.prepare(`DELETE FROM trip_days WHERE trip_id = ?`).bind(trip.id),
  ];
  if (hasCost) st.push(db.prepare(`DELETE FROM expenses WHERE trip_id = ?`).bind(trip.id));
  if (hasPrep) st.push(db.prepare(`DELETE FROM prep WHERE trip_id = ?`).bind(trip.id));
  const dayInfo = new Map();
  for (const x of Array.isArray(t.days) ? t.days : []) {
    const date = isoDate(trip, x && x.date);
    if (date) dayInfo.set(date, { title: str(x.title, 100).trim(), note: str(x.note, 4000).trim() });
  }
  const count = { spots: 0, stops: 0, days: 0, paid: 0, budget: 0, prep: 0, skipped: 0, keptCost: !hasCost, keptPrep: !hasPrep };
  // 檔案附的景點故事：只新增沒有的，已經有的（可能改過）不動
  for (const x of (Array.isArray(t.spots) ? t.spots : []).slice(0, 200)) {
    const id = str(x && x.id, 60).trim(), sf = spotFields(x);
    if (!/^[a-z0-9-]+$/i.test(id) || sf.error || known.has(id)) continue;
    st.push(db.prepare(`INSERT INTO spots (id, ${SPOT_SET.join(", ")}, sort) VALUES (?, ${SPOT_SET.map(() => "?").join(", ")}, (SELECT COALESCE(MAX(sort), 0) + 1 FROM spots))`)
      .bind(id, ...SPOT_SET.map((k) => sf[k])));
    known.add(id); count.spots++;
  }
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
    const info = dayInfo.get(date) || {};
    st.push(db.prepare(`INSERT INTO trip_days (trip_id, date, title, note) VALUES (?,?,?,?)`).bind(trip.id, date, info.title || title, info.note || ""));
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
