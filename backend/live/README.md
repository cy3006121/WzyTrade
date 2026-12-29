# WzyTrade 行情、盤後推論與前瞻驗證

本機 HTML 及 GitHub Pages 匿名讀取公開彙總。行情採用 Yahoo Finance 免費來源，可能延遲、改版或遭到限流。服務端只在有使用權及額度時啟用。網頁不持有任何排程權杖、資料庫私鑰或行情供應商憑證。

## 本機驗證

Node.js 24，從儲存庫根目錄執行。下列測試不連正式站或行情服務。未備妥私有研究資料時，只略過需要真實日線的重播。

```sh
node scripts/build-worker.mjs
node --check scratchpad/worker.mjs
node --test tests/live-*.test.mjs tests/quotes.test.mjs research/horizons-data.test.mjs research/horizons-live.test.mjs
```

SQL 驗收可使用獨立的暫存 PostgreSQL。以下安裝只在忽略的目錄中加入 PGlite。測試以記憶體資料庫與本機替身取代 pg_net、pg_cron 及 Vault，測試可重複套用、授權、時間窗、拒絕錯誤資料、限流、租約與重試。仍需在部署環境核對實際網路、額度及服務執行時間。

```sh
npm install --prefix scratchpad/pg-lab --no-save --ignore-scripts --no-audit --no-fund @electric-sql/pglite@0.3.14
node --test tests/live-sql.mjs
```

## 獨立部署

提交及合併前端程式不會自動更換 Supabase 的函式或作業。排程執行或雲端驗收期間請沿用當前正式版。先在獨立環境驗收，保留現行函式、資料庫變更紀錄及具名作業設定，以便回復。

1. 確認 `public.market_sessions` 具備至少 253 個完整 XNYS 交易日及後續日曆，欄位為 `session_date`、`opens_at`、`closes_at`。同時確認 pg_cron、pg_net、Vault、既有排程專用授權及儲存空間足夠。時間以實際開收盤為準，包括夏令時間、休市及半日市。
2. 執行上述建置。程式會核對凍結模型的來源、權重摘要以及 617 檔加 SPY 的清單。先套用產生的 `scratchpad/queue.sql`，再套用 `backend/live/quotes.sql`。兩者應在同一交易中完成。若既有清單不一致，先檢查成分變動，不自動刪除舊代號。勿直接套用未替換代號的範本。
3. 在維護時段將 `scratchpad/worker.mjs` 部署為 `wzy-live`。延用現行排程端點驗證，僅接受 POST 及通過 `alphaswing_callers` 雜湊核對的 cron 權杖。確認私有 schema 不在 API 公開範圍，資料表已啟用 RLS，讀寫 RPC 僅授予 `service_role`。儲存桶必須分開，公開桶僅允許匿名下載，私有桶禁止匿名存取。不要建立匿名上傳、覆寫或列舉政策。
4. 套用 `backend/live/stage.sql` 和 `backend/live/schedule.sql` 以更新四個具名作業。確認未增加重複作業。若需停用，僅暫停 `wzy-market-input`、`wzy-market-publish`、`wzy-stage-close`、`wzy-horizons-publish`。既有策略結算的 `wzytrade-daily-public/daily.json` 由獨立服務維護。
5. 驗收時比對 cron、HTTP 狀態、私有執行記錄、實際公開檔案日期與內容。只看 cron 成功不足以證明已發布。若任一新作業失效，先停用這四項再回復相符的函式和 SQL 作業。保留已發布的不可覆寫歷史檔案及舊的成功快取。

## 行情品質與異常處理

- 盤中每 5 分鐘一輪，共 31 批，每批最多 20 個代號。前三分鐘各送 11、10、10 批，第 4 分鐘最多重送 11 批異常或未收到的請求，第 5 分鐘發布。首輪約開盤後 4 分鐘，最後一輪約收盤後 19 分鐘。只合併同一輪回應，不沿用其他交易日的報價。收到 HTTP 429 暫停新請求 30 分鐘。
- 僅採同交易日正常時段的 USD 成交資訊，接受收盤後 5 分鐘內回報的收盤撮合，拒絕未來時間。缺值不作平盤。至少 556 檔有效、每個產業至少 1 檔、且有未超過 15 分鐘的成交才發布。有效 617、611–616、587–610、556–586 檔依序標為 `full`、`minor`、`partial`、`limited`，個別產業低於 90% 另列 `weakSectors`。
- `market.json` 僅含來源、時間、交易日曆、整體及 11 產業的等權漲跌與廣度、資料品質。成交延遲以工作開始與收盤兩者較早時間為基準，5 分鐘內、逾 5 至 15 分鐘、逾 15 分鐘分別計數。P50、P95 為秒數，另列缺漏、延遲、過舊的代號、連續相同批次數。更新時間不代表每檔均為即時成交。
- `health.json` 分別呈現最近盤中及盤後狀態、檢查時間、當日嘗試次數和原因碼。私有 `wzy_private.runs` 保留每次執行的開始、結束、狀態、原因、涵蓋量及缺漏代號。工作租約 3 分鐘，逾時由下一次接手並留下 `WORKER_TIMEOUT`。限流、缺檔、過舊、重複、產業涵蓋不足、待補資料和上傳失敗均可依原因碼查核。若健康檔也停止更新，須另查 cron、授權、日曆有效期和儲存服務。不得以錯誤頁或較舊日期覆蓋最近成功資料。

## 盤後與前瞻驗證

- 收盤後 45 分鐘開始，每分鐘最多抓取 62 份日線。只取最近 253 個交易日，SPY 必須完整。每檔最多 3 次，重試間隔至少 12 分鐘，收盤後 4 小時停止補抓。檢查逾時、回應格式、代號、掛牌市場、發行人歷史起點、收盤時間、OHLCV 與拆併股事件。HTTP 200 仍可能需要補抓。保留價格缺口，剛掛牌歷史不足不重抓。pg_net 原始回應僅在既有短期保留期限內使用，不另存整份原始行情。
- 收盤後 55 分鐘起，每 10 分鐘檢查是否需要推論或補發，最遲至收盤後 5 小時。短中長各須至少 556 檔，三期共用凍結 H1 研究流程與各期獨立權重。不自動重訓，不根據推論結果改動研究測試集。Yahoo 已調整拆股的價格不再二次調整。公開拆併股事件的 `ratio` 為每一舊股換得的新股數，僅供跨日比較使用。
- 在 `wzytrade-live-public` 先以禁止覆寫模式存入 `history/YYYY-MM-DD/rN.json`，再更新 `manifest.json`、`close.json` 與精簡的 `trends.json`。每次封存附實際發布時間、修訂號、模型與特徵版本、訓練起訖、權重與輸入摘要、缺漏原因。當天僅在保留既有訊號並改善涵蓋或缺漏時增版。中途中斷會先復用已存在的版本，不倒填發布時間。
- 只以第一次封存且在次一交易日開盤前可得的預測計算前瞻結果。入場採次日開盤，於第 15、63 或 252 個交易日收盤相對 SPY 驗算。缺檔、過晚及缺少真實標籤另列，不回填預測。未累積足夠樣本時漂移狀態保持待觀察。
- `wzytrade-research-private/forward/YYYY-MM-DD/r1.json` 僅保存首次結算的衍生標籤、誤差與彙總狀態，不含 OHLCV。`state.json` 保留滾動統計，公開 `forward.json` 只提供彙總。中斷重試以私有封存為準。請持續監控不可覆寫物件的容量、傳輸用量、CPU、函式牆鐘時間及交易日曆期限。
