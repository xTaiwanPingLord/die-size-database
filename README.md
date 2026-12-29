# CPU / GPU Die 與處理器頂蓋 (IHS) 尺寸資料庫

一套專為靜態網頁部署（如 GitHub Pages）設計的 2016–2026 消費級、工作站／HEDT 與伺服器／資料中心 CPU / GPU / Apple Silicon / 掌機裸晶（Die）與處理器頂蓋（IHS）尺寸資料庫，完整支援：

- **查型號看尺寸**：同時顯示裸晶 Die 尺寸（含多晶粒 Chiplet / Tile / CoWoS 組成），桌上型、HEDT 與伺服器 CPU 額外自動關聯 **頂蓋（IHS）與基板尺寸**。
- **一 Die 多型號（共用家族反查）**：快速列出所有跨桌機、筆電、工作站與伺服器共用同一顆 Die（或同一顆 CCD / IOD / MCD / Stepping）的型號。
- **一型號多 Die（混用版本警示）**：清楚標註同一個市售型號出過哪些不同 Die，並附上晶片刻印（Chip Marking）、Stepping、Intel S-Spec 等辨識依據。
- **量測可信度分級**：嚴格區分「顯微／物理實測長寬（`measured`）」與「僅官方公開面積（`area_only`）」，不憑空編造未經實測的邊長。

---

## 目錄架構

```text
.
├── package.json              # 提供 validate / build / stats 指令（零外部依賴）
├── schema/                   # JSON Schema (Draft 2020-12) 供編輯器自動檢查與補全
│   ├── packages.schema.json  # 封裝與桌上型頂蓋 (IHS) 規格
│   ├── dies.schema.json      # 矽晶片 (Die / Chiplet / Tile) 規格
│   └── products.schema.json  # 市售型號與 Die 關聯（含混用變體）
├── src/                      # 原始維護資料（人類編輯區，按廠牌與類別分檔）
│   ├── packages.json         # AM4/AM5/sTR5/SP5 與 LGA 1151–7529 IHS、行動與 CoWoS 封裝
│   ├── dies/                 # 所有獨立矽晶粒定義（消費級、工作站與資料中心）
│   └── products/             # 市售 CPU / GPU / Apple Silicon / 掌機與資料中心型號關聯
├── scripts/
│   └── build.mjs             # 驗證腳本＋靜態資料庫編譯器
└── dist/                     # 編譯輸出（可直接放進 GitHub Pages 靜態網站供前端 fetch）
    ├── database.json         # 完整資料庫＋預建雙向反查索引
    └── summary.json          # 輕量搜尋清單＋統計摘要
```

---

## 核心資料設計說明

### 1. 三層正規化實體（`packages`、`dies`、`products`）

1. **`packages.json`（封裝與頂蓋 IHS）**
   - 桌上型（`AM4`、`AM5`、`LGA 1151/1200/1700/1851`）以及 HEDT / 伺服器腳位（`sTR4/SP3`、`sTR5/SP6`、`SP5`、`LGA 2066/3647/4189/4677/7529`）記錄 `substrate_mm`（基板大小）與 `ihs`（金屬頂蓋外框 `outer_length_mm × outer_width_mm`、有效平面接觸區 `contact_length_mm × contact_width_mm`、形狀 `square / rectangular / notched_square`、厚度與散熱器孔距）。
   - 筆電 CPU、獨立 GPU 與 CoWoS 加速器模組則標記 `has_ihs: false`（裸晶接觸）。
   - 產品檔只需填寫 `package_id`，不需要在數十顆 CPU 上重複填寫相同的頂蓋尺寸。

