# 開源反黃牛原價票務與二手交換系統：前期調研報告與系統架構規劃書

> [!IMPORTANT]
> 本文件為編寫程式碼前的系統化調研與架構規劃書，涵蓋產業實證、既有開源生態盤點、攻防威脅模型、金流與法規地雷拆解、核心系統架構設計及分階段開發路線圖。標註為「假設」之項目皆須於開發前與專案發起人確認。

---

## 一、問題定義與策略拆解

### 1. 問題（Problem）
傳統二級票務平台（如 StubHub、Viagogo、Vivid Seats）依靠撮合溢價交易抽取雙邊高額手續費，形成「黃牛自動化搶票 -> 壟斷一級供給 -> 二級高價套利 -> 假票與失信風險轉嫁消費者」的結構性失靈。主辦方與中小型球團、演出單位缺乏一套可自主掌控、開源、零抽成或成本透明的原價二手票務交換基礎設施。

### 2. 原因（Root Cause）
二級黃牛得以規模化運作，根源於四項技術與經濟缺口同時存在：
1. **搶票機制偏向速度競爭**：先搶先贏（FCFS）架構下，自動化機器人具備毫秒級優勢，真實粉絲無法競爭。
2. **所有權與入場憑證未閉環**：靜態 PDF、可任意截圖條碼或無條件自由轉贈機制，讓門票可脫離官方帳本進行場外加價交易。
3. **無官方原價退出管道**：合法購票者因故無法入場時，若缺乏低摩擦的官方退換管道，被迫流向黑市或第三方平台。
4. **經濟誘因錯位**：傳統票務平台本身從二級溢價抽成，缺乏根除黃牛的商業動機。

### 3. 解法（Solution）
建構一套**閉環式開源票務與原價交換引擎（Closed-Loop Fair Ticketing & Face-Value Exchange Engine）**，將「一級公平分配（實名抽籤）」、「二級原價交換池（匿名候補自動撮合 + 退款重發金流）」與「可撤銷防偽入場憑證（延遲顯示 + 動態簽章驗票）」整合於同一不可篡改帳本中，從經濟誘因與技術邊界雙重切斷黃牛套利空間。

### 4. 風險（Risks）
1. **純二級獨立平台無法生存**：若未掌控一級發票與條碼作廢權，平台無法保證票券真偽且易陷入託管現金流危機（參見 2024 年 Lyte 倒閉案例）。
2. **單靠技術防偽無法根除黃牛**：動態 QR 仍可能遭到密鑰擷取（如 SecureMyPass）或整組帳號租借繞過，必須結合「實名驗證 + 匿名撮合 + 延遲開票 + 經濟成本懲罰」。
3. **跨司法管轄區法規衝突**：美國部分州法禁止限制門票自由轉讓，系統規則必須設計為可依活動區域動態切換的策略引擎，不可寫死單一限制。

---

## 二、產業標竿與既有開源生態調研

### 1. 商業與實務標竿拆解

