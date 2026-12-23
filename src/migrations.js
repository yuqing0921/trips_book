// 資料表結構。Worker 啟動後第一次收到 API 請求時會自動套用還沒跑過的版本，
// 所以不需要在 Cloudflare 後台或指令列手動建表。
// 新增欄位或資料表時：在陣列最後加一個新版本，不要改已經上線的舊版本。
import { HOKKAIDO_SPOTS } from "./seed-hokkaido.js";
import { AKITA_TRIP, AKITA_SPOTS, AKITA_DAYS, AKITA_STOPS, AKITA_PREP, AKITA_FIXES } from "./seed-akita.js";

const SCHEMA_1 = [
  // 旅程：一列是一趟旅行
  `CREATE TABLE trips (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    start_date TEXT NOT NULL,           -- YYYY-MM-DD
    end_date TEXT NOT NULL,
    subtitle TEXT NOT NULL DEFAULT '',  -- 封面副標
    stamp TEXT NOT NULL DEFAULT '',     -- 印章文字，換行用 \\n
    year INTEGER NOT NULL,
    budget_cols TEXT NOT NULL DEFAULT '["",""]', -- 預算表兩欄的標題（JSON）
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  // 每日標題：跟著旅程存，每天一個
  `CREATE TABLE trip_days (
    trip_id INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
    date TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    PRIMARY KEY (trip_id, date)
  )`,
  // 景點：不綁旅程，下一趟可以沿用
  `CREATE TABLE spots (
    id TEXT PRIMARY KEY,                -- 代號，例如 mashuko
    zh TEXT NOT NULL,
    ja TEXT NOT NULL DEFAULT '',
    region TEXT NOT NULL DEFAULT '',
    short TEXT NOT NULL DEFAULT '',     -- 一句話
    summary TEXT NOT NULL DEFAULT '',   -- 簡介
    history TEXT NOT NULL DEFAULT '',
    story TEXT NOT NULL DEFAULT '',     -- 小故事
    legend INTEGER NOT NULL DEFAULT 0,  -- 標題要不要寫「傳說」
    tips TEXT NOT NULL DEFAULT '[]',    -- 現場可以看（JSON 陣列）
    buy TEXT NOT NULL DEFAULT '[]',     -- 必買（JSON：[[品名, 說明], …]）
    extra TEXT,                         -- 加碼段落（JSON：{t, p[]}）
    fun TEXT NOT NULL DEFAULT '[]',     -- 小知識
    badges TEXT NOT NULL DEFAULT '[]',
    mapq TEXT NOT NULL DEFAULT '',      -- 地圖關鍵字
    lat REAL, lon REAL,
    wiki_zh TEXT NOT NULL DEFAULT '',
    wiki_ja TEXT NOT NULL DEFAULT '',
    source_url TEXT NOT NULL DEFAULT '',
    verified INTEGER NOT NULL DEFAULT 0, -- 內容是否已確認
    sort INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL DEFAULT (datetime('now'))
  )`,
  // 站點：行程裡的一站
  `CREATE TABLE stops (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    trip_id INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
    date TEXT NOT NULL,
    sort INTEGER NOT NULL,              -- 同一天裡的順序，拖曳時只改這個
    time TEXT NOT NULL DEFAULT '',      -- HH:MM
    name TEXT NOT NULL,
    type TEXT NOT NULL DEFAULT '景點',   -- 交通、住宿、餐廳、景點、購物、體驗
    spot_id TEXT REFERENCES spots(id) ON DELETE SET NULL,
    stay_min INTEGER,
    leave_time TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    next_min INTEGER,                   -- 到下一站分鐘
    next_mode TEXT NOT NULL DEFAULT '', -- car、walk、ship、plane、transit
    park TEXT NOT NULL DEFAULT '',      -- show、hide，空白是照預設
    mapq TEXT NOT NULL DEFAULT ''
  )`,
  `CREATE INDEX stops_by_trip ON stops (trip_id, date, sort)`,
  // 花費：已付（paid）或預算（budget）
  `CREATE TABLE expenses (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    trip_id INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
    kind TEXT NOT NULL,                 -- paid、budget
    name TEXT NOT NULL,
    amount REAL,                        -- 已付金額
    currency TEXT NOT NULL DEFAULT 'TWD',
    text_a TEXT NOT NULL DEFAULT '',    -- 預算表第一欄
    text_b TEXT NOT NULL DEFAULT '',    -- 預算表第二欄
    sort INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX expenses_by_trip ON expenses (trip_id, kind, sort)`,
  // 行前準備
  `CREATE TABLE prep (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    trip_id INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
    kind TEXT NOT NULL DEFAULT '清單',   -- 已訂、期限、清單
    title TEXT NOT NULL DEFAULT '',
    text TEXT NOT NULL,
    done INTEGER NOT NULL DEFAULT 0,
    sort INTEGER NOT NULL DEFAULT 0
  )`,
  `CREATE INDEX prep_by_trip ON prep (trip_id, sort)`,
  // 成員：誰能進哪一趟（第三段才會開始用來擋權限）
  `CREATE TABLE members (
    trip_id INTEGER NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
    email TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'viewer', -- editor、viewer
    PRIMARY KEY (trip_id, email)
  )`,
];

const SPOT_COLS = ["id", "zh", "ja", "region", "short", "summary", "history", "story", "legend", "tips", "buy", "extra", "fun", "badges", "mapq", "lat", "lon", "wiki_zh", "wiki_ja", "verified", "sort"];

function seedHokkaido(db) {
  const out = [
    db.prepare(
      `INSERT INTO trips (slug, name, start_date, end_date, subtitle, stamp, year, budget_cols) VALUES (?,?,?,?,?,?,?,?)`
    ).bind("hokkaido-2027", "2027 雪北海道", "2027-03-06", "2027-03-15", "03/06 – 03/15 · 道東 TOMAMU 札幌 小樽", "HOKKAIDO\n2027.03", 2027, JSON.stringify(["其他 5 人", "單人房（Luke）"])),
  ];
  const sql = `INSERT INTO spots (${SPOT_COLS.join(",")}) VALUES (${SPOT_COLS.map(() => "?").join(",")})`;
  for (const s of HOKKAIDO_SPOTS) {
    out.push(db.prepare(sql).bind(
      s.id, s.zh, s.ja, s.region, s.short, s.summary, s.history, s.story, s.legend,
      JSON.stringify(s.tips), JSON.stringify(s.buy), s.extra ? JSON.stringify(s.extra) : null, JSON.stringify(s.fun), JSON.stringify(s.badges),
      typeof s.mapq === "string" ? s.mapq : JSON.stringify(s.mapq), s.lat, s.lon, s.wiki_zh, s.wiki_ja, 1, s.sort
    ));
  }
  return out;
}

// 只新增，不碰既有的旅程和景點
function seedAkita(db) {
  const t = AKITA_TRIP, T = `(SELECT id FROM trips WHERE slug = '${t.slug}')`;
  const cols = ["id", "zh", "ja", "region", "short", "summary", "history", "story", "legend", "tips", "buy", "fun", "badges", "mapq", "lat", "lon", "wiki_zh", "wiki_ja", "source_url", "verified", "sort"];
  const json = new Set(["tips", "buy", "fun", "badges"]);
  const out = [db.prepare(`INSERT INTO trips (slug, name, start_date, end_date, subtitle, stamp, year, theme, modes) VALUES (?,?,?,?,?,?,?,?,?)`)
    .bind(t.slug, t.name, t.start, t.end, t.subtitle, t.stamp, t.year, t.theme, JSON.stringify(t.modes))];
  for (const s of AKITA_SPOTS) out.push(db.prepare(`INSERT OR IGNORE INTO spots (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`)
    .bind(...cols.map((k) => k === "verified" ? 1 : json.has(k) ? JSON.stringify(s[k]) : s[k])));
  for (const d of AKITA_DAYS) out.push(db.prepare(`INSERT INTO trip_days (trip_id, date, title, note) VALUES (${T},?,?,?)`).bind(d.date, d.title, d.note));
  AKITA_STOPS.forEach(([date, time, name, type, spot, stay, note, mapq], i) => out.push(
    db.prepare(`INSERT INTO stops (trip_id, date, sort, time, name, type, spot_id, stay_min, note, mapq) VALUES (${T},?,?,?,?,?,?,?,?,?)`).bind(date, i + 1, time, name, type, spot, stay, note, mapq)));
  AKITA_PREP.forEach(([kind, title, text], i) => out.push(db.prepare(`INSERT INTO prep (trip_id, kind, title, text, sort) VALUES (${T},?,?,?,?)`).bind(kind, title, text, i + 1)));
  return out;
}

// 依 2/4 出發那團的正式頁面校正；內容已經被改過的就不動
function fixAkita(db) {
  const T = `(SELECT id FROM trips WHERE slug = '${AKITA_TRIP.slug}')`;
  return AKITA_FIXES.map(([table, col, was, now]) => {
    const own = table === "spots" ? "" : ` AND trip_id = ${T}`;
    return db.prepare(`UPDATE ${table} SET ${col} = ? WHERE ${col} = ?${own}`).bind(now, was);
  });
}

const MIGRATIONS = [
  { id: 1, run: (db) => SCHEMA_1.map((q) => db.prepare(q)) },
  { id: 2, run: seedHokkaido },
  // 內部設定（例如登入 cookie 的簽章密鑰）
  { id: 3, run: (db) => [db.prepare(`CREATE TABLE _config (key TEXT PRIMARY KEY, value TEXT NOT NULL)`)] },
  // 每本旅遊書的主題：journal（手帳）、snow（雪夜）
  { id: 4, run: (db) => [db.prepare(`ALTER TABLE trips ADD COLUMN theme TEXT NOT NULL DEFAULT 'journal'`)] },
  // 每一天的注意事項（建議出發時間、穿著、備案）
  { id: 5, run: (db) => [db.prepare(`ALTER TABLE trip_days ADD COLUMN note TEXT NOT NULL DEFAULT ''`)] },
  // 這本旅遊書會用到的交通方式（JSON 陣列，例如 ["car","walk"]）
  { id: 6, run: (db) => [db.prepare(`ALTER TABLE trips ADD COLUMN modes TEXT NOT NULL DEFAULT '[]'`)] },
  // 秋田四日團
  { id: 7, run: seedAkita },
  { id: 8, run: fixAkita },
];

let ready = null; // 每個執行環境只檢查一次

export function ensureSchema(db) {
  if (!ready) ready = migrate(db).catch((e) => { ready = null; throw e; });
  return ready;
}

async function migrate(db) {
  await db.prepare(`CREATE TABLE IF NOT EXISTS _migrations (id INTEGER PRIMARY KEY, applied_at TEXT NOT NULL DEFAULT (datetime('now')))`).run();
  const done = new Set((await db.prepare(`SELECT id FROM _migrations`).all()).results.map((r) => r.id));
  for (const m of MIGRATIONS) {
    if (done.has(m.id)) continue;
    // batch 是一筆交易：這個版本的所有語句要嘛全成功，要嘛全不算
    await db.batch([...m.run(db), db.prepare(`INSERT INTO _migrations (id) VALUES (?)`).bind(m.id)]);
  }
}
