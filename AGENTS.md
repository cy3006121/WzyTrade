# WzyTrade 開發指引

從儲存庫根目錄工作。公開作品集使用 Next.js App Router、React、TypeScript 和 Tailwind CSS。以繁體中文維護介面，保留桌面及手機直式操作。

## 安裝與檢查

使用 Node.js 24。初次安裝或鎖定檔有變更時執行 `npm ci`。開發使用 `npm run dev`。不需要設定行情商金鑰或資料庫密碼。

- `npm test` 執行應用程式測試。
- `npm run test:research` 驗證研究報告和初篩。
- `npm run check` 依序執行上述測試與靜態建置。建置前會用固定資料重建 `lib/snapshot.json`，若產生非預期差異請先查明原因。
- Python 研究測試可在已安裝 `research/expanded/requirements.txt` 相依套件的環境執行 `python -m unittest discover -s research`。

## 修改位置

- `app/` 放入口和全域樣式，`components/live-desk.tsx` 組合各頁，`components/install-app.tsx` 解析網址中的頁面名稱。
- `components/public-market.tsx`、`components/listings.tsx` 和 `lib/public-feed.ts` 負責正式版彙總、個股搜尋和外部報價圖。讀取快取失敗時保留實際資料日期。驗證這些功能時建議試用 NOK、CRWV 及名單外代號。
- `lib/market.ts` 和 `scripts/make-snapshot.mjs` 用於模擬情境。保留資料來源標示，分開處理公開統計、模擬結果和歷史研究。
- `research/` 保存研究規格和驗算程式。原 64 檔基準與擴大 617 檔回測分開。修改投組規則時核對入場期限、持有天數、成本與結算順序。

## 發布

GitHub Pages 讀取 `docs/index.html`。請從原始碼修改介面。執行 `npm run build` 後可用 `npm run pages:check` 比對既有發布檔。功能變更後出現差異屬正常現象。需要更新 Pages 時再執行 `npm run pages:update`，檢查變更後一併提交。此命令僅寫入本地檔案。

這是公開儲存庫。不要提交 .env、個人帳本、私有資料庫憑證、行情商金鑰或原始行情資料。正式版排程和結算服務在此專案之外。