| 平台 / 案例 | 核心反黃牛機制 | 商業模式與成效 | 關鍵借鏡與失效教訓 |
| :--- | :--- | :--- | :--- |
| **Savannah Bananas（Fans First Tickets）** | 實名註冊（手機 OTP + 可疑帳號身分證件/生物辨識 KYC）、抽籤售票、限購 5 張、賽前 10 至 14 天開放原價市集、鎖死原價且雙邊零手續費。 | 上線前 5 個月售出 89,000 張二手票，球迷花費 393 萬美元（對比傳統二級估算 1,763 萬美元），進場率達 91%；球團以零抽成換取周邊年營收 5,000 萬美元與第一方名單。 | **成功關鍵**：球團直接掌控一級發票與轉讓時間窗，並將吸收的金流成本視為獲客與留存投資。 |
| **DICE** | 純行動 App 閉環、帳號綁定手機號碼與裝置、動態動畫與延遲啟用 QR、售罄後啟動 FIFO 候補名單（Waitlist），退票即收回憑證並自動原價退款重發。 | 成為獨立音樂與現場演出領域最具代表性的反黃牛閉環模型。 | **局限與繞過**：部分高需求演出完全關閉轉贈後，催生黑市「帳號出租（Account Rental）」；純原生 App 門檻高，不適合無專屬 App 的中小型主辦方。 |
| **Ticketmaster Face Value Exchange & SafeTix** | 每 15 秒更新的 TOTP 動態條碼（SafeTix）+ 官方原價交換。 | 藝人可選用原價交換，但受限於美國多州法規必須在 NY、CO、IL、VA、CT、UT 開放外部轉讓。 | **技術破口**：安全研究團隊 Conduition 逆向證實，瀏覽器端可直接攔截 TOTP 靜態密鑰，衍生出 `SecureMyPass` 等代管動態條碼網頁供黃牛繞過禁止轉讓限制。 |
| **Lyte（2024 年 9 月倒閉）** | 第三方官方授權原價交換與預訂系統，協助音樂節做候補媒合。 | 2024 年 9 月突發性無預警停業與裁員，拖欠 Lost Lands 等主辦方數十萬美元票款並引發訴訟。 | **致命教訓**：第三方交換平台缺乏一級獨占權、低毛利難以承擔營運成本，且**平台代收代付託管大額資金（Escrow）**在資金鏈緊繃時具毀滅性系統風險。 |

### 2. 既有開源票務系統盤點

| 專案名稱 | 技術棧 | 授權條款 | 原價二手交換現況 | 生態缺口分析 |
| :--- | :--- | :--- | :--- | :--- |
| **pretix** (`pretix/pretix`) | Python / Django | AGPLv3 + 商業條款 | 內建候補名單（針對未付款過期或人工取消訂單發放一次性 Voucher）；完整互換需依賴社群外掛（如 `pretix-swap`）。 | 設計重心為研討會與一般活動；缺乏原生原價二級交換池、抽籤反機器人流程、自動化退款重發金流與防密鑰擷取驗票標準。 |
| **Hi.Events** (`HiEventsDev/Hi.Events`) | PHP (Laravel) / React | AGPLv3 + 品牌保留條款 | 主打 Eventbrite 開源替代，直接對接主辦方 Stripe 帳號；無原生原價二級交換與自動候補媒合。 | 偏向基礎售票管理，無針對黃牛攻防設計的策略引擎與票券帳本狀態機。 |
| **alf.io** (`alfio-event/alf.io`) | Java (Spring Boot) / PostgreSQL | GPLv3 | 具備隱私導向設計與取消自動遞補候補名單；所有重分配由主辦方中央控管。 | 偏向技術研討會場景，缺乏高並發搶票/抽籤模組與現代化二級原價交換體驗。 |

### 3. 開源市場差異化定位結論
既有開源專案皆呈現兩大缺口：
1. **功能缺口**：缺乏專為高需求賽事、演唱會與現場活動設計的「**抽籤分配 + 零託管原價交換池 + 可撤銷票券帳本 + 反黃牛策略引擎**」一體化方案。
2. **授權與架構缺口**：三大主流開源系統皆採強傳染性 Copyleft（AGPLv3 / GPLv3）且屬單體應用，球團或主辦方若欲整合進自有會員 App 或品牌網站，面臨授權合規與架構耦合障礙。本專案若採 **MIT 或 Apache-2.0 授權**（待確認）並採 **API-First 模組化架構**，可填補明確的生態空白。

---

## 三、深度攻防威脅模型與主動除錯

在設計系統前，必須先針對已知的黃牛攻擊手段與平台失效模式進行壓力測試，避免陷入「紙上反黃牛」的邏輯破綻。

