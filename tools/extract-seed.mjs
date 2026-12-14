// 一次性工具：從舊版 index.html 和 Apps Script 指令碼取出資料。
// 用法：node tools/extract-seed.mjs <舊 index.html> <行程試算表指令碼.txt>
// 產出：src/seed-hokkaido.js（景點，可公開）、private/hokkaido-import.json（私人資料，不進版控）
import fs from "node:fs";
import vm from "node:vm";
const [htmlPath, scriptPath] = process.argv.slice(2);
const html = fs.readFileSync(htmlPath, "utf8");
const a = html.indexOf("const SPOTS=["), b = html.indexOf("// key = 日索引");
const ctx = {};
vm.runInNewContext(html.slice(a, b).replace(/^const /gm, "var "), ctx);
const { SPOTS, BUY, EXTRA, BADGE, FUN, MAPQ, GEO, WIKI } = ctx;
const spots = SPOTS.map((s, i) => ({
  id: s.id, zh: s.zh, ja: s.ja, region: s.pref, short: s.short,
  summary: s.summary, history: s.history, story: s.story, legend: s.legend ? 1 : 0,
  tips: s.tips || [], buy: BUY[s.id] || [], extra: EXTRA[s.id] || null, fun: FUN[s.id] || [], badges: BADGE[s.id] || [],
  mapq: MAPQ[s.id] || "", lat: GEO[s.id]?.[0] ?? null, lon: GEO[s.id]?.[1] ?? null,
  wiki_zh: WIKI[s.id]?.[0] || "", wiki_ja: WIKI[s.id]?.[1] || "", sort: i,
}));
fs.writeFileSync("src/seed-hokkaido.js",
  "// 北海道 16 個景點故事（由 tools/extract-seed.mjs 從舊版頁面產生，內容本來就是公開的）\nexport const HOKKAIDO_SPOTS = " + JSON.stringify(spots, null, 1) + ";\n");
const src = fs.readFileSync(scriptPath, "utf8");
const m = /const SEED = (\{.*\});\s*$/s.exec(src);
const SEED = JSON.parse(m[1]);
fs.mkdirSync("private", { recursive: true });
fs.writeFileSync("private/hokkaido-import.json", JSON.stringify({ rows: SEED.rows, paid: SEED.paid, budget: SEED.budget, prep: SEED.prep }, null, 1));
console.log("spots", spots.length, "rows", SEED.rows.length, "paid", SEED.paid.length, "budget", SEED.budget.length, "prep", SEED.prep.length);