2. **`dies/*.json`（實體裸晶 Die）**
   - 每筆記錄代表一顆實體矽晶粒（單體 GPU、單體 CPU/APU、AMD CCD / cIOD、RDNA 3 GCD / MCD、Intel Compute/SoC/GPU/IO Tile 或封裝內 PCH）。
   - 邊長統一採用 **`length_mm >= width_mm`**（長邊 × 短邊）規格化。
   - 區分 `area_mm2`（官方標稱淨面積）與 `measured_area_mm2`（顯微／實體實測含切割道 scribe line 面積），並透過 `precision` 標明來源精度：
     - `measured`：物理量測或顯微實測（如 Kurnal Insights、Fritzchens Fritz、實物開蓋量測）
     - `die_shot`：由 Die Shot 依比例尺推算
     - `official`：原廠官方公開長寬
     - `area_only`：僅公開面積（`length_mm` / `width_mm` 保持 `null`）

3. **`products/*.json`（市售型號與多對多關聯）**
   - 每個產品透過 `die_configs` 陣列描述它可能搭載的晶片組合：
     - **單一標準版本**：`die_configs.length === 1`
     - **混用多 Die 型號**：`die_configs.length > 1`（例如 RTX 3060 12GB 混用 `GA106` / `GA104`、RTX 4070 Ti SUPER 混用 `AD103` / `AD102`、Intel Core i5-12400 混用 `H0` / `C0`、i5-13400 / 14400 混用 `C0` / `B0`）
     - **多晶粒／Chiplet／Tile 結構**：每組 `die_config.dies` 可放多顆晶粒與數量（例如 Ryzen 9 9950X = `2× Zen 5 CCD + 1× AM5 cIOD`；RX 7900 XTX = `1× Navi 31 GCD + 6× RDNA 3 MCD`），並可透過 `assembly_dimensions` 記錄整體裸晶外框尺寸。

---

## 本地預覽與編譯驗證指令

本專案不需要安裝任何第三方 npm 套件，直接使用內建 Node.js 即可執行：

```powershell
# 啟動本地靜態預覽伺服器（http://127.0.0.1:4173）
npm run dev

# 驗證資料完整性並產出 dist/database.json 與 dist/summary.json
npm run build

# 僅執行驗證（檢查外鍵、重複 ID、桌機頂蓋完整性與面積合理性）
npm run validate

# 查看資料庫覆蓋統計與混用型號清單
npm run stats
```

---

## GitHub Pages 部署方式

根目錄已包含靜態網頁（`index.html`、`styles.css`、`app.js`）、`.nojekyll` 與編譯好的 `dist/database.json`，推送至 GitHub 後即可免建置直接部署：

1. 將本機 Git 倉庫推送到 GitHub（`main` 分支）。
2. 進入 Repository **Settings → Pages**。
3. **Source** 選擇 **Deploy from a branch**，分支選 **`main`**、資料夾選 **`/ (root)`**，儲存後等待約 1 分鐘即完成上線。
4. 未來更新 `src/` 內的資料後，只要執行 `npm run build` 並 `git commit && git push`，線上網站資料就會同步更新。

---

## 靜態資料串接範例（供外部整合使用）

部署靜態網頁時，只需將 `dist/database.json`（及選用的 `dist/summary.json`）隨前端檔案一同放到 GitHub Pages 靜態目錄下，瀏覽器直接 `fetch('./dist/database.json')` 即可在純前端完成毫秒級查詢：

```js
const db = await fetch('./dist/database.json').then(r => r.json());

// 1. 查詢單一型號（含頂蓋 IHS 與所有可能的 Die 變體）
const product = db.products['intel-core-i5-13400'];
const pkg = db.packages[product.package_id]; // 若 pkg.has_ihs === true 即可顯示頂蓋尺寸
const isMixedDie = product.die_configs.length > 1; // true -> 顯示「混用多 Die」警示

// 2. 反查「共用同一顆單一晶粒（die_id）的所有型號」
const sharedProducts = db.indexes.products_by_die['nvidia-ad103'];

// 3. 反查「整組晶粒配置完全相同（die_signature）的所有型號」（多晶粒精準匹配用）
const exactSameLayout = db.indexes.products_by_signature['amd-am5-ciodx1+amd-zen5-ccdx2'];

// 4. 列出所有「同一型號用不同 Die」的混用清單
const mixedSkuList = db.indexes.multi_die_products.map(id => db.products[id]);
```