| 攻擊 / 風險類別 | 黃牛實務繞過手法 | 傳統錯誤防禦（會失效） | 本系統防禦架構設計 |
| :--- | :--- | :--- | :--- |
| **1. 一級搶票機器人** | 毫秒級搶購腳本、分散式住宅代理（Residential Proxy）、自動化打碼。 | 單純依賴驗證碼（CAPTCHA）與 IP 限流（無法阻擋住宅代理與打碼農場）。 | **全面以「驗證抽籤制（Verified Lottery）」取代先搶先贏**：開放 24 至 72 小時登記窗口，速度歸零優勢；登記階段結合手機門號電信類型檢查（封鎖 VoIP 虛擬門號）與防女巫攻擊（Sybil Resistance）去重。 |
| **2. 二級交換池機器人秒搶** | 監控官方原價轉售列表 API，在粉絲上架後 50 毫秒內用腳本買走再轉賣黑市。 | 開放公開的「原價二手票逛街列表」採先搶先贏結帳。 | **匿名候補優先撮合（Waitlist-First Auto-Match）**：賣家退回票池的門票不進入公開列表，直接依 FIFO 或批次抽籤分配給已通過實名驗證的候補名單（支援預授權 `SetupIntent` 自動扣款成交）。 |
| **3. 動態條碼密鑰擷取（SecureMyPass 攻擊）** | 從網頁或 App API 攔截靜態 TOTP Secret，架設第三方代管網頁生成同步動態條碼賣給 StubHub 買家。 | 直接下發長期有效的靜態 TOTP Secret 給前端瀏覽器。 | **多層防護**：(A) **延遲揭露（Delayed Reveal）**：開演前 2 至 4 小時才解鎖票券憑證，摧毀長週期黑市交付；(B) **短效伺服器簽發 Token（線上）+ 裝置綁定金鑰（離線）**：Web 端僅下發短週期（如 5 分鐘效期）Ed25519 簽章 Token，避免永久密鑰外洩；(C) 進階原生 App 模式使用硬體安全晶片（Secure Enclave / StrongBox）簽署。 |
| **4. 場外加價 + 官方免費轉贈** | 在 StubHub 收取 500 美元，再透過官方「免費轉贈朋友」功能將票輸入買家 Email。 | 無條件開放任意 Email 轉贈，且無上限與時間鎖。 | **策略引擎分級控管**：高需求場次預設「關閉自由轉贈，僅允許進原價交換池」；若主辦方因家庭同行需求開放轉贈，強制執行「同筆訂單須同行入場」或「開演前 48 小時才解鎖且限轉 1 次（Max 1-Hop）並實名登記受讓人」。 |
| **5. 拋棄式帳號交易（Burner Account Rental）** | 用假資料註冊一次性帳號搶票，直接將整個帳號帳密賣給買家登入進場。 | 傳統 Email + 密碼登入，無裝置與真實身分關聯。 | **Passkey（WebAuthn）無密碼登入 + 實名綁定**：提高帳號移交門檻；異常多帳號同裝置/同付款卡指紋自動標記；支援選配式 KYC（如 Stripe Identity / Persona）於高需求活動驗票口隨機抽檢證件，查獲商業帳號出租直接作廢同源所有票券。 |
| **6. 惡意爭議款（Friendly Fraud Chargeback）** | 買家於二級市集買票進場後，向銀行申請信用卡拒付，而賣家款項已退回，造成主辦方雙重損失。 | 成交當下立即無條件退款給賣家，且未啟用 3DS2 驗證與進場存證。 | **強制 3D Secure 2（責任轉移至發卡行）** + 驗票閘口產生含 Ed25519 簽章與時間戳的不可否認入場存證（供 Chargeback 舉證抗辯）+ 可設定高風險交易延遲至開演後 T+24 小時觸發賣家退款。 |

