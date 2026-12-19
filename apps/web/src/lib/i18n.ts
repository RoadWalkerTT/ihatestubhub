export type LocaleKey = "en" | "zh-TW" | "fr" | "de" | "ja";

export interface UiStrings {
  label: string;
  intlLocale: string;
  // Top bar & masthead
  liveApiConnected: string;
  liveApiOffline: string;
  sandboxModeBadge: string;
  resetSandboxBtn: string;
  resettingSandbox: string;
  openApiLink: string;
  githubLink: string;
  kickerText: string;
  subtitle: string;
  // Identity bar
  actingIdentity: string;
  quickPersonaHint: string;
  registerBtn: string;
  closeBtn: string;
  gdprEraseBtn: string;
  creditLabel: string;
  kycLabel: string;
  registerNamePlaceholder: string;
  registerEmailPlaceholder: string;
  registerPhonePlaceholder: string;
  registerGovPlaceholder: string;
  registerSubmitBtn: string;
  // Guided interactive demo missions
  missionHeading: string;
  missionSubheading: string;
  mission1Title: string;
  mission1Desc: string;
  mission2Title: string;
  mission2Desc: string;
  mission3Title: string;
  mission3Desc: string;
  mission4Title: string;
  mission4Desc: string;
  missionDoneBadge: string;
  // Event tour strip
  globalTourLabel: string;
  faceValueFrom: string;
  scalperEst: string;
  statutoryNoticePrefix: string;
  // Tabs
  tabExchange: string;
  tabLottery: string;
  tabGate: string;
  tabTelemetry: string;
  // Exchange tab
  myTicketsTitle: string;
  myTicketsDesc: string;
  emptyTicketsNotice: string;
  incomingTransfersTitle: string;
  fromLabel: string;
  acceptTransferBtn: string;
  faceValueLockedLabel: string;
  transfersCountLabel: string;
  reissuedBadge: string;
  askingPriceLabel: string;
  returnToPoolBtn: string;
  simulateScalperBtn: string;
  scalperBlockedStamp: string;
  controlledTransferBtn: string;
  transferEmailPlaceholder: string;
  withdrawListingBtn: string;
  directTransferBlockedHint: string;
  poolLedgerTitle: string;
  poolLedgerEmpty: string;
  sellerLabel: string;
  settlementLabel: string;
  waitlistTitle: string;
  waitlistDesc: string;
  autoBuyLabel: string;
  joinWaitlistBtn: string;
  breakdownTitle: string;
  faceValueLine: string;
  buyerPaysLine: string;
  sellerReceivesLine: string;
  organizerSubsidyLine: string;
  platformProfitLine: string;
  fifoQueueTitle: string;
  fifoQueueEmpty: string;
  claimManualOfferBtn: string;
  // Lottery tab
  lotteryTitle: string;
  lotteryDesc: string;
  lotteryStatusLabel: string;
  commitmentHashLabel: string;
  revealedSeedLabel: string;
  lotteryQtyLabel: string;
  lotteryMaxLabel: string;
  submitLotteryEntryBtn: string;
  beaconPlaceholder: string;
  runAdminDrawBtn: string;
  lotteryDrawnNote: string;
  auditDrawBtn: string;
  auditPassedPrefix: string;
  auditFailedPrefix: string;
  lotteryRosterTitle: string;
  lotteryRosterEmpty: string;
  requestedAllocatedLabel: string;
  claimWinBtn: string;
  // Gate tab
  gateWalletTitle: string;
  gateWalletDescPrefix: string;
  gateWalletDescMid: string;
  gateWalletDescSuffix: string;
  bypassDelayLabel: string;
  noActiveTicketsForGate: string;
  issueQrBtn: string;
  passCardHeader: string;
  passTtlRemaining: string;
  passExpired: string;
  compactTokenLabel: string;
  gateScannerTitle: string;
  gateScannerDesc: string;
  pubkeyLabel: string;
  crlRevokedLabel: string;
  checkedInLabel: string;
  localQueueLabel: string;
  scannerPlaceholder: string;
  startCameraBtn: string;
  stopCameraBtn: string;
  offlineVerifyBtn: string;
  queueOfflineBtn: string;
  onlineCheckInBtn: string;
  syncQueueBtnPrefix: string;
  syncQueueBtnSuffix: string;
  offlineVerifiedStamp: string;
  offlineRejectedStamp: string;
  gateReceiptTitle: string;
  // Telemetry tab
  statFanSavings: string;
  statResales: string;
  statSubsidy: string;
  statAttendanceProfit: string;
  opsWorkersTitle: string;
  opsWorkersDesc: string;
  expireOffersBtn: string;
  releaseSettlementsBtn: string;
  auditTrailTitle: string;
  auditTrailDesc: string;
  policySnapshotTitle: string;
  policySnapshotDescPrefix: string;
  viewRawJsonLabel: string;
  policyTransferMode: string;
  policyPriceCap: string;
  policyFeeModel: string;
  policyKycLevel: string;
  policyRefundWindow: string;
  policyDelayedReveal: string;
  policyGdpr: string;
  policyPsd2: string;
  enabledText: string;
  disabledText: string;
  // Action feedback messages
  msgSessionSwitched: string;
  msgSandboxReset: string;
  msgFanRegistered: string;
  msgListedMatched: string;
  msgListedOpen: string;
  msgListingWithdrawn: string;
  msgTransferInitiated: string;
  msgTransferAccepted: string;
  msgWaitlistMatched: string;
  msgWaitlistQueued: string;
  msgWaitlistClaimed: string;
  msgLotteryEntered: string;
  msgLotteryDrawn: string;
  msgLotteryClaimed: string;
  msgFairPassIssued: string;
  msgOfflineQueued: string;
  msgOfflineSynced: string;
  msgGateAdmitted: string;
  msgWorkersExpired: string;
  msgWorkersReleased: string;
  msgCameraUnsupported: string;
  msgCameraNoDetector: string;
  msgCameraScanned: string;
  msgApiUnreachable: string;
}

