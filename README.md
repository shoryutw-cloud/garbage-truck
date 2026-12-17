# 雙北垃圾車動態

查詢臺北市、新北市垃圾車何時到站的網頁。輸入地址、定位或點地圖，列出附近 500 公尺內的清運點與預估到站時間；點垃圾車或清運點可看整條路線已經過、即將經過的站。

- **新北市**：使用環保局即時 GPS，依車輛目前位置推算到站時間。
- **臺北市**：環保局只開放表定路線（無即時位置），依表定時刻推估。

## 架構

| 檔案 | 用途 |
|---|---|
| `index.html` | 網頁本體 |
| `data/` | 整理好的路線資料（每個行政區一個檔），由 GitHub Actions 自動產生，**不要手動改** |
| `scripts/build-data.mjs` | 從兩市開放資料平台下載並整理路線 |
| `.github/workflows/update-data.yml` | 每天臺灣時間 03:23 自動更新 `data/`，也可在 Actions 頁面手動執行 |
| `worker/` | Cloudflare Worker：LINE 到站提醒＋即時位置代理（`.github/workflows/deploy-worker.yml` 自動部署） |

路線改讀同網站的靜態檔，所以開啟很快；只有新北即時車輛位置需要即時向政府平台讀取。

## 開啟 GitHub Pages

1. Settings → General → 最下方 Danger Zone → Change visibility → **Public**（免費帳號的 Pages 需要公開 repo）
2. Settings → Pages → Source 選 **Deploy from a branch**，Branch 選 `main`、資料夾 `/ (root)` → Save
3. 約 1 分鐘後網址會是 `https://shoryutw-cloud.github.io/garbage-truck/`

## LINE 到站提醒（Cloudflare Worker）

`worker/worker.js` 每分鐘檢查你設定的清運點，垃圾車預估約 N 分鐘內到站時，用 LINE 官方帳號推播給你（手機鎖著也收得到）。同一個 Worker 也負責代理新北即時位置，讓網頁讀取更穩。

- 新北市：依垃圾車即時位置推算；臺北市：依表定時間提醒。
- 一個點會同時監看所有經過它的路線（例如下午、晚上兩條），每條每天最多推 1 則。
- LINE 免費方案每月 200 則推播，一站一天一則約 26 則／月。

### 一次性設定

**1. LINE（沿用既有的官方帳號）**
- [LINE Developers](https://developers.line.biz/console/) → 你的 Messaging API Channel
- 「Messaging API」分頁 → Channel access token → **發行（Issue／Reissue）**，複製
- 「基本設定（Basic settings）」分頁最下方 → **Your user ID**（U 開頭），複製

**2. Cloudflare（免費）**
- 註冊／登入 <https://dash.cloudflare.com>，第一次進入 Workers & Pages 時設定 workers.dev 子網域
- 右上頭像 → 我的設定檔（My Profile）→ API 權杖（API Tokens）→ 建立權杖（Create Token）→ 範本選「編輯 Cloudflare Workers（Edit Cloudflare Workers）」→ 建立，複製權杖
- 首頁右側或 Workers & Pages 頁面的 **帳戶 ID（Account ID）**，複製

**3. GitHub 祕密設定**
本 repo → Settings → Secrets and variables → Actions → New repository secret，新增 5 個：

| 名稱 | 內容 |
|---|---|
| `CLOUDFLARE_API_TOKEN` | 步驟 2 的 API 權杖 |
| `CLOUDFLARE_ACCOUNT_ID` | 步驟 2 的帳戶 ID |
| `LINE_ACCESS_TOKEN` | 步驟 1 的 Channel access token |
| `LINE_USER_ID` | 步驟 1 的 user ID |
| `WATCH_KEY` | 自訂一組通行碼（網頁設定提醒時要輸入，避免別人亂設） |

**4. 部署**
Actions → 「部署提醒 Worker」→ Run workflow。完成後 Worker 網址是 `https://garbage-truck.你的子網域.workers.dev`。之後改動 `worker/` 會自動重新部署。

**5. 接上網頁**
把 `index.html` 裡的 `const WORKER = '';` 改成上面的 Worker 網址。

**6. 測試**
開網頁 → 點你要倒垃圾的那一站 → 路線畫面會出現「LINE 到站提醒」→ 第一次輸入通行碼 → 開啟提醒。
想先確認 LINE 設定正確，可在終端機執行（會收到一則測試訊息）：
```
curl -X POST -H "X-Watch-Key: 你的通行碼" https://garbage-truck.你的子網域.workers.dev/test
```

## 資料來源

- 新北市政府環境保護局：垃圾車路線、垃圾清運車輛所在位置（data.ntpc.gov.tw）
- 臺北市政府環境保護局：垃圾車點位路線資訊（data.taipei）

到站時間皆為推估，僅供參考。