> [!WARNING]
> **工程誠實邊界聲明**：在純瀏覽器（Web）環境下，密碼學無法 100% 阻止惡意持有者透過遠端桌面或直播畫面共享手機螢幕。因此本系統的架構核心並非追求單一「無敵防偽碼」，而是透過**「抽籤消滅搶票優勢 + 匿名候補消滅定向套利 + 實名與延遲開票拉高作弊成本 + 零手續費官方退票消除合法用戶流向黑市的動機」**形成結構性壓制。

---

## 四、金流與法規架構深度設計（核心突破點）

### 1. 金流架構決策：退款重發（Refund-and-Reissue）優於點對點分帳（P2P Marketplace）

大多數開發者直覺會使用 Stripe Connect 建構 P2P 二手市場（買家付款 -> 平台抽成 -> 撥款給賣家），但這在原價票務場景存在四大致命缺陷：
1. **賣家 KYC 摩擦極高**：一般粉絲只想退掉 2 張票，卻得填寫銀行帳戶、稅籍編號（SSN/TIN）與身分認證，導致轉回黑市交易。
2. **稅務申報災難**：P2P 撥款容易觸發美國 IRS 1099-K 等交易所得申報門檻，即便賣家獲利為 0 美元。
3. **金融監管風險**：代收買家資金並轉付第三方賣家，在多國觸及金流託管與第三方支付牌照（Money Transmitter / PayFac）監管紅線。
4. **託管資金池倒閉風險**：平台帳上留存大量未結算客戶款項（Lyte 破產前車之鑑）。

**本系統採用「原子化退款重發引擎（Atomic Refund-and-Reissue）」**：
1. 賣家將票券「交回官方交換池（Return to Pool）」，價格由後端不可變帳本強制鎖定為「原始實付票面金額」，前端不提供價格輸入欄位。
2. 買家從主辦方自有商戶帳號購買重發的新票（全額直接入主辦方商戶帳戶，平台不經手、不託管資金）。
3. 系統於單一資料庫交易內原子化執行：作廢賣家舊憑證 -> 簽發買家新憑證 -> 觸發原交易金流退款（Original Payment Method Refund）退還賣家原刷卡片。

```mermaid
sequenceDiagram
    autonumber
    participant Seller as "原購票者 (Seller)"
    participant Engine as "交換引擎 (Exchange Core)"
    participant Ledger as "不可變票務帳本 (PostgreSQL)"
    participant PSP as "主辦方金流 (Stripe / Adapter)"
    participant Buyer as "候補買家 (Waitlist Buyer)"

    Seller->>Engine: 申請交回原價交換池 (Return Ticket)
    Engine->>Ledger: 鎖定票券狀態為 LISTED_FOR_EXCHANGE (禁止入場/轉贈)
    Engine->>Ledger: 查詢 FIFO / 抽籤候補佇列首位買家
    alt 買家已預授權 SetupIntent (Auto-Buy)
        Engine->>PSP: 發起買家扣款 (原價 + 依策略設定之手續費, 啟用 3DS2)
    else 買家一般候補
        Engine->>Buyer: 發送限時 15 分鐘結帳連結 (原子鎖定票券)
        Buyer->>PSP: 完成付款
    end
    PSP-->>Engine: Webhook 確認付款成功 (payment_intent.succeeded)
    Engine->>Ledger: 單一 Transaction: 作廢舊 TicketCredential + 簽發新 TicketCredential + 寫入審計軌跡
    Engine->>PSP: 檢查原交易天數 (< 170 天) -> 發起原卡全額退款給 Seller
    PSP-->>Seller: 原刷卡帳戶收到原價退款 (無須賣家 KYC / 無 1099-K)
    Engine-->>Buyer: 交付新票券憑證 (依延遲策略解鎖動態 QR)
```

