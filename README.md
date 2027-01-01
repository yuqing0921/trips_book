# trips_book

自己用的旅遊行程 App。程式碼放這裡，網站、後端和資料庫都在 Cloudflare 免費方案，推上 GitHub 就自動上線。

## 結構

| 位置 | 內容 |
| --- | --- |
| `public/` | 前端。`index.html` 是整個頁面，從 `/api/` 讀資料 |
| `src/index.js` | 後端 API（Cloudflare Workers） |
| `src/auth.js` | 登入：Google 帳號登入、email 允許名單、簽章 cookie |
| `src/migrations.js` | 資料表結構，Worker 會自動套用，不用手動建表 |
| `src/seed-hokkaido.js` | 北海道 16 個景點故事 |
| `wrangler.jsonc` | Cloudflare 設定 |
| `private/` | 私人資料的匯入檔，**不進版控** |

## API

除了登入相關的三個，全部都要登入。改資料的請求（POST、PATCH、PUT、DELETE）加上 `?full=旅遊書代號`，回應會多一個 `full`，內容和 `GET /api/trips/:slug` 一樣，前端存完直接拿來畫。

| 路徑 | 作用 |
| --- | --- |
| `GET /api/config`、`POST /api/login`、`POST /api/logout` | 登入設定、Google 登入、登出 |
| `GET /api/me` | 目前登入的帳號 |
| `GET /api/trips` | 旅程清單（出發日新的在前） |
| `POST /api/trips` | 新增旅程 |
| `GET /api/trips/:slug` | 一趟旅程的全部資料 |
| `PATCH /api/trips/:slug` | 改旅程名稱、日期、封面文字 |
| `DELETE /api/trips/:slug` | 刪除整本（景點故事保留） |
| `POST /api/trips/:slug/stops` | 新增一站，有填時間就插到對應的位置，沒填就排當天最後；`after` 指定加在哪一站後面，`shift` 把後面的站一起順延（格式同 `times`） |
| `PATCH`、`DELETE /api/trips/:slug/stops/:id` | 修改、刪除一站（換日期，或改時間後和前後站不順，會照時間重新插入；`shift` 同上） |
| `PUT /api/trips/:slug/days/:date` | 改當天標題、站點順序、多站的時間（`times: [{ id, time, leave_time }]`） |
| `POST /api/trips/from-file` | 用行程檔建立一整本（含景點故事），格式：`{ trip, spots, days, rows, prep, paid, budget }` |
| `POST /api/spots` | 新增景點故事（景點不綁旅遊書，每本共用） |
| `PATCH /api/spots/:id` | 修改景點故事 |
| `POST /api/trips/:slug/import` | 用試算表格式的資料整批取代這趟旅程的行程、花費、行前準備 |

## 資料表

`trips` 旅程、`trip_days` 每日標題、`stops` 站點、`spots` 景點（不綁旅程）、`expenses` 花費、`prep` 行前準備、`members` 成員。欄位說明寫在 `src/migrations.js`。

## 私人資料

這個專案是公開的。訂單編號、金額、筆記只存在資料庫，不寫進程式碼。每趟旅程的內容也一樣，用行程檔從 App 建立；`private/` 已經列在 `.gitignore`。

## 本機開發

```
npm install
echo 'DEV_EMAIL=you@example.com' > .dev.vars   # 只在 localhost 生效的假登入
npm run dev
```
