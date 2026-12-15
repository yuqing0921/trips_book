// 一次性工具：把「旅友」匯出的行程資料轉成旅遊手帳的匯入檔。
// 用法：node tools/convert-tabitomo.mjs <旅友資料.json> <舊的匯入檔.json> <輸出.json>
// 只轉行程（每一天的標題、注意事項和每一站）；花費和行前準備不在檔案裡，匯入時會保留原本的。
// 舊匯入檔裡寫著「已訂」「訂單」的筆記，會接在新版對應那一站的筆記後面，免得訂房資料不見。
import fs from "node:fs";
const [src, oldPath, out] = process.argv.slice(2);
const T = JSON.parse(fs.readFileSync(src, "utf8"));
const OLD = oldPath && fs.existsSync(oldPath) ? JSON.parse(fs.readFileSync(oldPath, "utf8")).rows || [] : [];

const who = Object.fromEntries(T.members.map((m) => [m.id, m.displayName]));
const mmdd = (iso) => iso.slice(5, 7) + "/" + iso.slice(8, 10);
const yen = (n) => "¥" + Number(n).toLocaleString("en-US");
const TYPE = { flight: "交通", car: "交通", sight: "景點", activity: "體驗", meal: "餐廳", stay: "住宿", free: "體驗" };
const MODE = { drive: "開車", walk: "步行", shuttle: "大眾運輸", transit: "大眾運輸", flight: "飛行" };
// 旅友的站對到手帳裡已經寫好故事的景點
const SPOT = {
  "d1-dinner": "obihiro", "d2-crane": "tancho", "d2-iceland": "akanko", "d2-kotan": "ainukotan",
  "d3-mashu": "mashuko", "d3-iozan": "iozan", "d3-sunayu": "sunayu", "d3-tenmichi": "tennimichi", "d3-oshinkoshin": "oshinkoshin",
  "d4-lantoko": "ryuhyo", "d4-aurora": "aurora", "d5-prison": "prison", "d5-aurora2": "aurora",
  "d5-icevillage": "tomamu", "d8-gondola": "tomamu", "d9-dinner": "susukino", "d10-nijo": "nijo",
};
const stays = Object.fromEntries(T.stays.map((s) => [s.id, s]));
const MEAL = { dinner: "晚餐", breakfast: "早餐", lateSnack: "宵夜" };

function legText(l) {
  if (!l) return "";
  const head = [MODE[l.mode] || "", l.minutes ? l.minutes + " 分鐘" : "", l.km ? l.km + " 公里" : "", l.tollYen ? "過路費 " + yen(l.tollYen) : ""].filter(Boolean).join("・");
  const rest = (l.restStops || []).map((r) => r.name + (r.minutesFromStart ? `（出發後約 ${r.minutesFromStart} 分）` : "")).join("、");
  return [head && l.note ? head + "。" + l.note : head || l.note || "", rest ? "休息站：" + rest : "", l.risk ? "注意：" + l.risk : ""].filter(Boolean).join("\n");
}
function parkText(p) {
  if (!p || p.status === "none" || p.status === "unknown") return "";
  return "停車：" + [p.where, p.fee, p.walkMin ? `走 ${p.walkMin} 分` : "", p.note].filter(Boolean).join("・");
}
function stayText(s) {
  if (!s) return "";
  const meals = (s.meals || []).map((m) => `${MEAL[m.kind] || m.kind} ${m.from}${m.until ? "–" + m.until : ""}${m.note ? "（" + m.note + "）" : ""}`).join("、");
  const p = s.parking || {};
  return [
    `入住 ${s.checkinFrom || ""}${s.checkinUntil ? "–" + s.checkinUntil : ""}・退房 ${s.checkout || ""}・${s.nights} 晚`,
    meals ? "供餐：" + meals : "",
    s.address ? "地址：" + s.address : "", s.phone ? "電話：" + s.phone : "",
    [p.feeText, p.whereText, p.limitsText].some(Boolean) ? "停車：" + [p.feeText, p.whereText, p.limitsText].filter(Boolean).join("・") : "",
    (s.nearby || []).length ? "附近：" + s.nearby.map((n) => `${n.name}（${n.walkMin ? "走 " + n.walkMin + " 分" : "開車 " + n.driveMin + " 分"}，${n.hours}）`).join("、") : "",
    s.taxesText || "", s.url ? "地圖：" + s.url : "",
  ].filter(Boolean).join("\n");
}
function noteOf(it, prevLeg) {
  const d = it.data || {};
  const flight = it.type === "flight"
    ? `${d.flightNo}・${d.from}${d.fromTerminal ? " " + d.fromTerminal : ""} ${d.depart} → ${d.to}${d.toTerminal ? " " + d.toTerminal : ""} ${d.arrive}${d.aircraft ? "・" + d.aircraft : ""}\n搭乘：${(d.memberIds || []).map((m) => who[m] || m).join("、")}`
    : "";
  const choose = it.oneOf ? "二選一：跟同時段的另一站選一個去。" : it.optional ? "可跳過：有時間、有體力再去。" : "";
  const price = it.price ? `門票 ${yen(it.price.amount)}／人` : d.pricePerPerson ? `預算 ${yen(d.pricePerPerson.amount)}／人` : "";
  const resv = { needed: "要先訂位", booked: "已訂位" }[d.reservation] || "";
  const pay = d.payment || "";
  const extra = [d.meetAt ? "集合 " + d.meetAt : "", d.wear ? "穿著：" + d.wear : "", (d.bring || []).length ? "要帶：" + d.bring.join("、") : ""].filter(Boolean).join("\n");
  const links = (it.links || []).map((l) => `${l.label}：${l.url}`).join("\n");
  return [
    choose, flight, it.summary || "", it.details || "",
    [it.hours ? "營業：" + it.hours : "", price, resv, pay].filter(Boolean).join("・"),
    extra, parkText(it.parking),
    it.type === "stay" ? stayText(stays[it.stayId]) : "",
    prevLeg ? "怎麼過來：" + prevLeg : "", links,
  ].filter(Boolean).join("\n\n");
}