### 2. 金流邊界條件處理（主動除錯）
針對 Stripe 等現代金流之硬性技術限制，必須在架構層預先納入解法：
1. **180 天退款時間窗限制**：
   - **問題**：Stripe 原生信用卡退款上限為交易後 180 天，若大型演出或季票提前半年以上開賣，超過 180 天無法走原卡退款。
   - **解法**：系統於退款模組實作「雙軌結算路由器（Settlement Router）」。原交易未滿 170 天走 Path A（原生原卡退款，零摩擦）；超過 170 天或原卡已停卡時，自動降級為 Path B（主辦方點數錢包退還，或透過可插拔 Payout Adapter 走銀行匯款 / Stripe Connect Express 一次性出金）。
2. **金流手續費不可退還（Non-Refundable Processing Fee）**：
   - **問題**：Stripe 執行退款時**不退還**原始刷卡手續費（美國標準約 2.9% + 0.30 美元），再加上新買家刷卡再次產生 2.9% + 0.30 美元，單次換手實質金流成本約為票價 5.8% + 0.60 美元。
   - **解法**：系統內建三種可由主辦方於每場活動獨立選擇的**費率承擔策略（Fee Absorption Policy）**，並於後台儀表板透明呈現「單場黃牛溢價攔截總額 vs 主辦方實質吸收金流成本」：
     - `ORGANIZER_ABSORBS`（Savannah Bananas 模式）：買賣雙方皆為 0 手續費，主辦方全額吸收雙邊金流成本。
     - `AT_COST_PASSTHROUGH`（零利潤透明模式）：由新買家透明承擔實際金流處理成本（嚴格等於 PSP 實收費率，平台利潤為 0），賣家拿回 100% 原價。
     - `SPLIT_AT_COST`（成本共攤模式）：由賣家退票手續費扣除原筆金流費，買家承擔新筆金流費。

### 3. 跨區法規合規策略引擎（Jurisdiction-Aware Policy Engine）
實調發現美國與亞歐法規方向存在根本衝突：
1. **美國 6 州保障轉讓權（NY、CO、IL、VA、CT、UT）**：州法禁止場館或平台全面禁止門票轉讓，或因門票於第三方轉售而片面作廢入場資格。在這些州強制鎖死非官方轉讓會直接觸法。
2. **台灣（文創法 §10-1）、歐盟部分國家、英國與澳洲**：法律明確打擊高於票面價轉售黃牛，支持實名制與官方原價退換機制。

**架構對策**：每個 `Event` 必備結構化 `PolicyConfig`（JSONB + Schema 嚴格校驗），提供區域合規範本：
- `transfer_mode`：`DISABLED` | `EXCHANGE_POOL_ONLY` | `DIRECT_TRANSFER_ALLOWED`（美國 6 州合規模式，提供官方零手續費交換作為最優體驗誘因，但不違法封鎖法定轉讓權）。
- `resale_price_cap_bps`：轉售價格上限（基點表示，`10000` 代表嚴格 100% 原價，絕不可高於原價）。
- `identity_verification_level`：`EMAIL_ONLY` | `SMS_CARRIER_VERIFIED` | `GOV_ID_KYC`。
- `max_tickets_per_identity`：單一實名身分每場購買與持有上限（如 4 或 5 張）。
- `credential_reveal_hours_before_start`：入場憑證延遲顯示小時數（如開演前 4 小時）。
- `exchange_open_days_before_start` / `exchange_close_minutes_after_start`：交換池開關時間窗。

---

## 五、系統架構與核心資料模型設計

### 1. 整體模組化架構（Modular Monolith + Pluggable Adapters）
為確保開源專案「容易單機 Docker Compose 一鍵自架」，同時具備高並發擴展能力，初期採用**模組化單體（Modular Monolith）+ 清晰六角架構介面（Hexagonal Adapters）**，避免過早引入微服務運維複雜度：

