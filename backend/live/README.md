# WzyTrade 行情與每日推論

本機 HTML 和 GitHub Pages 僅匿名讀取彙總檔案。開發前端不需要連入後台。若重建後端，先確認有行情使用權及足夠服務額度。行情源可延遲、改版或限流，歷史日線也可能修訂。

## 執行順序

1. 以 Node.js 24 執行 `node scripts/build-worker.mjs`。輸出在已忽略的 `scratchpad/`。確認正式系統的交易日曆、排程授權、Vault、pg_net、pg_cron 已配置。公開站只提供讀取權。
2. 初次安裝使用產生的 `queue.sql` 和此目錄的 `quotes.sql`。私有表只記錄代號和請求狀態，原始回應依 pg_net 時限清除。兩個讀取函式限伺服器角色。無一般使用者 RLS 政策是刻意的限制。
3. 將產生的 `worker.mjs` 部署為 `wzy-live`。此端點使用既有的排程專用權杖驗證，拒絕一般訪客。設定 `stage.sql` 與 `schedule.sql` 的具名作業。後台以交易所日曆判斷夏令時間、休市及提早收盤，定期檢查 `market_sessions` 的涵蓋期限。
4. 各次執行核對 cron 成敗、HTTP 結果、資料日期、覆蓋檔數與公開檔案時間。只看到排程成功仍需確認資料已發布。以 `node tests/live.e2e.cjs` 連網驗證建置成果和離線保留功能。

## 資料檢查

盤中從 Yahoo Finance 每批最多讀取 20 個代號。只彙總同交易日的正常交易時段報價，至少 556 檔才發布。遇到 429 暫停 30 分鐘。日線每分鐘最多 62 份，使用每檔同一份拆股調整歷史。缺值保留缺口，SPY 需有完整 253 個交易日，三期各須至少 556 檔有效。各期間以最後一組已驗證權重推論，跨年保留訓練截止日。沒有自動重訓、修改歷史驗證集或調整選股策略。

公開檔案為 `wzytrade-live-public/market.json`、`wzytrade-live-public/close.json` 和既有的 `wzytrade-daily-public/daily.json`。最後一份由既有正式結算服務產生。該服務已修正 VIX 休市空列判定，僅在當日確實休市且收盤值為空時跳過，前後交易日仍須完整。私有服務程式與憑證不隨此專案發布。

若資料不足，先核對交易日、來源是否限流、日線請求的有效期限與 SPY 缺口。保留最近一次成功檔案和原日期。暫停更新時可在 Supabase Cron 停用 `wzy-market-input`、`wzy-market-publish`、`wzy-stage-close`、`wzy-horizons-publish`，不影響原始策略結算。
