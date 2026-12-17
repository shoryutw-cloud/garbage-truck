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
| `worker/worker.js` | （選用）Cloudflare Worker 代理，讓即時位置讀取更穩 |

路線改讀同網站的靜態檔，所以開啟很快；只有新北即時車輛位置需要即時向政府平台讀取。

## 開啟 GitHub Pages

1. Settings → General → 最下方 Danger Zone → Change visibility → **Public**（免費帳號的 Pages 需要公開 repo）
2. Settings → Pages → Source 選 **Deploy from a branch**，Branch 選 `main`、資料夾 `/ (root)` → Save
3. 約 1 分鐘後網址會是 `https://shoryutw-cloud.github.io/garbage-truck/`

## （選用）自架即時位置代理

若狀態列常出現「經代理」或「即時位置暫時取不到」，代表瀏覽器無法直接讀新北 API，正在走不穩定的公開代理。可自架免費的 Cloudflare Worker：

1. 登入 <https://dash.cloudflare.com> → Workers & Pages → Create → Create Worker → 取名（例如 `garbage-proxy`）→ Deploy
2. Edit code，把 `worker/worker.js` 全部貼上 → Deploy
3. 把 `index.html` 裡的 `const MY_PROXY = '';` 改成 `const MY_PROXY = 'https://garbage-proxy.你的帳號.workers.dev/?url=';`

## 資料來源

- 新北市政府環境保護局：垃圾車路線、垃圾清運車輛所在位置（data.ntpc.gov.tw）
- 臺北市政府環境保護局：垃圾車點位路線資訊（data.taipei）

到站時間皆為推估，僅供參考。