```mermaid
flowchart TD
    subgraph Clients["前端與終端層"]
        WebApp["粉絲購票與原價交換 Web/PWA"]
        AdminUI["主辦方管理與反黃牛數據儀表板"]
        GateScanner["場館離線驗票 Scanner (PWA / Mobile)"]
    end

    subgraph Core["核心服務層 (Modular Monolith API)"]
        Auth["身分與反女巫模組 (Passkey / OTP / KYC)"]
        Policy["法規與反黃牛策略引擎 (Policy Engine)"]
        Lottery["一級抽籤分配引擎 (Lottery & Allocation)"]
        Exchange["二級原價交換與候補撮合引擎 (Waitlist & Matching)"]
        Ledger["不可變票券帳本與狀態機 (Ticket Ledger)"]
        Crypto["憑證簽章與撤銷模組 (Ed25519 + Short-TTL QR)"]
    end

    subgraph Infra["基礎設施與可插拔介面 (Adapters)"]
        PG[("PostgreSQL (ACID / Row Locking / Audit Log)")]
        Redis[("Redis (Queue / Rate Limit / Lock / Cache)")]
        PSP["金流介面 (Stripe / 台灣金流 / Mock Adapter)"]
        KYC["身分驗證介面 (Twilio Lookup / Stripe Identity / Persona)"]
        ExtIssuer["外部售票系統橋接介面 (Optional Webhook/API Adapter)"]
    end

    WebApp --> Core
    AdminUI --> Core
    GateScanner --> Crypto
    Auth --> KYC
    Lottery --> Ledger
    Exchange --> Ledger
    Exchange --> PSP
    Ledger --> PG
    Exchange --> Redis
    Lottery --> Redis
    Ledger -.-> ExtIssuer
```

### 2. 票券核心生命週期狀態機（Ticket State Machine）

票券狀態轉換嚴格受控於單一帳本，任何狀態變更皆須寫入不可篡改的 `ticket_audit_events` 稽核日誌：

```mermaid
stateDiagram-v2
    [*] --> RESERVED : 一級抽籤中籤鎖定
    RESERVED --> ACTIVE : 付款成功簽發憑證
    RESERVED --> EXPIRED : 逾時未付款釋放庫存
    ACTIVE --> LISTED_IN_POOL : 持有者提交原價交換池 (舊憑證立即失效)
    LISTED_IN_POOL --> ACTIVE : 成交前賣家主動撤回 (重發新憑證版本)
    LISTED_IN_POOL --> MATCHING_LOCKED : 鎖定給候補買家結帳 (15分鐘 TTL 或 Auto-Buy)
    MATCHING_LOCKED --> LISTED_IN_POOL : 買家逾時或付款失敗釋放回池
    MATCHING_LOCKED --> TRANSFERRED_OUT : 買家付款成功 + 舊票永久作廢 + 觸發賣家退款
    ACTIVE --> TRANSFER_PENDING : 政策允許之直接轉贈 (限時 48h 領取)
    TRANSFER_PENDING --> ACTIVE : 逾時未領退回原持有者
    TRANSFER_PENDING --> TRANSFERRED_OUT : 受讓人驗證領取 + 簽發新票
    ACTIVE --> CHECKED_IN : 驗票口離線/線上核銷入場 (不可逆)
    ACTIVE --> REVOKED : 反黃牛風控判定違規作廢或活動取消退款
    TRANSFERRED_OUT --> [*] : 同時原子化生成買家名下新 Ticket (ACTIVE)
    CHECKED_IN --> [*]
    REVOKED --> [*]
```

