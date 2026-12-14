# trips_book

自己用的旅遊行程 App。程式碼放這裡，網站、後端和資料庫都在 Cloudflare 免費方案，推上 GitHub 就自動上線。

## 結構

| 位置 | 內容 |
| --- | --- |
| `public/` | 前端。`index.html` 是整個頁面，從 `/api/` 讀資料 |
| `src/index.js` | 後端 API（Cloudflare Workers） |
| `src/auth.js` | 登入驗證：確認請求通過了 Cloudflare Access，沒通過一律拒絕 |
| `src/migrations.js` | 資料表結構，Worker 會自動套用，不用手動建表 |
| `src/seed-hokkaido.js` | 北海道 16 個景點故事 |
| `wrangler.jsonc` | Cloudflare 設定 |
| `private/` | 私人資料的匯入檔，**不進版控** |

## API

全部都要登入。

| 路徑 | 作用 |
| --- | --- |
| `GET /api/me` | 目前登入的帳號，以及是用哪種方式驗證的 |
| `GET /api/trips` | 旅程清單 |
| `GET /api/trips/:slug` | 一趟旅程的全部資料：每日標題、站點、景點、花費、行前準備 |
| `POST /api/trips/:slug/import` | 用試算表格式的資料整批取代這趟旅程的行程、花費、行前準備 |

## 資料表

`trips` 旅程、`trip_days` 每日標題、`stops` 站點、`spots` 景點（不綁旅程）、`expenses` 花費、`prep` 行前準備、`members` 成員。欄位說明寫在 `src/migrations.js`。

## 私人資料

這個專案是公開的。訂單編號、金額、筆記只存在資料庫，不寫進程式碼；`private/` 已經列在 `.gitignore`。

## 本機開發

```
npm install
echo 'DEV_EMAIL=you@example.com' > .dev.vars   # 只在 localhost 生效的假登入
npm run dev
```
