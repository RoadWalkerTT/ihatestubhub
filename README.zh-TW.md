# ihatestubhub（開源反黃牛原價票務與二手交換引擎）

[![License: Apache-2.0](https://img.shields.io/badge/License-Apache_2.0-0a6847?style=flat-square)](./LICENSE)
[![Security: Pre-Push & CI Scan](https://img.shields.io/badge/Secret_Scan-Pre--Push_%2B_CI-141311?style=flat-square)](./SECURITY.md)

語言版本：[English](./README.md) | **繁體中文 (Traditional Chinese)**

v1.0.0 之前的所有版本均為 **Beta 測試版**。[跨版本升級測試](./ROADMAP.md#release-policy)從 v1.0.0 升至下一個正式版時開始。

**[v0.7.1 維護工作](./ROADMAP.md#v071-maintenance-order)進行中。** 請只在隔離環境用虛構資料演練。公開試用、真實收款及 v0.8 開發暫停。

---

## 專案立意（Why This Project Exists）

傳統二級票務平台（如 StubHub、Viagogo、Vivid Seats）的商業模式建立在「放大稀缺性與溢價抽成」之上。當黃牛透過自動化機器人壟斷一級票源，將原價 45 美元的門票炒至 500 美元轉售時，二級平台向買賣雙方抽取高額手續費，而真實粉絲則承擔翻倍票價、假票詐欺與無法入場的風險，主辦方也同時流失了第一方觀眾名單與長期品牌信任。

2025 年，尚未進入 MLB 的美國薩凡納香蕉隊（Savannah Bananas）證明了黃牛問題並非無解。球隊投入資源自建官方閉環二手票務系統，執行四項核心規範（實名驗證、每場限購 5 張、買賣雙方零手續費且稅金由球隊吸收、強制鎖定原購買價轉售）。結果前 5 個月內官方市集售出 **89,000 張二手票**，球迷僅花費 **393 萬美元**（對比傳統二級平台估算之 **1,763 萬美元**），實質替球迷省下 **1,369 萬美元**，並換回高達 **91%** 的實際進場率與完整第一方球迷數據。

多數獨立球團、Livehouse、音樂節與演出主辦方並非不想打擊黃牛，而是缺乏一套**低門檻、可稽核、能直接自架或嵌入的開源基礎設施**。獨立從零開發具備反搶票、防假票、金流合規與高並發鎖定的閉環票務系統，成本動輒數十萬美元。

**`ihatestubhub` 的立意，是將「實名公平分配 + 原價閉環交換 + 可撤銷離線防偽憑證」封裝成 Apache-2.0 開源公共基礎設施，讓任何規模的主辦方都能以最低成本取回票務自主權，從經濟誘因與系統結構上終結黃牛套利。**

### 本專案五大不可妥協原則

1. **原價上限不可突破**：系統於領域層與資料庫層強制鎖定轉售價格不得超過原始實付票面價 100%（`resalePriceCapBps <= 10000`），拒絕任何溢價競價機制。
2. **平台抽成恆為 0**：系統結構鎖死 `platformProfitCents = 0`。針對金流商不可退還的刷卡手續費，提供三種透明策略由主辦方按場次選擇：主辦方全額吸收（`ORGANIZER_ABSORBS`）、買家實報實銷承擔金流成本（`AT_COST_PASSTHROUGH`）或買賣雙方成本共攤（`SPLIT_AT_COST`）。
3. **零託管資金池設計**：借鏡 2024 年 9 月 Lyte 因託管現金流斷裂倒閉之教訓，本系統絕不代收託管大額買家預付款。候補自動扣款採用預授權機制（`SetupIntent`）搭配原子化**退款重發（Refund-and-Reissue）**，資金直接進出主辦方商戶帳戶。
4. **誠實的安全邊界**：單靠前端動態條碼無法根除專業黃牛（如逆向擷取 TOTP 靜態密鑰的 SecureMyPass 攻擊）。本系統採縱深防禦：實名驗證抽籤消除機器人速度優勢、匿名候補消除定向場外交易、延遲揭露憑證摧毀期貨炒作、Ed25519 短效憑證搭配離線撤銷清單（CRL）確保作廢即時生效。
5. **跨區法規透明合規**：美國 6 州（NY、CO、IL、VA、CT、UT）州法禁止全面封鎖門票轉讓；台灣文創法 §10-1 與歐盟多國則支持嚴格打擊加價轉售。本系統以跨區策略引擎動態驗證合規性，避免主辦方誤觸當地法規。

## 跨國法規、幣別與金流支援矩陣

| 國家 / 地區 | 內建策略範本 | 幣別精度 | 支援金流介面 | 法規強制校驗項目 |
| :--- | :--- | :--- | :--- | :--- |
| **美國（封閉場次）** | `STRICT_FACE_VALUE`（`US-GA`） | `USD`（2 位小數） | Stripe | FTC 16 C.F.R. Part 464 全包透明標價、原價 100% 上限 |
| **美國（6 強制轉讓州）** | `US_TRANSFER_COMPLIANT`（`US-NY`、`CO`、`IL`、`VA`、`CT`、`UT`） | `USD`（2 位小數） | Stripe | 保障法定轉讓權 + FTC 全包透明標價 |
| **歐盟（法、德、義、愛爾蘭）** | `EU_FRANCE_STRICT`、`EU_GERMANY_FAIR`、`EU_ITALY_NOMINATIVO`、`EU_IRELAND_STRICT` | `EUR`（2 位小數） | Stripe | 法國刑法 313-6-2、愛爾蘭 2021 法案、義大利 AGCOM 實名制、PSD2 強驗證、GDPR 第 17 條抹除 |
| **英國** | `UK_FACE_VALUE_CAP`（`UK`） | `GBP`（2 位小數） | Stripe | 英國原價上限規範、全包標價、UK GDPR 第 17 條抹除 |
| **台灣** | `TW_REAL_NAME_STRICT`（`TW`） | `TWD`（0 位小數） | Stripe | 文化創意產業發展法 §10-1 實名制防黃牛 |
| **日本** | `JP_ANTI_SCALP_ACT`（`JP`） | `JPY`（0 位小數） | Stripe | 特定興行入場券禁止不正轉賣法強制票面警語 |

介面內建 **5 語系即時切換**（`EN`、`繁中`、`FR`、`DE`、`日本語`），並支援原生 `Intl.NumberFormat` 多幣別格式顯示。

---

## 實機介面展示（Live Product Showcase）

| 消費端啟動首頁與入場票快速入口 | 跨國 6 大法域官方原價市集 |
| :---: | :---: |
| ![消費端首頁介面](./docs/assets/01-consumer-home.png) | ![跨國官方原價市集](./docs/assets/02-global-marketplace.png) |
| 深海軍藍主場首頁搭配一鍵入場票按鈕、即將登場票卡預覽與三大反黃牛保障，並於行動版自動切換底部 4 分頁導覽。 | 支援美、歐、英、台、日 6 國法規與 5 種幣別之活動卡片、4 步驟購票與候補流程，以及瀏覽器端 SHA-256 抽籤公平驗證。 |

| 活動入場動態 QR 票卡（防截圖掃描線 + Ed25519） | 票券管理與官方市集加價即時攔截 |
| :---: | :---: |
| **為免公開簽名憑證，省略驗票碼截圖。** | ![官方市集加價即時攔截彈窗](./docs/assets/04-resale-markup-blocked.png) |
| 支援左右切換多張門票（`2 / 7`）、動態掃描光束與即時倒數短效 Ed25519 QR，確保靜態截圖無效並支援離線驗票。 | 依場館分組勾選管理票券；於官方市集彈窗實測 `+250%` 黃牛加價將即時遭到後端攔截，確認原價釋出則自動原卡退費。 |

---

## 與既有方案的結構差異

| 比較面向 | 傳統二級平台（StubHub） | 既有開源系統（`pretix`、`Hi.Events`、`alf.io`） | `ihatestubhub` |
| :--- | :--- | :--- | :--- |
| 一級分配機制 | 外部先搶先贏（機器人優勢） | 先搶先贏結帳 + 逾期釋出候補 | Commit-Reveal 可驗證實名抽籤 + 去重複身分驗證 |
| 二級定價上限 | 無上限溢價抽成 | 需外掛或人工退票處理 | 帳本強制鎖定原價（`<= 100%` 實付票面價） |
| 金流結算架構 | P2P 分帳（高摩擦賣家 KYC 與稅務申報） | 人工取消退款 | 原子化退款重發（未滿 170 天原卡退款；滿 170 天降級點數或出金介面） |
| 二級防秒搶機制 | 公開列表先搶先贏 | 無原生防禦 | 匿名 FIFO 候補自動媒合（`SetupIntent` 預授權） |
| 入場防偽憑證 | 靜態條碼或易遭擷取之前端 TOTP | 靜態 QR / PDF | Open FairPass（延遲揭露 + 短效 Ed25519 + 離線 CRL） |
| 開源授權條款 | 閉源商業 | AGPLv3 / GPLv3 | **Apache-2.0**（商業主辦方與球團可無阻力整合） |

---

## 核心架構與模組

[雲端部署架構圖](./docs/MULTICLOUD.md#deployment-architecture) 說明 Google Cloud、AWS 與 Azure 如何將請求轉送至網頁與 API 容器，以及 API 如何連線至 PostgreSQL 和 Redis。

- `packages/core`（`@ihatestubhub/core`）：跨區法規策略引擎、不可逆票券狀態機、Commit-Reveal 可驗證抽籤演算法、Open FairPass Ed25519 離線驗票 SDK（Node 與瀏覽器共用）。
- [pretix 測試橋接器](./docs/EXTERNAL_ISSUERS.md)只處理原價換手。已用模擬服務驗證簽章、舊條碼輪替、單次換票券及重試，實際場館仍需驗證。
- `apps/api`（`@ihatestubhub/api`）：Hono HTTP API（含 `GET /openapi.json` 規格書）、Drizzle PostgreSQL 帳本（正式 `node-postgres` 與本機免 Docker `PGlite`）、Redis 叢集分散式鎖與限流器、Stripe 及模擬金流介面、OTP/Passkey 與 RBAC 權限控管，以及 Stripe Webhook 拒付凍結引擎。
- 託管結帳試點採用 Stripe。Adyen 和 TapPay 只供非正式環境測試。詳見[金流介面指南](./docs/PAYMENT_ADAPTERS.md)。
- `apps/web`（`@ihatestubhub/web`）：Next.js App Router 營運控制台，包含原價交換池與 US-NY 受控轉讓、實名抽籤與瀏覽器端 Commit-Reveal 公平性獨立驗證器、即時 QR FairPass 錢包、瀏覽器離線 Ed25519 驗票與批次對帳及主辦方反黃牛數據儀表板。
- [docs/research.md](./docs/research.md)：完整產業調研、黃牛繞過威脅模型與金流法規拆解報告。
- [docs/plans/2026-12-20-fair-ticketing-mvp.md](./docs/plans/2026-12-20-fair-ticketing-mvp.md)：MVP 技術實作規劃書。

---

## 快速啟動（本機免 Docker）

系統需求：Node.js 22+ 與 npm 10+。

```bash
cp .env.example .env
npm install
npm run build
npm run typecheck
npm test
```

在 `http://localhost:4000` 啟動含六個活動的互動示範。沙盒僅可使用記憶體資料庫與模擬付款，請勿設定 `DATABASE_URL` 或 `PGLITE_DATA_DIR`。重設功能預設關閉。每次候補僅能申請一張票，抽籤仍可選擇多張。

```bash
SEED_DEMO_DATA=true DEMO_SANDBOX_MODE=true npm run dev:api
```

於另一個終端機啟動前端控制台（預設於 `http://localhost:3000`）：

```bash
npm run dev:web
```

### 自訂售票網站

每個部署環境可使用一份公開的 JSON 設定，調整站名、標誌、配色、字型、首頁文案、活動圖片、導覽列、頁尾、預設語言和幣別，並選擇要顯示的功能。請參閱[設定範例](./site.example.json)與[自訂指南](./docs/CUSTOMIZATION.md)。

主辦方可在工作室匯入[比賽日範本](./examples/themes/matchday.json)，預覽公告和常見問題後再發布。詳見[佈景主題與擴充格式](./docs/CUSTOMIZATION.md#versioned-theme-packages)。

```sh
cp site.example.json site.local.json
export SITE_CONFIG_JSON="$(cat site.local.json)"
npm run site:check
```

請在兩個終端機匯出相同的設定，再重新啟動網頁與 API 服務。訪客可以讀取這份設定，請勿填入個人資料、金鑰或權杖。

### 在既有網站嵌入售票功能

可嵌入[活動清單](./examples/tickets.html)或單一活動按鈕，也可使用瀏覽器 SDK 自訂版面。訪客選擇活動後會在售票網站完成選票和結帳。[整合指南](./docs/EMBEDDING.md)包含 HTML 範例、分頁、語言選項與公開活動資料介面。

[WordPress 短代碼及 Shopify 主題區段](./docs/EMBEDDING.md#wordpress-and-shopify)均附原始碼。即使無法嵌入，訪客仍可透過連結前往售票網站。

### Docker Compose 與雲端部署

Google Cloud、AWS 與 Azure 的 Terraform 範本及本機測試請參閱 [部署指南](./docs/MULTICLOUD.md)。如要讓多間公司各自部署私有 API 並共用網站，可依照[多主機部署手冊](./docs/CLOUD_PROVISIONING.md)準備設定。完成建置及 `npm run test:cloud` 後，執行 `npm run trial:cloud` 即可在本機演練三間公司的重複部署及 HTTPS 路由。三個雲端平台仍待實際部署驗證。

使用 Docker Compose 在本機啟動 PostgreSQL 16 與 Redis 7。首次啟動會在 Git 忽略的 .env 產生密碼。如已有資料庫，請先將原有密碼設為 POSTGRES_PASSWORD。

```bash
(umask 077; grep -q '^POSTGRES_PASSWORD=.' .env 2>/dev/null || printf 'POSTGRES_PASSWORD=%s\n' "$(openssl rand -hex 32)" >> .env)
docker compose up --build
```

雲端一鍵部署範本（Render `render.yaml`、Fly.io 私有網路組態、Railway 與 Next.js 同源執行期代理設定）詳見 [docs/DEPLOYMENT.md](./docs/DEPLOYMENT.md)。

---

## 主辦方工作室與現場驗票

v0.7 開發版提供[主辦方工作室](http://localhost:3000/organizer)。本機沙盒可選 **Use demo organizer** 取得測試驗證碼。主辦方能即時預覽電腦及手機版面，儲存私人草稿、發布及還原網站。進入 **Gate team** 可建立活動、邀請工作人員、指定閘口及撤銷授權。詳見[工作室指南](./docs/ORGANIZER.md)。

請私下分享 `/staff` 登入連結。驗票員須以受邀信箱登入，於 48 小時內接受邀請，選擇獲授權的活動及閘口。點選「啟動相機」掃描觀眾的 FairPass 動態 QR 碼，再按「正式核銷入場」。確認回執、閘口與座位後再放行。

斷網時請依序按「離線驗證」和「暫存離線佇列」，恢復連線後逐台同步。不同閘口在離線期間無法即時偵測重複入場。主辦方可查看裝置回報並審核遭拒紀錄。詳見[場館驗票指南](./docs/VENUE_SCANNING.md)。

## 開發路線圖

[Beta 驗證紀錄](./docs/BETA_VERIFICATION.md)列出自動測試結果及仍需場地、參與者或外部服務的項目。自架和代管站點可參閱[營運手冊](./docs/OPERATIONS.md)。

[P2.4 球迷購票體驗](./ROADMAP.md#p24-fan-experience)已支援手機登入後保留選票、獨立活動頁、先到先得售票及 React 元件。首次購票的球迷能否[在 3 分鐘內完成直接購票](./docs/plans/BETA.md#first-purchase-trial)，仍待真人驗證。

- **v0.6.0** 提供品牌網站設定、嵌入式售票元件、瀏覽器 SDK、閘口驗票回執，以及通過本機測試的三大雲端部署範本。
- **[v0.7.0 Beta](./docs/releases/v0.7.0.md)** 是最新的原始碼標籤，提供視覺化網站編輯、直接購票、驗票員邀請及離線衝突處理。公開測試前仍需在[預定站點及場館](./ROADMAP.md#remaining-before-a-public-v07-release)驗證員工電郵登入、各入口的實機掃描及斷網復原。
- **v0.8.0 至 v1.0.0** 多公司隔離、佈景主題、商店嵌入及災難復原已完成本機測試。仍需在獨立環境實測及完成安全審查。原生錢包與 NFC 驗票列入後續規劃。

新手獨立安裝和 15 分鐘內發布活動都待真人驗證。售票收款另需完成 [P0 購票至入場測試](./ROADMAP.md#p0-launch-checks)。

詳見[完整路線圖與驗收條件](./ROADMAP.md#beta-delivery-plan)和 [Beta 執行計劃](./docs/plans/BETA.md)。

## 參與貢獻與治理規範

- 提交 Pull Request 前請先閱讀 [CONTRIBUTING.md](./CONTRIBUTING.md)。
- 發現資安、密碼學或防黃牛繞過漏洞，請依 [SECURITY.md](./SECURITY.md) 私密通報。
- 社群互動準則詳見 [CODE_OF_CONDUCT.md](./CODE_OF_CONDUCT.md)。
- 版本異動紀錄詳見 [CHANGELOG.md](./CHANGELOG.md)。

## 授權條款

本專案採 [Apache License 2.0](./LICENSE) 開源授權，歸屬聲明詳見 [NOTICE](./NOTICE)。