const rows = [], days = [];
for (const day of [...T.days].sort((a, b) => a.sort - b.sort)) {
  const w = day.weather || {};
  days.push({
    date: mmdd(day.date), title: day.title,
    note: [day.departAt ? `建議 ${day.departAt} 出發。${day.departNote || ""}` : day.departNote || "",
      w.dressText ? `穿著：${w.dressText}${w.feelsLikeText ? "（體感" + w.feelsLikeText.replace(/^約\s*/, "約 ") + "）" : ""}` : "",
      w.tempText ? "氣溫：" + w.tempText : "", day.planB ? "備案：" + day.planB : ""].filter(Boolean).join("\n\n"),
  });
  const items = T.items.filter((i) => i.dayId === day.id).sort((a, b) => a.sort - b.sort);
  items.forEach((it, j) => {
    const next = items[j + 1] && items[j + 1].leg;
    const p = it.parking && it.parking.status;
    rows.push({
      date: mmdd(day.date), area: "", time: it.start || "", name: it.title,
      type: it.type === "note" ? (it.stayId ? "住宿" : "交通") : TYPE[it.type] || "景點",
      spot: SPOT[it.id] || "", stay: "", leave: it.end && it.type !== "flight" ? it.end : "",
      note: noteOf(it, legText(it.leg)),
      nextM: next && next.minutes ? String(next.minutes) : "", nextK: next ? MODE[next.mode] || "開車" : "",
      park: SPOT[it.id] && p === "none" ? "不顯示" : "",
      mapq: (it.place && (it.place.name || it.place.address)) || "",
      _id: it.id, _type: it.type,
    });
  });
}

// 舊版筆記裡的訂房、訂單資料接到新版對應的站
const BOOKED = /已訂|訂單|預約號碼|番號/;
let merged = 0;
for (const o of OLD) {
  if (!o.note || !BOOKED.test(o.note)) continue;
  const same = rows.filter((r) => r.date === o.date);
  const hit = o.type === "住宿" ? same.find((r) => r._type === "stay")
    : (o.spot && same.find((r) => r.spot === o.spot)) || same.find((r) => r.name.replace(/\s/g, "").includes(o.name.replace(/[（(].*$/, "").replace(/\s/g, "")));
  if (!hit) { console.error("沒對到：", o.date, o.name); continue; }
  hit.note += `\n\n── 舊版的訂房筆記（${o.name}）──\n` + o.note;
  merged++;
}
rows.forEach((r) => { delete r._id; delete r._type; });
fs.writeFileSync(out, JSON.stringify({ source: "tabitomo", days, rows }, null, 1));
console.log("days", days.length, "rows", rows.length, "stories", rows.filter((r) => r.spot).length, "merged", merged, "maxNote", Math.max(...rows.map((r) => r.note.length)));