export const LOCALES: Record<LocaleKey, UiStrings> = {
  en: {
    label: "EN",
    intlLocale: "en-US",
    liveApiConnected: "LIVE API",
    liveApiOffline: "API OFFLINE",
    sandboxModeBadge: "INTERACTIVE SANDBOX",
    resetSandboxBtn: "Reset Sandbox",
    resettingSandbox: "Resetting...",
    openApiLink: "OpenAPI 3.1",
    githubLink: "GitHub",
    kickerText: "APACHE-2.0 // GLOBAL FAIR-VALUE BOX OFFICE ENGINE (US · EU · UK · TW · JP)",
    subtitle:
      "Closed-loop anti-scalping ticketing infrastructure: verifiable Commit-Reveal lottery, zero-escrow atomic Refund-and-Reissue face-value exchange, GDPR Art. 17 erasure, and Open FairPass Ed25519 offline gate verification.",
    actingIdentity: "Authenticated Session (Real OTP RBAC)",
    quickPersonaHint: "Click any role to run real OTP challenge + verify against the live API:",
    registerBtn: "+ Register Fan",
    closeBtn: "Close",
    gdprEraseBtn: "GDPR Art. 17 Erase",
    creditLabel: "CREDIT",
    kycLabel: "KYC",
    registerNamePlaceholder: "Full name (e.g. Alex Rivera)",
    registerEmailPlaceholder: "Email address",
    registerPhonePlaceholder: "E.164 Phone (try +1555... to test VoIP block)",
    registerGovPlaceholder: "Optional Gov ID Token (blank = SMS carrier KYC)",
    registerSubmitBtn: "Verify Carrier & Mint Real OTP Session",
    missionHeading: "Live Demo Playbook",
    missionSubheading: "Test 4 real backend anti-scalping guarantees against the live API:",
    mission1Title: "1. Block Scalper Markup",
    mission1Desc: "Click +250% Scalper Test on any stub to trigger backend 100% cap rejection.",
    mission2Title: "2. Face-Value Reissue",
    mission2Desc: "Return a ticket at 100% face value to trigger atomic Refund-and-Reissue.",
    mission3Title: "3. Audit Lottery SHA-256",
    mission3Desc: "Verify the Savannah Commit-Reveal draw locally in your browser.",
    mission4Title: "4. FairPass Offline Gate",
    mission4Desc: "Issue a short-TTL Ed25519 QR pass and verify it offline at the venue gate.",
    missionDoneBadge: "VERIFIED",
    globalTourLabel: "Global Compliance Scenarios (6 Jurisdictions · 5 Currencies)",
    faceValueFrom: "Face Value",
    scalperEst: "Scalper Est.",
    statutoryNoticePrefix: "STATUTORY NOTICE",
    tabExchange: "01 / Fair Exchange",
    tabLottery: "02 / Verified Lottery",
    tabGate: "03 / FairPass Gate",
    tabTelemetry: "04 / Telemetry & Law",
    myTicketsTitle: "My Box-Office Stubs & Face-Value Pool",
    myTicketsDesc:
      "Ownership is enforced by HttpOnly OTP session. Asking price is mathematically locked at <= 100% original face value.",
    emptyTicketsNotice:
      "No tickets held by the active persona for this event. Switch persona above, join the FIFO waitlist on the right, or enter the primary lottery.",
    incomingTransfersTitle: "Incoming Controlled Transfers (Exact Email Verification)",
    fromLabel: "From",
    acceptTransferBtn: "Verify & Claim Transfer",
    faceValueLockedLabel: "FACE VALUE LOCKED",
    transfersCountLabel: "Transfers",
    reissuedBadge: "REISSUED",
    askingPriceLabel: "Ask Price",
    returnToPoolBtn: "Return at Face Value",
    simulateScalperBtn: "Test +250% Scalper",
    scalperBlockedStamp: "SCALPING BLOCKED // HARD CAP 100%",
    controlledTransferBtn: "Controlled Transfer",
    transferEmailPlaceholder: "Recipient email (48h claim)",
    withdrawListingBtn: "Withdraw Listing",
    directTransferBlockedHint:
      "Jurisdiction rule: P2P direct transfers are disabled here to block off-platform cash markups. Select Brooklyn (US-NY) to test state-compliant controlled transfers.",
    poolLedgerTitle: "Official Exchange Pool Ledger",
    poolLedgerEmpty: "No exchange pool transactions recorded for this event yet.",
    sellerLabel: "Seller",
    settlementLabel: "Settlement",
    waitlistTitle: "Anonymous FIFO Waitlist & Auto-Buy",
    waitlistDesc:
      "Returned tickets bypass public FCFS drop pages (defeating bots). Pre-authorized Auto-Buy settles atomically with zero pooled escrow risk.",
    autoBuyLabel: "Enable zero-escrow off-session Auto-Buy (SetupIntent / Token)",
    joinWaitlistBtn: "Join / Upgrade Fair Waitlist",
    breakdownTitle: "All-In Upfront Price Breakdown",
    faceValueLine: "Original Face Value",
    buyerPaysLine: "All-In Buyer Total",
    sellerReceivesLine: "Seller Native Refund",
    organizerSubsidyLine: "Organizer Gateway Cost Absorption",
    platformProfitLine: "Platform Profit Commission",
    fifoQueueTitle: "Live FIFO Waitlist Queue",
    fifoQueueEmpty: "Waitlist queue is currently empty.",
    claimManualOfferBtn: "Complete Face-Value Checkout",
    lotteryTitle: "Primary Verified Lottery (Commit-Reveal Draw)",
    lotteryDesc:
      "Executing a draw is RBAC-protected for ORGANIZER_ADMIN only. Attempting as FAN returns HTTP 403.",
    lotteryStatusLabel: "LOTTERY STATUS",
    commitmentHashLabel: "COMMITMENT SHA-256",
    revealedSeedLabel: "REVEALED SEED",
    lotteryQtyLabel: "Quantity",
    lotteryMaxLabel: "Max",
    submitLotteryEntryBtn: "Submit Verified Entry",
    beaconPlaceholder: "Public randomness beacon (e.g. drand round)",
    runAdminDrawBtn: "Execute Commit-Reveal Draw (Admin)",
    lotteryDrawnNote:
      "Draw completed deterministically. Unallocated fans were automatically placed in the anonymous FIFO waitlist.",
    auditDrawBtn: "Verify Commit-Reveal Fairness in Browser (SHA-256)",
    auditPassedPrefix: "AUDIT PASSED // SHA-256(revealedSeed) matches pre-draw commitment",
    auditFailedPrefix: "AUDIT FAILED // Commitment hash mismatch detected",
    lotteryRosterTitle: "Registered Entries & Draw Allocations",
    lotteryRosterEmpty: "No lottery entries yet. Submit entries as Fans and draw as Organizer Admin.",
    requestedAllocatedLabel: "Req / Alloc",
    claimWinBtn: "Pay & Claim Tickets",
    gateWalletTitle: "Open FairPass Stadium Wallet",
    gateWalletDescPrefix: "Unlocks",
    gateWalletDescMid: "hours before showtime. Issues signed Ed25519 tokens valid for",
    gateWalletDescSuffix: "seconds.",
    bypassDelayLabel: "Demo override: bypass delayed reveal countdown (uncheck to test early-unlock rejection)",
    noActiveTicketsForGate: "No ACTIVE tickets for the current persona on this event. Switch to a Fan holding an active stub.",
    issueQrBtn: "Issue Live FairPass QR",
    passCardHeader: "OPEN FAIRPASS // ED25519 DYNAMIC STADIUM PASS",
    passTtlRemaining: "TOKEN TTL",
    passExpired: "EXPIRED — RE-ISSUE REQUIRED",
    compactTokenLabel: "Signed Payload (Compact FP1 Token)",
    gateScannerTitle: "Offline Venue Gate Scanner (Ed25519 + CRL)",
    gateScannerDesc:
      "Offline cryptographic verification runs with zero network. Committing final admission requires GATE_STAFF or ORGANIZER_ADMIN role.",
    pubkeyLabel: "EVENT ED25519 PUBKEY",
    crlRevokedLabel: "CRL REVOKED",
    checkedInLabel: "CHECKED IN",
    localQueueLabel: "OFFLINE QUEUE",
    scannerPlaceholder: "Paste FP1.<payload>.<signature> token or start camera scan below",
    startCameraBtn: "Start Camera Scan",
    stopCameraBtn: "Stop Camera",
    offlineVerifyBtn: "1. Offline Ed25519 Verify",
    queueOfflineBtn: "Queue Offline Scan",
    onlineCheckInBtn: "2. Commit Check-In (Staff)",
    syncQueueBtnPrefix: "Sync",
    syncQueueBtnSuffix: "Queued Offline Scans to Backend",
    offlineVerifiedStamp: "ADMIT ELIGIBLE // SIGNATURE, TTL & CRL VERIFIED OFFLINE",
    offlineRejectedStamp: "GATE DENIED",
    gateReceiptTitle: "Non-Repudiable Gate Admission Receipt (Chargeback Defense)",
    statFanSavings: "Est. Fan Savings vs Scalpers",
    statResales: "Face-Value Resales",
    statSubsidy: "Organizer Gateway Subsidy",
    statAttendanceProfit: "Attendance / Platform Fee",
    opsWorkersTitle: "Organizer Background Workers (RBAC)",
    opsWorkersDesc:
      "Automatic 30s maintenance worker runs in the API; ORGANIZER_ADMIN can also trigger stale-offer recycling and deferred payouts manually.",
    expireOffersBtn: "Recycle Expired 15m Holds",
    releaseSettlementsBtn: "Release Due Deferred Refunds",
    auditTrailTitle: "Immutable Audit Ledger (Append-Only)",
    auditTrailDesc:
      "Every primary issuance, face-value listing, CRL revocation, atomic reissue, dispute freeze, and gate scan is permanently recorded.",
    policySnapshotTitle: "Jurisdiction Compliance & Anti-Scalping Rules",
    policySnapshotDescPrefix: "Active legal profile for",
    viewRawJsonLabel: "Inspect Raw Policy JSON",
    policyTransferMode: "Transfer Mode",
    policyPriceCap: "Resale Price Cap",
    policyFeeModel: "Gateway Fee Model",
    policyKycLevel: "Identity Verification",
    policyRefundWindow: "Native Refund Cutoff",
    policyDelayedReveal: "Delayed QR Reveal",
    policyGdpr: "GDPR Art. 17 Erasure",
    policyPsd2: "PSD2 / Strong Customer Auth",
    enabledText: "ENABLED",
    disabledText: "OFF",
    msgSessionSwitched: "Authenticated real OTP session",
    msgSandboxReset: "Demo sandbox reset to clean 6-country seeded state",
    msgFanRegistered: "Registered verified fan and minted OTP session",
    msgListedMatched: "Atomic Refund-and-Reissue completed",
    msgListedOpen: "Ticket listed at face value and previous credential revoked",
    msgListingWithdrawn: "Listing withdrawn and credential version rotated",
    msgTransferInitiated: "Controlled transfer initiated (48h exact-email claim)",
    msgTransferAccepted: "Controlled transfer accepted; old stub revoked and new ticket issued",
    msgWaitlistMatched: "Waitlist matched immediately at face value",
    msgWaitlistQueued: "Joined anonymous FIFO waitlist",
    msgWaitlistClaimed: "Completed manual waitlist checkout and ticket reissue",
    msgLotteryEntered: "Submitted verified lottery entry",
    msgLotteryDrawn: "Commit-Reveal lottery draw completed",
    msgLotteryClaimed: "Claimed winning lottery tickets at face value",
    msgFairPassIssued: "Issued short-TTL Ed25519 FairPass credential",
    msgOfflineQueued: "Queued offline gate scan for batch reconciliation",
    msgOfflineSynced: "Offline gate batch synchronized",
    msgGateAdmitted: "Gate check-in committed and admitted",
    msgWorkersExpired: "Expired hold recycling finished",
    msgWorkersReleased: "Deferred settlement release finished",
    msgCameraUnsupported: "Camera API unavailable in this browser; paste an FP1 token instead.",
    msgCameraNoDetector: "Camera preview active; browser lacks BarcodeDetector — paste FP1 token manually.",
    msgCameraScanned: "Scanned FairPass QR code from camera.",
    msgApiUnreachable: "Unable to reach backend API"
  },
  "zh-TW": {
    label: "繁中",
    intlLocale: "zh-TW",
    liveApiConnected: "即時後端已連線",
    liveApiOffline: "後端未連線",
    sandboxModeBadge: "互動沙盒模式",
    resetSandboxBtn: "一鍵重置沙盒",
    resettingSandbox: "重置中...",
    openApiLink: "OpenAPI 3.1",
    githubLink: "GitHub",
    kickerText: "APACHE-2.0 // 跨國閉環反黃牛票務引擎 (美 · 歐 · 英 · 台 · 日)",
    subtitle:
      "實戰級開源反黃牛票務系統：可驗證 Commit-Reveal 實名抽籤、零託管原子退款重發原價交換池、GDPR 第 17 條個資抹除與 Open FairPass Ed25519 離線驗票。",
    actingIdentity: "真實 OTP 驗證身分 (RBAC 權限隔離)",
    quickPersonaHint: "點選任一角色立即向後端執行真實 OTP 挑戰與 Session 簽發：",
    registerBtn: "+ 註冊實名",
    closeBtn: "關閉",
    gdprEraseBtn: "GDPR 第 17 條個資抹除",
    creditLabel: "餘額",
    kycLabel: "實名等級",
    registerNamePlaceholder: "顯示名稱（例如：林小明）",
    registerEmailPlaceholder: "電子郵件地址",
    registerPhonePlaceholder: "手機 E.164（輸入 +1555... 可實測 VoIP 虛擬號攔截）",
    registerGovPlaceholder: "選填證件 Token（留空為電信實名門號等級）",
    registerSubmitBtn: "驗證門號並建立真實 OTP Session",
    missionHeading: "Live Demo 實測劇本",
    missionSubheading: "直接對真實後端發起 4 項核心反黃牛驗證：",
    mission1Title: "1. 攔截黃牛加價",
    mission1Desc: "在票根點選「實測 +250% 加價」，觸發後端 100% 票面價硬上限拒絕。",
    mission2Title: "2. 原價原子重發",
    mission2Desc: "交回原價池立即觸發自動候補買家扣款、原票作廢與原卡退款。",
    mission3Title: "3. 驗證抽籤公平性",
    mission3Desc: "在瀏覽器本機重算 Savannah 場次 SHA-256 事前承諾雜湊。",
    mission4Title: "4. 離線 Ed25519 驗票",
    mission4Desc: "簽發短效 FairPass QR 並在閘口零網路驗證防偽簽章與作廢清單。",
    missionDoneBadge: "已驗證",
    globalTourLabel: "全球 6 大法域實戰場景（5 種幣別 · 即時套用當地法規）",
    faceValueFrom: "官方原價",
    scalperEst: "黃牛估價",
    statutoryNoticePrefix: "法定公告",
    tabExchange: "01 / 原價交換池",
    tabLottery: "02 / 實名抽籤",
    tabGate: "03 / 離線驗票閘口",
    tabTelemetry: "04 / 數據與法規",
    myTicketsTitle: "我的實體票根與原價退回交換池",
    myTicketsDesc: "後端以 HttpOnly OTP Session 強制核驗所有權，系統鎖定轉售價不得超過 100% 原始票面價。",
    emptyTicketsNotice: "目前切換的身分在此場次尚未持有票券。請切換上方角色、於右側加入原價候補，或前往實名抽籤分頁領票。",
    incomingTransfersTitle: "待領取之受控轉贈票券（精準 Email 核對）",
    fromLabel: "轉贈來源",
    acceptTransferBtn: "驗證並領取轉贈",
    faceValueLockedLabel: "原價鎖定",
    transfersCountLabel: "已轉手次數",
    reissuedBadge: "原價重發",
    askingPriceLabel: "轉售出價",
    returnToPoolBtn: "原價交回交換池",
    simulateScalperBtn: "實測 +250% 加價",
    scalperBlockedStamp: "加價攔截 // 系統強制鎖定 100% 票面原價",
    controlledTransferBtn: "受控轉贈",
    transferEmailPlaceholder: "受讓人 Email（48 小時領取）",
    withdrawListingBtn: "撤回上架自用",
    directTransferBlockedHint:
      "法域策略提示：本場次關閉場外點對點轉贈以阻斷黃牛私下收款；切換至 Brooklyn (US-NY) 場次可實測州法合規之受控轉贈。",
    poolLedgerTitle: "官方交換池成交與上架紀錄",
    poolLedgerEmpty: "本場次尚未有交換池交易紀錄。",
    sellerLabel: "賣家",
    settlementLabel: "結算路徑",
    waitlistTitle: "匿名 FIFO 候補與零託管自動扣款",
    waitlistDesc: "退回票券不進公開搶票頁以杜絕搶票機器人。啟用預授權自動扣款不託管任何預付款，有票即原子原價成交。",
    autoBuyLabel: "啟用零託管預授權自動原價扣款 (SetupIntent / Token)",
    joinWaitlistBtn: "加入 / 升級官方原價候補",
    breakdownTitle: "全包透明原價交易試算 (All-In Pricing)",
    faceValueLine: "原始票面價",
    buyerPaysLine: "買家全包實付總額",
    sellerReceivesLine: "賣家原卡退款實收",
    organizerSubsidyLine: "主辦方吸收金流成本（雙邊）",
    platformProfitLine: "平台抽成利潤",
    fifoQueueTitle: "即時 FIFO 候補佇列",
    fifoQueueEmpty: "目前候補佇列為空。",
    claimManualOfferBtn: "確認原價結帳",
    lotteryTitle: "一級實名抽籤 (Commit-Reveal Verifiable Draw)",
    lotteryDesc: "開獎動作受 RBAC 保護，僅 ORGANIZER_ADMIN 可執行；以一般粉絲角色點選將被後端以 HTTP 403 拒絕。",
    lotteryStatusLabel: "抽籤狀態",
    commitmentHashLabel: "事前承諾 SHA-256",
    revealedSeedLabel: "開獎揭露種子",
    lotteryQtyLabel: "登記張數",
    lotteryMaxLabel: "上限",
    submitLotteryEntryBtn: "提交實名抽籤登記",
    beaconPlaceholder: "公開隨機信標（例如 drand round）",
    runAdminDrawBtn: "執行 Commit-Reveal 開獎 (Admin)",
    lotteryDrawnNote: "本場次已完成可驗證確定性開獎，未中籤者已自動依順序進入匿名 FIFO 原價候補名單。",
    auditDrawBtn: "在瀏覽器端獨立驗證 Commit-Reveal 公平性 (SHA-256)",
    auditPassedPrefix: "稽核通過 // SHA-256(seed) 與事前承諾雜湊完全一致",
    auditFailedPrefix: "稽核失敗 // 承諾雜湊不符，疑似開獎種子遭竄改",
    lotteryRosterTitle: "登記與中籤名單",
    lotteryRosterEmpty: "尚無登記紀錄，請切換實名粉絲提交登記後，以主辦方管理員執行開獎。",
    requestedAllocatedLabel: "申請 / 獲配",
    claimWinBtn: "原價付款領票",
    gateWalletTitle: "Open FairPass 動態憑證錢包",
    gateWalletDescPrefix: "開演前",
    gateWalletDescMid: "小時自動解鎖，每次簽發短效",
    gateWalletDescSuffix: "秒 Ed25519 數位簽章憑證。",
    bypassDelayLabel: "沙盒測試選項：暫時略過延遲解鎖倒數（取消勾選可實測未開演鎖定拒絕）",
    noActiveTicketsForGate: "目前角色在此場次沒有有效 (ACTIVE) 門票，請切換至持票粉絲。",
    issueQrBtn: "簽發 Live FairPass QR",
    passCardHeader: "OPEN FAIRPASS // ED25519 動態防偽入場憑證",
    passTtlRemaining: "憑證剩餘效期",
    passExpired: "憑證已逾時，請重新簽發",
    compactTokenLabel: "簽章憑證載荷 (Compact FP1 Token)",
    gateScannerTitle: "場館離線驗票閘口 (Ed25519 + CRL)",
    gateScannerDesc: "瀏覽器純離線驗票零網路即可執行；線上正式核銷與批次對帳須切換至 GATE_STAFF 或 ORGANIZER_ADMIN。",
    pubkeyLabel: "場次 ED25519 公鑰",
    crlRevokedLabel: "已作廢憑證 (CRL)",
    checkedInLabel: "已入場核銷",
    localQueueLabel: "本機離線佇列",
    scannerPlaceholder: "貼上 FP1.<payload>.<signature> 憑證，或點選下方啟動相機掃碼",
    startCameraBtn: "啟動鏡頭掃碼",
    stopCameraBtn: "關閉相機",
    offlineVerifyBtn: "1. 瀏覽器離線驗票",
    queueOfflineBtn: "暫存離線佇列",
    onlineCheckInBtn: "2. 線上正式核銷 (Staff)",
    syncQueueBtnPrefix: "上傳",
    syncQueueBtnSuffix: "筆離線驗票紀錄進行跨閘口對帳",
    offlineVerifiedStamp: "允許通行 // 數位簽章、效期與 CRL 作廢清單全數通過",
    offlineRejectedStamp: "閘口拒絕通行",
    gateReceiptTitle: "不可否認入場存證 (Chargeback Defense Receipt)",
    statFanSavings: "為粉絲節省預估黃牛溢價",
    statResales: "原價交換成交張數",
    statSubsidy: "主辦方吸收金流補貼",
    statAttendanceProfit: "實際進場率 / 平台抽成",
    opsWorkersTitle: "主辦方背景排程手動觸發 (RBAC)",
    opsWorkersDesc: "後端內建 30 秒背景排程，ORGANIZER_ADMIN 亦可手動回收逾期 15 分鐘候補保留票並釋放賽後延遲退款。",
    expireOffersBtn: "回收逾期候補保留",
    releaseSettlementsBtn: "釋放到期延遲退款",
    auditTrailTitle: "不可變稽核事件帳本 (Append-Only)",
    auditTrailDesc: "每一次一級發票、原價上架、憑證作廢、退款重發、拒付凍結與閘口入場皆留存不可篡改紀錄。",
    policySnapshotTitle: "法域合規與反黃牛策略矩陣",
    policySnapshotDescPrefix: "現行法規設定檔：",
    viewRawJsonLabel: "檢視原始策略 JSON",
    policyTransferMode: "轉讓模式",
    policyPriceCap: "轉售價硬上限",
    policyFeeModel: "金流手續費負擔",
    policyKycLevel: "實名驗證等級",
    policyRefundWindow: "原卡退款安全窗",
    policyDelayedReveal: "票券延遲解鎖",
    policyGdpr: "GDPR 第 17 條抹除",
    policyPsd2: "PSD2 強驗證 (SCA)",
    enabledText: "啟用",
    disabledText: "停用",
    msgSessionSwitched: "已透過 OTP 簽發真實 Session",
    msgSandboxReset: "沙盒資料庫已重置為 6 國乾淨初始狀態",
    msgFanRegistered: "已建立實名帳號並自動簽發 OTP Session",
    msgListedMatched: "原子退款重發已即時成交",
    msgListedOpen: "票券已原價上架交換池，舊憑證同步作廢",
    msgListingWithdrawn: "已撤回上架並遞增憑證版本",
    msgTransferInitiated: "已發起合規受控轉贈（48 小時精準 Email 領取）",
    msgTransferAccepted: "已領取受控轉贈，舊票作廢並簽發新票",
    msgWaitlistMatched: "候補即時以原價媒合成交",
    msgWaitlistQueued: "已排入匿名 FIFO 原價候補佇列",
    msgWaitlistClaimed: "已完成手動候補結帳與票券重發",
    msgLotteryEntered: "已完成實名抽籤登記",
    msgLotteryDrawn: "可驗證 Commit-Reveal 開獎完成",
    msgLotteryClaimed: "中籤付款領票成功",
    msgFairPassIssued: "已簽發短效 Ed25519 FairPass 憑證",
    msgOfflineQueued: "已暫存離線驗票紀錄，待網路恢復批次對帳",
    msgOfflineSynced: "離線批次同步對帳完成",
    msgGateAdmitted: "驗票核銷通過，已簽發入場存證",
    msgWorkersExpired: "逾期候補回收作業完成",
    msgWorkersReleased: "賽後延遲退款釋放作業完成",
    msgCameraUnsupported: "此瀏覽器環境不支援相機擷取 API，請改用貼上憑證驗證。",
    msgCameraNoDetector: "相機預覽已啟動；瀏覽器未內建 BarcodeDetector，請手動貼上 FP1 憑證。",
    msgCameraScanned: "已透過鏡頭掃描到 FairPass QR 憑證。",
    msgApiUnreachable: "無法連線至後端 API 伺服器"
  },
  fr: {
    label: "FR",
    intlLocale: "fr-FR",
    liveApiConnected: "API EN LIGNE",
    liveApiOffline: "API HORS LIGNE",
    sandboxModeBadge: "BAC À SABLE LIVE",
    resetSandboxBtn: "Réinitialiser",
    resettingSandbox: "Réinitialisation...",
    openApiLink: "OpenAPI 3.1",
    githubLink: "GitHub",
    kickerText: "APACHE-2.0 // BILLETTERIE CIRCUIT FERMÉ PRIX FACIAL (UE · UK · USA · TW · JP)",
    subtitle:
      "Infrastructure open-source anti-spéculation : tirage vérifiable Commit-Reveal, bourse au prix facial sans séquestre, effacement RGPD Art. 17 et contrôle hors ligne Ed25519.",
    actingIdentity: "Session authentifiée (OTP RBAC)",
    quickPersonaHint: "Cliquez sur un rôle pour exécuter un défi OTP réel sur l'API :",
    registerBtn: "+ Inscrire un fan",
    closeBtn: "Fermer",
    gdprEraseBtn: "Effacement RGPD Art. 17",
    creditLabel: "CRÉDIT",
    kycLabel: "KYC",
    registerNamePlaceholder: "Nom complet (ex. Camille Laurent)",
    registerEmailPlaceholder: "Adresse e-mail",
    registerPhonePlaceholder: "Téléphone E.164 (+1555... bloque la VoIP)",
    registerGovPlaceholder: "Jeton ID optionnel (vide = SMS opérateur)",
    registerSubmitBtn: "Vérifier le mobile et créer une session OTP",
    missionHeading: "Scénarios Live Demo",
    missionSubheading: "Testez 4 garanties anti-marché noir sur l'API réelle :",
    mission1Title: "1. Bloquer la surcote",
    mission1Desc: "Cliquez sur Test +250% pour déclencher le rejet serveur au prix facial.",
    mission2Title: "2. Réémission atomique",
    mission2Desc: "Remettez un billet au prix facial pour déclencher remboursement et réémission.",
    mission3Title: "3. Auditer SHA-256",
    mission3Desc: "Vérifiez localement l'équité du tirage Savannah dans votre navigateur.",
    mission4Title: "4. Contrôle hors ligne",
    mission4Desc: "Émettez un QR Ed25519 court et vérifiez-le hors ligne au tourniquet.",
    missionDoneBadge: "VÉRIFIÉ",
    globalTourLabel: "6 Juridictions mondiales (5 Devises · Conformité légale active)",
    faceValueFrom: "Prix facial",
    scalperEst: "Marché noir est.",
    statutoryNoticePrefix: "MENTION LÉGALE",
    tabExchange: "01 / Bourse Prix Facial",
    tabLottery: "02 / Tirage Vérifiable",
    tabGate: "03 / FairPass & Porte",
    tabTelemetry: "04 / Données & Droit",
    myTicketsTitle: "Mes billets et bourse officielle au prix facial",
    myTicketsDesc: "Propriété vérifiée par session HttpOnly OTP. Revente plafonnée à 100% du prix facial d'origine.",
    emptyTicketsNotice: "Aucun billet pour cette identité sur cet événement. Changez de rôle, rejoignez la liste d'attente ou participez au tirage.",
    incomingTransfersTitle: "Transferts contrôlés entrants (Vérification e-mail exacte)",
    fromLabel: "De",
    acceptTransferBtn: "Vérifier et accepter",
    faceValueLockedLabel: "PRIX FACIAL VERROUILLÉ",
    transfersCountLabel: "Transferts",
    reissuedBadge: "RÉÉMIS",
    askingPriceLabel: "Prix demandé",
    returnToPoolBtn: "Remettre au prix facial",
    simulateScalperBtn: "Tester +250% surcote",
    scalperBlockedStamp: "SPÉCULATION BLOQUÉE // PLAFOND 100%",
    controlledTransferBtn: "Transfert contrôlé",
    transferEmailPlaceholder: "E-mail bénéficiaire (48h)",
    withdrawListingBtn: "Retirer l'annonce",
    directTransferBlockedHint:
      "Règle locale : les transferts P2P sont désactivés pour empêcher les paiements occultes. Choisissez Brooklyn (US-NY) pour tester le transfert contrôlé.",
    poolLedgerTitle: "Journal de la bourse officielle",
    poolLedgerEmpty: "Aucune transaction de bourse enregistrée pour cet événement.",
    sellerLabel: "Vendeur",
    settlementLabel: "Règlement",
    waitlistTitle: "Liste d'attente FIFO anonyme & Auto-Achat",
    waitlistDesc: "Les billets retournés évitent les pages publiques (anti-bots). L'auto-achat pré-autorisé s'exécute sans séquestre.",
    autoBuyLabel: "Activer l'achat automatique sans séquestre (SetupIntent / Token)",
    joinWaitlistBtn: "Rejoindre / Mettre à niveau la liste",
    breakdownTitle: "Détail transparent tout compris",
    faceValueLine: "Prix facial d'origine",
    buyerPaysLine: "Total acheteur tout compris",
    sellerReceivesLine: "Remboursement vendeur",
    organizerSubsidyLine: "Frais bancaires absorbés (organisateur)",
    platformProfitLine: "Commission plateforme",
    fifoQueueTitle: "File d'attente FIFO en direct",
    fifoQueueEmpty: "La file d'attente est vide.",
    claimManualOfferBtn: "Finaliser l'achat au prix facial",
    lotteryTitle: "Tirage au sort vérifiable (Commit-Reveal)",
    lotteryDesc: "Le tirage est réservé au rôle ORGANIZER_ADMIN (HTTP 403 pour les fans).",
    lotteryStatusLabel: "STATUT DU TIRAGE",
    commitmentHashLabel: "ENGAGEMENT SHA-256",
    revealedSeedLabel: "GRAINE RÉVÉLÉE",
    lotteryQtyLabel: "Quantité",
    lotteryMaxLabel: "Max",
    submitLotteryEntryBtn: "Valider l'inscription",
    beaconPlaceholder: "Balise aléatoire publique (ex. drand)",
    runAdminDrawBtn: "Exécuter le tirage Commit-Reveal (Admin)",
    lotteryDrawnNote: "Tirage déterministe terminé. Les non-retenus rejoignent automatiquement la file FIFO.",
    auditDrawBtn: "Vérifier l'équité dans le navigateur (SHA-256)",
    auditPassedPrefix: "AUDIT RÉUSSI // SHA-256(graine) identique à l'engagement",
    auditFailedPrefix: "AUDIT ÉCHOUÉ // Divergence détectée",
    lotteryRosterTitle: "Inscriptions et attributions",
    lotteryRosterEmpty: "Aucune inscription pour le moment.",
    requestedAllocatedLabel: "Demandé / Alloué",
    claimWinBtn: "Payer et récupérer les billets",
    gateWalletTitle: "Portefeuille FairPass dynamique",
    gateWalletDescPrefix: "Déverrouillage",
    gateWalletDescMid: "h avant le spectacle. Jeton Ed25519 valide",
    gateWalletDescSuffix: "secondes.",
    bypassDelayLabel: "Mode démo : ignorer le délai avant ouverture (décochez pour tester le blocage)",
    noActiveTicketsForGate: "Aucun billet ACTIF pour ce rôle sur cet événement.",
    issueQrBtn: "Générer le QR FairPass",
    passCardHeader: "OPEN FAIRPASS // PASS DYNAMIQUE ED25519",
    passTtlRemaining: "VALIDITÉ JETON",
    passExpired: "EXPIRÉ — RÉÉMISSION REQUISE",
    compactTokenLabel: "Charge signée (Jeton FP1)",
    gateScannerTitle: "Scanner de porte hors ligne (Ed25519 + CRL)",
    gateScannerDesc: "Vérification cryptographique sans réseau. La validation finale requiert GATE_STAFF ou ORGANIZER_ADMIN.",
    pubkeyLabel: "CLÉ PUBLIQUE ED25519",
    crlRevokedLabel: "RÉVOQUÉS (CRL)",
    checkedInLabel: "ENTRÉS",
    localQueueLabel: "FILE HORS LIGNE",
    scannerPlaceholder: "Collez un jeton FP1.<payload>.<signature> ou scannez à la caméra",
    startCameraBtn: "Activer la caméra",
    stopCameraBtn: "Couper la caméra",
    offlineVerifyBtn: "1. Vérifier hors ligne",
    queueOfflineBtn: "Mettre en file hors ligne",
    onlineCheckInBtn: "2. Valider l'entrée (Staff)",
    syncQueueBtnPrefix: "Synchroniser",
    syncQueueBtnSuffix: "scans hors ligne vers le serveur",
    offlineVerifiedStamp: "ENTRÉE AUTORISÉE // SIGNATURE, TTL ET CRL VALIDES",
    offlineRejectedStamp: "ACCÈS REFUSÉ",
    gateReceiptTitle: "Reçu d'entrée non répudiable (Défense impayés)",
    statFanSavings: "Économies fans estimées",
    statResales: "Reventes prix facial",
    statSubsidy: "Subvention frais bancaires",
    statAttendanceProfit: "Présence / Profit plateforme",
    opsWorkersTitle: "Tâches d'exploitation organisateur (RBAC)",
    opsWorkersDesc: "Worker automatique toutes les 30s ; déclenchement manuel réservé à ORGANIZER_ADMIN.",
    expireOffersBtn: "Recycler les offres expirées",
    releaseSettlementsBtn: "Libérer les remboursements dus",
    auditTrailTitle: "Journal d'audit immuable (Append-Only)",
    auditTrailDesc: "Chaque émission, mise en bourse, révocation CRL, réémission et scan est archivé.",
    policySnapshotTitle: "Matrice réglementaire de juridiction",
    policySnapshotDescPrefix: "Profil légal actif :",
    viewRawJsonLabel: "Afficher le JSON brut",
    policyTransferMode: "Mode de transfert",
    policyPriceCap: "Plafond de revente",
    policyFeeModel: "Modèle de frais",
    policyKycLevel: "Vérification d'identité",
    policyRefundWindow: "Fenêtre remboursement",
    policyDelayedReveal: "Déverrouillage différé",
    policyGdpr: "Effacement RGPD Art. 17",
    policyPsd2: "Authentification forte PSD2",
    enabledText: "ACTIF",
    disabledText: "INACTIF",
    msgSessionSwitched: "Session OTP authentifiée",
    msgSandboxReset: "Bac à sable réinitialisé (6 pays)",
    msgFanRegistered: "Fan vérifié inscrit et connecté via OTP",
    msgListedMatched: "Remboursement et réémission atomiques réussis",
    msgListedOpen: "Billet mis en bourse au prix facial ; ancien jeton révoqué",
    msgListingWithdrawn: "Annonce retirée et version du billet incrémentée",
    msgTransferInitiated: "Transfert contrôlé initié (réclamation 48h)",
    msgTransferAccepted: "Transfert accepté ; nouveau billet émis",
    msgWaitlistMatched: "Attribution immédiate au prix facial",
    msgWaitlistQueued: "Inscrit en file d'attente FIFO anonyme",
    msgWaitlistClaimed: "Achat manuel sur liste d'attente confirmé",
    msgLotteryEntered: "Inscription au tirage enregistrée",
    msgLotteryDrawn: "Tirage Commit-Reveal exécuté",
    msgLotteryClaimed: "Billets gagnants récupérés au prix facial",
    msgFairPassIssued: "Jeton FairPass Ed25519 court généré",
    msgOfflineQueued: "Scan hors ligne enregistré en file locale",
    msgOfflineSynced: "Lot hors ligne synchronisé",
    msgGateAdmitted: "Entrée validée avec reçu cryptographique",
    msgWorkersExpired: "Recyclage des réservations expirées terminé",
    msgWorkersReleased: "Libération des remboursements différés terminée",
    msgCameraUnsupported: "API caméra indisponible dans ce navigateur.",
    msgCameraNoDetector: "Caméra active ; BarcodeDetector absent — collez le jeton FP1.",
    msgCameraScanned: "QR FairPass lu par la caméra.",
    msgApiUnreachable: "API backend inaccessible"
  },
  de: {
    label: "DE",
    intlLocale: "de-DE",
    liveApiConnected: "LIVE-API AKTIV",
    liveApiOffline: "API OFFLINE",
    sandboxModeBadge: "LIVE-SANDBOX",
    resetSandboxBtn: "Zurücksetzen",
    resettingSandbox: "Setze zurück...",
    openApiLink: "OpenAPI 3.1",
    githubLink: "GitHub",
    kickerText: "APACHE-2.0 // GLOBALES ORIGINALPREIS-TICKETING (US · EU · UK · TW · JP)",
    subtitle:
      "Geschlossenes Open-Source-Ticketing gegen Schwarzmarkt: verifizierbare Commit-Reveal-Verlosung, treuhandfreier Originalpreis-Zweitmarkt, DSGVO Art. 17 Löschung und Offline-Ed25519-Einlass.",
    actingIdentity: "Authentifizierte Sitzung (OTP RBAC)",
    quickPersonaHint: "Rolle wählen, um echte OTP-Prüfung gegen das Live-Backend auszuführen:",
    registerBtn: "+ Fan registrieren",
    closeBtn: "Schließen",
    gdprEraseBtn: "DSGVO Art. 17 löschen",
    creditLabel: "GUTHABEN",
    kycLabel: "KYC",
    registerNamePlaceholder: "Vollständiger Name (z. B. Lukas Weber)",
    registerEmailPlaceholder: "E-Mail-Adresse",
    registerPhonePlaceholder: "E.164 Mobilnummer (+1555... testet VoIP-Sperre)",
    registerGovPlaceholder: "Optionales Ausweis-Token (leer = SMS-Carrier)",
    registerSubmitBtn: "Nummer prüfen & echte OTP-Sitzung erstellen",
    missionHeading: "Live-Demo-Leitfaden",
    missionSubheading: "4 echte Anti-Scalping-Garantien direkt am Backend testen:",
    mission1Title: "1. Aufschlag blockieren",
    mission1Desc: "Auf +250% Test klicken, um die 100%-Preisdeckel-Sperre auszulösen.",
    mission2Title: "2. Originalpreis-Neuausgabe",
    mission2Desc: "Ticket zum Originalpreis zurückgeben für atomare Erstattung & Neuausgabe.",
    mission3Title: "3. SHA-256 Verlosung prüfen",
    mission3Desc: "Fairness der Savannah-Verlosung lokal im Browser nachrechnen.",
    mission4Title: "4. Offline-Einlass Ed25519",
    mission4Desc: "Kurzlebigen FairPass-QR ausstellen und offline am Drehkreuz prüfen.",
    missionDoneBadge: "GEPRÜFT",
    globalTourLabel: "6 Globale Rechtsräume (5 Währungen · Aktives Compliance-Profil)",
    faceValueFrom: "Originalpreis",
    scalperEst: "Schwarzmarkt ca.",
    statutoryNoticePrefix: "RECHTSHINWEIS",
    tabExchange: "01 / Fairer Zweitmarkt",
    tabLottery: "02 / Verlosung",
    tabGate: "03 / FairPass-Einlass",
    tabTelemetry: "04 / Telemetrie & Recht",
    myTicketsTitle: "Meine Tickets & offizieller Originalpreis-Pool",
    myTicketsDesc: "Eigentum per HttpOnly-OTP-Sitzung gesichert. Wiederverkauf hart auf <= 100% Originalpreis begrenzt.",
    emptyTicketsNotice: "Keine Tickets für diese Rolle bei diesem Event. Rolle wechseln, Warteliste beitreten oder an der Verlosung teilnehmen.",
    incomingTransfersTitle: "Eingehende kontrollierte Transfers (E-Mail-Prüfung)",
    fromLabel: "Von",
    acceptTransferBtn: "Prüfen & annehmen",
    faceValueLockedLabel: "ORIGINALPREIS GESPERRT",
    transfersCountLabel: "Transfers",
    reissuedBadge: "NEU AUSGESTELLT",
    askingPriceLabel: "Angebotspreis",
    returnToPoolBtn: "Zum Originalpreis einstellen",
    simulateScalperBtn: "+250% Test starten",
    scalperBlockedStamp: "SCHWARZMARKT BLOCKIERT // MAX. 100%",
    controlledTransferBtn: "Kontrollierter Transfer",
    transferEmailPlaceholder: "Empfänger-E-Mail (48h)",
    withdrawListingBtn: "Angebot zurückziehen",
    directTransferBlockedHint:
      "Rechtsraum-Regel: Direkte P2P-Transfers sind gesperrt, um Nebenabsprachen zu verhindern. Brooklyn (US-NY) zeigt gesetzeskonforme Transfers.",
    poolLedgerTitle: "Zweitmarkt-Transaktionsbuch",
    poolLedgerEmpty: "Noch keine Zweitmarkt-Vorgänge für dieses Event.",
    sellerLabel: "Verkäufer",
    settlementLabel: "Abwicklung",
    waitlistTitle: "Anonyme FIFO-Warteliste & Auto-Kauf",
    waitlistDesc: "Rückläufer meiden öffentliche Verkaufsseiten (Bot-Schutz). Vorautorisierter Auto-Kauf erfolgt ohne Treuhandrisiko.",
    autoBuyLabel: "Treuhandfreien Auto-Kauf aktivieren (SetupIntent / Token)",
    joinWaitlistBtn: "Warteliste beitreten / upgraden",
    breakdownTitle: "Transparente Endpreis-Aufschlüsselung",
    faceValueLine: "Originalpreis",
    buyerPaysLine: "Endpreis Käufer",
    sellerReceivesLine: "Erstattung Verkäufer",
    organizerSubsidyLine: "Zahlungsgebühren (Veranstalter)",
    platformProfitLine: "Plattform-Gewinngebühr",
    fifoQueueTitle: "Aktuelle FIFO-Warteschlange",
    fifoQueueEmpty: "Warteliste ist derzeit leer.",
    claimManualOfferBtn: "Zum Originalpreis abschließen",
    lotteryTitle: "Verifizierbare Verlosung (Commit-Reveal)",
    lotteryDesc: "Die Auslosung ist per RBAC auf ORGANIZER_ADMIN beschränkt (Fans erhalten HTTP 403).",
    lotteryStatusLabel: "VERLOSUNGSSTATUS",
    commitmentHashLabel: "COMMITMENT SHA-256",
    revealedSeedLabel: "OFFENGELEGTER SEED",
    lotteryQtyLabel: "Anzahl",
    lotteryMaxLabel: "Max",
    submitLotteryEntryBtn: "Verifiziert teilnehmen",
    beaconPlaceholder: "Öffentlicher Zufalls-Beacon (z. B. drand)",
    runAdminDrawBtn: "Commit-Reveal Auslosung starten (Admin)",
    lotteryDrawnNote: "Deterministische Auslosung beendet. Nicht gezogene Fans stehen automatisch in der FIFO-Warteliste.",
    auditDrawBtn: "Los-Fairness lokal im Browser prüfen (SHA-256)",
    auditPassedPrefix: "PRÜFUNG BESTANDEN // SHA-256(Seed) entspricht dem Commitment",
    auditFailedPrefix: "PRÜFUNG FEHLGESCHLAGEN // Hash-Abweichung erkannt",
    lotteryRosterTitle: "Teilnehmer & Zuteilungen",
    lotteryRosterEmpty: "Noch keine Einträge vorhanden.",
    requestedAllocatedLabel: "Angefragt / Zugeteilt",
    claimWinBtn: "Bezahlen & Tickets abrufen",
    gateWalletTitle: "Open FairPass Ticket-Wallet",
    gateWalletDescPrefix: "Freischaltung",
    gateWalletDescMid: "Std. vor Beginn. Signierte Ed25519-Tokens gültig für",
    gateWalletDescSuffix: "Sekunden.",
    bypassDelayLabel: "Demo-Option: Freischalt-Countdown überspringen (abwählen für Sperr-Test)",
    noActiveTicketsForGate: "Keine AKTIVEN Tickets für diese Rolle bei diesem Event.",
    issueQrBtn: "Live FairPass QR ausstellen",
    passCardHeader: "OPEN FAIRPASS // ED25519 DYNAMISCHER STADIONPASS",
    passTtlRemaining: "TOKEN-LAUFZEIT",
    passExpired: "ABGELAUFEN — NEU AUSSTELLEN",
    compactTokenLabel: "Signierte Nutzlast (FP1 Token)",
    gateScannerTitle: "Offline-Einlassscanner (Ed25519 + CRL)",
    gateScannerDesc: "Kryptografische Prüfung läuft offline. Endgültiges Einbuchen erfordert GATE_STAFF oder ORGANIZER_ADMIN.",
    pubkeyLabel: "EVENT ED25519 PUBKEY",
    crlRevokedLabel: "GESPERRT (CRL)",
    checkedInLabel: "EINGECHECKT",
    localQueueLabel: "OFFLINE-WARTESCHLANGE",
    scannerPlaceholder: "FP1.<payload>.<signature> einfügen oder Kamera starten",
    startCameraBtn: "Kamera starten",
    stopCameraBtn: "Kamera stoppen",
    offlineVerifyBtn: "1. Offline prüfen",
    queueOfflineBtn: "Offline zwischenspeichern",
    onlineCheckInBtn: "2. Einlass verbuchen (Staff)",
    syncQueueBtnPrefix: "",
    syncQueueBtnSuffix: "Offline-Scans mit Backend abgleichen",
    offlineVerifiedStamp: "ZUTRITT GÜLTIG // SIGNATUR, TTL & CRL OFFLINE BESTÄTIGT",
    offlineRejectedStamp: "ZUTRITT VERWEIGERT",
    gateReceiptTitle: "Revisionssicherer Einlassbeleg (Chargeback-Schutz)",
    statFanSavings: "Geschätzte Fan-Ersparnis",
    statResales: "Originalpreis-Weiterverkäufe",
    statSubsidy: "Gebühren-Zuschuss",
    statAttendanceProfit: "Einlassquote / Plattformgebühr",
    opsWorkersTitle: "Veranstalter-Hintergrundjobs (RBAC)",
    opsWorkersDesc: "30s-Auto-Worker aktiv; ORGANIZER_ADMIN kann abgelaufene Reservierungen und Auszahlungen manuell auslösen.",
    expireOffersBtn: "Abgelaufene 15m-Holds recyceln",
    releaseSettlementsBtn: "Fällige Erstattungen freigeben",
    auditTrailTitle: "Unveränderliches Audit-Protokoll",
    auditTrailDesc: "Jede Ausgabe, Listung, CRL-Sperrung, Neuausgabe und jeder Scan wird manipulationssicher protokolliert.",
    policySnapshotTitle: "Rechtsraum- & Anti-Scalping-Matrix",
    policySnapshotDescPrefix: "Aktives Rechtsprofil:",
    viewRawJsonLabel: "Policy-JSON anzeigen",
    policyTransferMode: "Transfer-Modus",
    policyPriceCap: "Preisobergrenze",
    policyFeeModel: "Gebührenmodell",
    policyKycLevel: "Identitätsprüfung",
    policyRefundWindow: "Erstattungsfenster",
    policyDelayedReveal: "Verzögerte Freischaltung",
    policyGdpr: "DSGVO Art. 17 Löschung",
    policyPsd2: "PSD2 Starke Authentifizierung",
    enabledText: "AKTIV",
    disabledText: "AUS",
    msgSessionSwitched: "Echte OTP-Sitzung angemeldet",
    msgSandboxReset: "Demo-Sandbox auf 6 Länder zurückgesetzt",
    msgFanRegistered: "Fan verifiziert registriert und per OTP angemeldet",
    msgListedMatched: "Atomare Erstattung und Neuausgabe abgeschlossen",
    msgListedOpen: "Ticket zum Originalpreis gelistet; altes Token gesperrt",
    msgListingWithdrawn: "Listung zurückgezogen und Version erhöht",
    msgTransferInitiated: "Kontrollierter Transfer gestartet (48h)",
    msgTransferAccepted: "Transfer angenommen; neues Ticket ausgestellt",
    msgWaitlistMatched: "Warteliste sofort zum Originalpreis bedient",
    msgWaitlistQueued: "Anonymer FIFO-Warteliste beigetreten",
    msgWaitlistClaimed: "Manueller Wartelisten-Kauf abgeschlossen",
    msgLotteryEntered: "Verlosungs-Teilnahme gespeichert",
    msgLotteryDrawn: "Commit-Reveal-Auslosung durchgeführt",
    msgLotteryClaimed: "Gewonnene Tickets zum Originalpreis abgerufen",
    msgFairPassIssued: "Kurzlebiges Ed25519-FairPass-Token erstellt",
    msgOfflineQueued: "Offline-Scan für Stapelabgleich vorgemerkt",
    msgOfflineSynced: "Offline-Scan-Stapel synchronisiert",
    msgGateAdmitted: "Einlass bestätigt und Beleg signiert",
    msgWorkersExpired: "Abgelaufene Reservierungen recycelt",
    msgWorkersReleased: "Fällige Erstattungen freigegeben",
    msgCameraUnsupported: "Kamera-API in diesem Browser nicht verfügbar.",
    msgCameraNoDetector: "Kamera aktiv; kein BarcodeDetector — FP1-Token manuell einfügen.",
    msgCameraScanned: "FairPass-QR-Code per Kamera erfasst.",
    msgApiUnreachable: "Backend-API nicht erreichbar"
  },
  ja: {
    label: "日本語",
    intlLocale: "ja-JP",
    liveApiConnected: "API 接続中",
    liveApiOffline: "API 未接続",
    sandboxModeBadge: "ライブサンドボックス",
    resetSandboxBtn: "状態リセット",
    resettingSandbox: "リセット中...",
    openApiLink: "OpenAPI 3.1",
    githubLink: "GitHub",
    kickerText: "APACHE-2.0 // グローバル定価リセール基盤 (米国 · 欧州 · 英国 · 台湾 · 日本)",
    subtitle:
      "高額転売を構造的に封じるオープンソース発券エンジン：検証可能 Commit-Reveal 抽選、エスクロー不要の即時返金再発行、GDPR 第17条消去、Ed25519 オフライン入場認証。",
    actingIdentity: "認証済みセッション (実 OTP RBAC)",
    quickPersonaHint: "ロールを選択すると実 API へ OTP 認証を実行してセッションを発行します：",
    registerBtn: "+ 本人確認登録",
    closeBtn: "閉じる",
    gdprEraseBtn: "GDPR 第17条 消去",
    creditLabel: "残高",
    kycLabel: "本人確認",
    registerNamePlaceholder: "表示名（例：佐藤 健太）",
    registerEmailPlaceholder: "メールアドレス",
    registerPhonePlaceholder: "E.164 電話番号（+1555... で VoIP 遮断テスト）",
    registerGovPlaceholder: "公的IDトークン（任意・空欄は携帯キャリア認証）",
    registerSubmitBtn: "電話番号を検証し OTP セッションを発行",
    missionHeading: "ライブデモ体験ガイド",
    missionSubheading: "実バックエンドで 4 つの転売防止機能を検証：",
    mission1Title: "1. 高額転売を遮断",
    mission1Desc: "チケット上の「+250% 転売テスト」で定価上限ブロックを確認。",
    mission2Title: "2. 定価リセール成立",
    mission2Desc: "定価出品すると待機ファンへ即時再発行と自動返金が実行。",
    mission3Title: "3. 抽選 SHA-256 検証",
    mission3Desc: "Savannah 公演の抽選ハッシュをブラウザ内で独立検証。",
    mission4Title: "4. オフライン入場認証",
    mission4Desc: "短寿命 Ed25519 QR を発行しオフラインで署名と失効リストを照合。",
    missionDoneBadge: "検証済",
    globalTourLabel: "世界 6 法域シナリオ（5 通貨・法令コンプライアンス連動）",
    faceValueFrom: "定価",
    scalperEst: "転売相場目安",
    statutoryNoticePrefix: "法定表示",
    tabExchange: "01 / 定価リセール",
    tabLottery: "02 / 本人確認抽選",
    tabGate: "03 / FairPass 入場",
    tabTelemetry: "04 / 分析・法令",
    myTicketsTitle: "保有チケット・公式定価リセール出品",
    myTicketsDesc: "HttpOnly OTP セッションで所有権を厳格確認。転売価格は定価 100% 以下にシステム強制制限されます。",
    emptyTicketsNotice: "現在のロールはこの公演のチケットを保有していません。ロール切替、右側のキャンセル待ち登録、または抽選申込を行ってください。",
    incomingTransfersTitle: "受取待ちの指定譲渡チケット（メール厳格照合）",
    fromLabel: "譲渡元",
    acceptTransferBtn: "照合して受け取る",
    faceValueLockedLabel: "定価ロック済",
    transfersCountLabel: "譲渡回数",
    reissuedBadge: "再発行済",
    askingPriceLabel: "出品価格",
    returnToPoolBtn: "定価プールへ出品",
    simulateScalperBtn: "+250% 転売テスト",
    scalperBlockedStamp: "高額転売を遮断 // 定価100%上限",
    controlledTransferBtn: "指定譲渡",
    transferEmailPlaceholder: "受取人メール（48時間有効）",
    withdrawListingBtn: "出品を取り下げる",
    directTransferBlockedHint:
      "法域ポリシー：場外の高額取引を防ぐため個人間直接譲渡は無効です。Brooklyn (US-NY) で州法準拠の指定譲渡を試せます。",
    poolLedgerTitle: "公式リセール取引履歴",
    poolLedgerEmpty: "この公演のリセール履歴はまだありません。",
    sellerLabel: "出品者",
    settlementLabel: "精算方式",
    waitlistTitle: "匿名 FIFO キャンセル待ち・自動購入",
    waitlistDesc: "出品枠は公開先着ページに出さずボットを遮断。事前決済枠により預り金リスクゼロで即時成立します。",
    autoBuyLabel: "エスクロー不要の自動定価購入を有効化 (SetupIntent / Token)",
    joinWaitlistBtn: "キャンセル待ちへ登録 / 更新",
    breakdownTitle: "総額表示リセール明細",
    faceValueLine: "券面定価",
    buyerPaysLine: "購入者支払総額",
    sellerReceivesLine: "出品者への返金額",
    organizerSubsidyLine: "主催者負担決済コスト",
    platformProfitLine: "プラットフォーム利益手数料",
    fifoQueueTitle: "FIFO キャンセル待ち列",
    fifoQueueEmpty: "現在キャンセル待ちはありません。",
    claimManualOfferBtn: "定価で決済を完了",
    lotteryTitle: "検証可能フェア抽選 (Commit-Reveal)",
    lotteryDesc: "抽選実行は ORGANIZER_ADMIN 専用です（ファン権限では HTTP 403 拒否）。",
    lotteryStatusLabel: "抽選状態",
    commitmentHashLabel: "事前コミット SHA-256",
    revealedSeedLabel: "公開シード値",
    lotteryQtyLabel: "申込枚数",
    lotteryMaxLabel: "上限",
    submitLotteryEntryBtn: "本人確認抽選へ申込む",
    beaconPlaceholder: "公開乱数ビーコン（例：drand）",
    runAdminDrawBtn: "Commit-Reveal 抽選を実行 (Admin)",
    lotteryDrawnNote: "決定論的抽選が完了しました。落選者は自動的に匿名 FIFO キャンセル待ちへ移行しています。",
    auditDrawBtn: "ブラウザで抽選の公正性を検証 (SHA-256)",
    auditPassedPrefix: "検証合格 // SHA-256(seed) が事前コミットと完全一致",
    auditFailedPrefix: "検証失敗 // ハッシュ不一致を検出",
    lotteryRosterTitle: "申込・当選一覧",
    lotteryRosterEmpty: "まだ抽選申込がありません。",
    requestedAllocatedLabel: "申込 / 当選",
    claimWinBtn: "定価決済して発券",
    gateWalletTitle: "Open FairPass 動的チケット",
    gateWalletDescPrefix: "開演",
    gateWalletDescMid: "時間前に解錠。有効期限",
    gateWalletDescSuffix: "秒の Ed25519 署名トークンを発行します。",
    bypassDelayLabel: "デモ設定：遅延解錠カウントダウンをスキップ（オフで解錠前拒否をテスト）",
    noActiveTicketsForGate: "現在のロールはこの公演の有効 (ACTIVE) チケットを保有していません。",
    issueQrBtn: "Live FairPass QR 発行",
    passCardHeader: "OPEN FAIRPASS // ED25519 動的入場パス",
    passTtlRemaining: "有効期限残り",
    passExpired: "期限切れ — 再発行が必要",
    compactTokenLabel: "署名ペイロード (FP1 トークン)",
    gateScannerTitle: "会場オフライン入場スキャナー (Ed25519 + CRL)",
    gateScannerDesc: "署名と失効リスト照合はオフライン実行可能。入場確定は GATE_STAFF または ORGANIZER_ADMIN 権限が必要です。",
    pubkeyLabel: "公演 ED25519 公開鍵",
    crlRevokedLabel: "失効済 (CRL)",
    checkedInLabel: "入場済",
    localQueueLabel: "オフライン待機",
    scannerPlaceholder: "FP1.<payload>.<signature> を貼付、またはカメラで読取",
    startCameraBtn: "カメラ起動",
    stopCameraBtn: "カメラ停止",
    offlineVerifyBtn: "1. オフライン署名検証",
    queueOfflineBtn: "オフライン一時保存",
    onlineCheckInBtn: "2. 入場確定 (Staff)",
    syncQueueBtnPrefix: "オフライン記録",
    syncQueueBtnSuffix: "件を一括同期",
    offlineVerifiedStamp: "入場許可 // 署名・有効期限・CRL すべて合格",
    offlineRejectedStamp: "入場拒否",
    gateReceiptTitle: "否認防止入場レシート (チャージバック対策)",
    statFanSavings: "高額転売からの推定節約額",
    statResales: "定価リセール成立枚数",
    statSubsidy: "主催者決済コスト負担",
    statAttendanceProfit: "実入場率 / プラットフォーム利益",
    opsWorkersTitle: "主催者バッチ手動実行 (RBAC)",
    opsWorkersDesc: "30秒間隔の自動ワーカーに加え、ORGANIZER_ADMIN が期限切れ枠の回収と遅延返金解放を手動実行できます。",
    expireOffersBtn: "15分期限切れ枠を回収",
    releaseSettlementsBtn: "公演後遅延返金を解放",
    auditTrailTitle: "改ざん不可監査台帳 (Append-Only)",
    auditTrailDesc: "発券、定価出品、CRL 失効、再発行、紛争凍結、入場記録をすべて追記保存します。",
    policySnapshotTitle: "法域コンプライアンス設定マトリクス",
    policySnapshotDescPrefix: "適用プロファイル：",
    viewRawJsonLabel: "生ポリシー JSON を表示",
    policyTransferMode: "譲渡モード",
    policyPriceCap: "転売価格上限",
    policyFeeModel: "決済手数料負担",
    policyKycLevel: "本人確認レベル",
    policyRefundWindow: "元カード返金期限",
    policyDelayedReveal: "QR 遅延解錠",
    policyGdpr: "GDPR 第17条消去",
    policyPsd2: "PSD2 強力顧客認証",
    enabledText: "有効",
    disabledText: "無効",
    msgSessionSwitched: "実 OTP セッションでログインしました",
    msgSandboxReset: "サンドボックスを 6 カ国初期状態へリセットしました",
    msgFanRegistered: "本人確認登録と OTP ログインを完了しました",
    msgListedMatched: "定価での即時返金・再発行が成立しました",
    msgListedOpen: "定価プールへ出品し旧トークンを即時失効しました",
    msgListingWithdrawn: "出品を取り下げ憑証バージョンを更新しました",
    msgTransferInitiated: "指定譲渡を開始しました（48時間有効）",
    msgTransferAccepted: "指定譲渡を受領し新チケットを発行しました",
    msgWaitlistMatched: "キャンセル待ちが定価で即時成立しました",
    msgWaitlistQueued: "匿名 FIFO キャンセル待ちへ登録しました",
    msgWaitlistClaimed: "キャンセル待ち決済と再発行を完了しました",
    msgLotteryEntered: "本人確認抽選へ登録しました",
    msgLotteryDrawn: "Commit-Reveal 抽選を実行しました",
    msgLotteryClaimed: "当選チケットを定価で発券しました",
    msgFairPassIssued: "短寿命 Ed25519 FairPass を発行しました",
    msgOfflineQueued: "オフライン検証記録をローカルキューへ保存しました",
    msgOfflineSynced: "オフライン記録の一括同期が完了しました",
    msgGateAdmitted: "入場を確定し署名レシートを発行しました",
    msgWorkersExpired: "期限切れ保留枠の回収を完了しました",
    msgWorkersReleased: "公演後遅延返金の解放を完了しました",
    msgCameraUnsupported: "このブラウザではカメラ API を利用できません。",
    msgCameraNoDetector: "カメラ起動中（BarcodeDetector 非対応のため手動貼付してください）。",
    msgCameraScanned: "カメラで FairPass QR を読み取りました。",
    msgApiUnreachable: "バックエンド API に接続できません"
  }
};