### 3. 核心資料表設計（PostgreSQL Schema 摘要）
1. `identities`：統一實名主體（去重後之電信門號雜湊、KYC 驗證等級、WebAuthn Passkeys、風控風險分數與停權狀態）。**隱私原則**：原始證件資料絕不落盤本地資料庫，僅保存第三方 KYC 驗證回傳之 `provider_verification_id` 與不可逆雜湊指紋（`identity_dedup_hash`）用於執行限購與防重複抽籤。
2. `events` & `ticket_tiers`：活動場次、分區定價、原始票面金額（以最小貨幣單位整數 `face_value_cents` 儲存，嚴禁浮點數）與 `policy_config`。
3. `lottery_entries`：抽籤登記紀錄（含 `UNIQUE (event_id, identity_id)` 資料庫層級唯一約束，杜絕重複報名），搭配可公開驗證之隨機種子（Commit-Reveal Hash）確保抽籤公平可稽核。
4. `tickets`：不可變所有權紀錄，包含 `ticket_id`、`event_id`、`tier_id`、`owner_identity_id`、`original_order_id`、`face_value_cents`、`status`、`credential_version`（每次撤回或重發遞增）、`parent_ticket_id`（串聯完整流轉譜系）。
5. `exchange_listings`：上架交換池之票券紀錄，價格欄位由資料庫 Trigger / Foreign Key 強制等於 `tickets.face_value_cents`。
6. `waitlist_entries`：候補名單（含 FIFO 序號、欲購張數、目標票區、選配 `setup_intent_id` 預授權憑證、狀態 `WAITING` / `OFFERED` / `FULFILLED` / `EXPIRED`）。
7. `gate_checkins`：驗票紀錄（含閘口裝置 ID、掃描時間戳、離線批次同步標記、防止重複入場之 `UNIQUE (ticket_id)` 約束）。
8. `ticket_audit_events`：唯讀附加（Append-Only）事件帳本，完整記錄每一次轉移、退款、撤銷與風險處置。

### 4. 離線抗斷網與防偽驗票協議（Open FairPass Protocol）
針對場館高人流下行動網路擁塞問題，設計開放標準驗票規範：
1. **發票階段**：系統為每個活動生成獨立 Ed25519 金鑰對（私鑰存於後端 KMS/Vault，公鑰同步至場館驗票機）。
2. **延遲揭露**：開演前 N 小時（依策略設定），持有者透過已驗證裝置向後端請求入場憑證；後端回傳由 Ed25519 簽署之緊湊二進位載荷（CBOR + Base45 編碼，包含 `ticket_id`、`credential_version`、`owner_hash`、`expires_at`、以及設備綁定短週期動態碼）。
3. **離線驗票與同步**：
   - 場館驗票機於開演前下載「活動 Ed25519 公鑰 + 已作廢 `ticket_id / credential_version` 撤銷清單（CRL / Bloom Filter）」並定時增量同步。
   - 斷網狀態下仍可在 10 毫秒內完成簽章校驗與本地重複掃描攔截；多閘口間透過場館區網（LAN）輕量同步器或行動網路恢復後即時同步已核銷名單。

---

## 六、開源分階段開發路線圖（Phased Roadmap）

以下先基於「假設：採用 TypeScript 全端（Next.js + Fastify/Hono + PostgreSQL + Redis + Drizzle ORM）並以 Stripe 作為首個金流 Adapter」規劃里程碑，待技術棧確認後將產出檔案級 TDD 任務清單。

### Phase 1：Core Fair Exchange MVP（核心閉環最小可行系統）
1. **專案骨架與開發環境**：Monorepo（API + Web + Shared Crypto/Policy SDK）、Docker Compose（PostgreSQL + Redis + Mailpit）、CI 測試管線。
2. **不可變票券帳本與狀態機**：實作 `tickets`、`orders`、`ticket_audit_events` 與資料庫級併發鎖定（`SELECT FOR UPDATE SKIP LOCKED`），確保零超賣、零重複成交。
3. **反黃牛策略引擎（Policy Engine）**：內建 `STRICT_FACE_VALUE`（台灣/歐盟/Savannah Bananas 模式）與 `US_TRANSFER_COMPLIANT`（美國 6 州合規模式）範本。
4. **一級 Verified Lottery 抽籤模組**：無密碼登入（Email OTP + Passkey 基礎）+ 限購張數約束 + 可驗證隨機抽籤開獎腳本。
5. **二級原價交換池 + FIFO 候補撮合 + Atomic Refund-and-Reissue**：
   - 賣家一鍵交回交換池、成交前撤回。
   - 候補買家限時結帳與預授權 Auto-Buy（Stripe `PaymentIntent` + `SetupIntent` + 自動原卡退款）。
   - 三種手續費吸收政策（主辦方全額吸收 / 零利潤實報實銷 / 共攤）與 180 天退款保護機制。
6. **主辦方反黃牛成效儀表板**：即時統計原價成交張數、為粉絲省下預估黃牛溢價、實際進場率、金流吸收成本明細。

### Phase 2：防偽驗票與進階反黃牛強化
1. **Open FairPass 離線動態驗票 PWA**：實作 Ed25519 簽章 + 延遲揭露憑證 + 支援離線撤銷清單同步之場館掃描器。
2. **電信與 KYC 插件化介接**：實作 Twilio Lookup（封鎖虛擬 VoIP 門號）與 Stripe Identity / Persona KYC Adapter，以及多帳號風險偵測（同卡號指紋、異常換手頻率告警）。
3. **合規轉讓模式**：實作受控的「限時 48 小時精準 Email 領取」與「Max 1-Hop」轉贈流程。

### Phase 3：生態系開放與外部系統橋接
1. **External Ticketer Adapter SDK**：提供標準 Webhook / REST 介面規範，讓既有售票系統（如 pretix、Hi.Events 或球團自研系統）可外掛本專案的原價交換引擎。
2. **多區金流 Adapter**：擴充亞洲與歐洲本地金流（如台灣藍新/綠界/TapPay、歐洲 SEPA / Adyen）。
3. **一鍵部署與開源社群治理**：Helm Chart / Railway / Fly.io 部署範本、完整 OpenAPI 文件、安全回報政策（SECURITY.md）與貢獻指南。

---

## 七、開發前須確認之關鍵決策（資訊缺口）

為確保後續進入 TDD 實作計畫前不產生架構返工，請針對以下 5 項核心決策給出明確方向：

1. **產品定位與邊界**：
   - **選項 A（建議）**：端到端開源系統（包含一級抽籤售票 + 二級原價交換 + 驗票），同時於架構上預留 External Issuer Adapter 介面。
   - **選項 B**：純外掛式二級交換引擎（僅對接既有系統如 pretix，不處理一級發票）。
2. **技術棧（Tech Stack）**：
   - **選項 A（建議）**：TypeScript 全端（Next.js + Fastify/Hono + PostgreSQL + Redis + Drizzle ORM），開源社群貢獻門檻最低、前後端共享型別與策略校驗邏輯。
   - **選項 B**：Go 或 Rust 後端 + Next.js 前端（極致高並發效能，但開源貢獻者門檻較高）。
   - **選項 C**：Python（FastAPI）+ React/Next.js。
3. **MVP 首發目標市場與金流**：
   - **選項 A（建議）**：架構多區可插拔，MVP 先實作 **Stripe**（完整支援 `SetupIntent` 自動候補扣款與原卡退款 API，且有完善 Sandbox 測試環境）。
   - **選項 B**：MVP 直接針對台灣市場串接本地金流（如綠界 / 藍新 / TapPay）。
4. **開源授權條款（License）**：
   - **選項 A（建議）**：**Apache-2.0** 或 **MIT**（無傳染性，球團與演出主辦方可無顧慮整合至自家系統，與 pretix / Hi.Events 的 AGPLv3 形成明確差異化）。
   - **選項 B**：**AGPLv3**（強制任何修改後提供線上服務者必須開源，防止商業票務巨頭閉源收割）。
5. **MVP 驗票與防偽範圍**：
   - **選項 A（建議）**：MVP 先實作 Web/PWA 動態憑證（Ed25519 簽章 + 延遲顯示 + 離線掃描 PWA），原生行動 App 與 Apple/Google Wallet NFC Pass 列入 Phase 2。
   - **選項 B**：Phase 1 即同步開發 React Native / Flutter 原生行動 App。
