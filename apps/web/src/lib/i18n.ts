export type LocaleKey = "en" | "zh-TW" | "fr" | "de" | "ja";

export interface UiStrings {
  label: string;
  intlLocale: string;
  subtitle: string;
  actingIdentity: string;
  registerBtn: string;
  closeBtn: string;
  gdprEraseBtn: string;
  tabExchange: string;
  tabLottery: string;
  tabGate: string;
  tabTelemetry: string;
  faceValueFrom: string;
  scalperEst: string;
  myTicketsTitle: string;
  myTicketsDesc: string;
  returnToPoolBtn: string;
  controlledTransferBtn: string;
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
  lotteryTitle: string;
  auditDrawBtn: string;
  gateWalletTitle: string;
  gateScannerTitle: string;
  offlineVerifyBtn: string;
  onlineCheckInBtn: string;
  statFanSavings: string;
  statResales: string;
  statSubsidy: string;
  statAttendanceProfit: string;
  auditTrailTitle: string;
  policySnapshotTitle: string;
}

export const LOCALES: Record<LocaleKey, UiStrings> = {
  en: {
    label: "EN",
    intlLocale: "en-US",
    subtitle:
      "Closed-loop open-source fair-value ticketing across US, EU, UK, Taiwan, and Japan: OTP/Passkey RBAC, verified lottery, zero-escrow Refund-and-Reissue exchange, GDPR Art. 17 erasure, and Open FairPass Ed25519 offline gate verification.",
    actingIdentity: "Authenticated Session Identity (OTP)",
    registerBtn: "+ Register Fan",
    closeBtn: "Close",
    gdprEraseBtn: "GDPR Art. 17 Erase",
    tabExchange: "01 / Fair Exchange & Transfer",
    tabLottery: "02 / Verified Lottery",
    tabGate: "03 / FairPass & Offline Gate",
    tabTelemetry: "04 / Telemetry & Ops",
    faceValueFrom: "Face Value from",
    scalperEst: "Scalper Est.",
    myTicketsTitle: "My Tickets & Face-Value Return Pool",
    myTicketsDesc:
      "Ownership is enforced via authenticated session; resale price is hard-capped at 100% original face value.",
    returnToPoolBtn: "Return at Face Value",
    controlledTransferBtn: "Controlled Transfer",
    waitlistTitle: "Anonymous FIFO Waitlist & Auto-Buy (Zero-Escrow)",
    waitlistDesc:
      "Returned tickets never hit public FCFS pages (defeating bots). Pre-authorized Auto-Buy settles atomically with zero pooled escrow funds.",
    autoBuyLabel: "Enable zero-escrow off-session Auto-Buy (SetupIntent / Token)",
    joinWaitlistBtn: "Join / Upgrade Fair Waitlist",
    breakdownTitle: "All-In Upfront Resale Breakdown",
    faceValueLine: "Original Face Value",
    buyerPaysLine: "All-In Buyer Total",
    sellerReceivesLine: "Seller Native Refund",
    organizerSubsidyLine: "Organizer Gateway Cost Absorption",
    platformProfitLine: "Platform Profit Commission",
    lotteryTitle: "Primary Verified Lottery (Commit-Reveal Draw)",
    auditDrawBtn: "Independently Verify Commit-Reveal Fairness (SHA-256)",
    gateWalletTitle: "Open FairPass Dynamic Ticket Wallet",
    gateScannerTitle: "Venue Offline Gate Scanner (Ed25519 + Camera + Batch Sync)",
    offlineVerifyBtn: "1. Offline Ed25519 Verify",
    onlineCheckInBtn: "2. Commit Gate Check-In (Staff)",
    statFanSavings: "Estimated Fan Savings vs Scalpers",
    statResales: "Face-Value Resales Completed",
    statSubsidy: "Organizer Gateway Subsidy",
    statAttendanceProfit: "Gate Attendance / Platform Fee",
    auditTrailTitle: "Immutable Audit Ledger (Append-Only)",
    policySnapshotTitle: "Jurisdiction Compliance & Anti-Scalping Policy"
  },
  "zh-TW": {
    label: "繁中",
    intlLocale: "zh-TW",
    subtitle:
      "支援美國、歐盟、英國、台灣與日本之跨國閉環反黃牛票務引擎：OTP/Passkey 權限隔離、實名抽籤、零託管退款重發、GDPR 第 17 條抹除與 Open FairPass Ed25519 離線驗票。",
    actingIdentity: "已驗證 Session 身分 (OTP Authenticated)",
    registerBtn: "+ 註冊實名",
    closeBtn: "關閉",
    gdprEraseBtn: "GDPR 第 17 條個資抹除",
    tabExchange: "01 / 原價交換池與轉讓 (Exchange)",
    tabLottery: "02 / 實名驗證抽籤 (Lottery)",
    tabGate: "03 / FairPass 與離線驗票 (Gate)",
    tabTelemetry: "04 / 反黃牛數據與運維 (Telemetry)",
    faceValueFrom: "原價起",
    scalperEst: "黃牛估價",
    myTicketsTitle: "我的票券與原價退回交換池",
    myTicketsDesc: "後端強制以 Session 驗證所有權，且鎖定轉售價格不得高於原始實付票面價。",
    returnToPoolBtn: "交回原價池",
    controlledTransferBtn: "受控轉贈",
    waitlistTitle: "匿名 FIFO 候補與自動扣款 (Zero-Escrow)",
    waitlistDesc:
      "退回票券不進入公開搶購頁以杜絕機器人秒搶。啟用預授權自動扣款不託管任何預付款，有票即原價成交。",
    autoBuyLabel: "啟用零託管預授權自動原價扣款 (SetupIntent / Token)",
    joinWaitlistBtn: "加入 / 升級官方原價候補",
    breakdownTitle: "全包透明原價交易試算 (All-In Pricing)",
    faceValueLine: "原始票面價 (Face Value)",
    buyerPaysLine: "買家全包實付總額",
    sellerReceivesLine: "賣家原卡退款實收",
    organizerSubsidyLine: "主辦方吸收金流成本 (雙邊)",
    platformProfitLine: "平台抽成利潤 (Platform Profit)",
    lotteryTitle: "一級實名抽籤 (Commit-Reveal Verifiable Draw)",
    auditDrawBtn: "瀏覽器端獨立驗證 Commit-Reveal 公平性 (SHA-256)",
    gateWalletTitle: "Open FairPass 動態憑證錢包",
    gateScannerTitle: "場館離線驗票閘口 (Ed25519 + 相機掃碼 + 批次對帳)",
    offlineVerifyBtn: "1. 瀏覽器離線驗票",
    onlineCheckInBtn: "2. 線上正式核銷 (Gate Staff)",
    statFanSavings: "為粉絲節省預估黃牛溢價",
    statResales: "原價二手交換成交張數",
    statSubsidy: "主辦方吸收金流補貼成本",
    statAttendanceProfit: "實際驗票進場率 / 平台抽成",
    auditTrailTitle: "不可變稽核事件帳本 (Append-Only Audit Trail)",
    policySnapshotTitle: "跨區法規與反黃牛策略設定快照"
  },
  fr: {
    label: "FR",
    intlLocale: "fr-FR",
    subtitle:
      "Billetterie open-source en circuit fermé (UE, UK, USA, Taïwan, Japon) : tirage vérifiable, revente au prix facial sans séquestre, conformité RGPD Art. 17 et contrôle hors ligne Ed25519.",
    actingIdentity: "Identité vérifiée (Session OTP)",
    registerBtn: "+ Inscrire un fan",
    closeBtn: "Fermer",
    gdprEraseBtn: "Effacement RGPD Art. 17",
    tabExchange: "01 / Bourse Prix Facial",
    tabLottery: "02 / Tirage Vérifiable",
    tabGate: "03 / FairPass & Contrôle",
    tabTelemetry: "04 / Données & Audit",
    faceValueFrom: "Prix facial dès",
    scalperEst: "Marché noir est.",
    myTicketsTitle: "Mes billets et bourse officielle au prix facial",
    myTicketsDesc:
      "La revente est verrouillée au prix facial d'origine (Code pénal art. 313-6-2).",
    returnToPoolBtn: "Remettre au prix facial",
    controlledTransferBtn: "Transfert contrôlé",
    waitlistTitle: "Liste d'attente FIFO anonyme & Auto-Achat",
    waitlistDesc:
      "Les billets remis en jeu sont attribués automatiquement sans séquestre financier.",
    autoBuyLabel: "Activer l'achat automatique pré-autorisé (sans séquestre)",
    joinWaitlistBtn: "Rejoindre la liste d'attente",
    breakdownTitle: "Détail transparent tout compris",
    faceValueLine: "Prix facial d'origine",
    buyerPaysLine: "Total acheteur tout compris",
    sellerReceivesLine: "Remboursement vendeur",
    organizerSubsidyLine: "Frais bancaires absorbés (organisateur)",
    platformProfitLine: "Commission plateforme",
    lotteryTitle: "Tirage au sort vérifiable (Commit-Reveal)",
    auditDrawBtn: "Vérifier l'équité du tirage (SHA-256)",
    gateWalletTitle: "Portefeuille FairPass dynamique",
    gateScannerTitle: "Scanner de porte hors ligne (Ed25519 + CRL)",
    offlineVerifyBtn: "1. Vérifier hors ligne",
    onlineCheckInBtn: "2. Valider l'entrée (Staff)",
    statFanSavings: "Économies fans vs marché noir",
    statResales: "Reventes au prix facial",
    statSubsidy: "Subvention frais bancaires",
    statAttendanceProfit: "Taux de présence / Profit",
    auditTrailTitle: "Journal d'audit immuable",
    policySnapshotTitle: "Politique réglementaire de juridiction"
  },
  de: {
    label: "DE",
    intlLocale: "de-DE",
    subtitle:
      "Open-Source-Ticketing zum Originalpreis (EU, UK, USA, Taiwan, Japan): verifizierbare Verlosung, treuhandfreier Zweitmarkt, DSGVO Art. 17 Löschung und Offline-Ed25519-Einlass.",
    actingIdentity: "Verifizierte Sitzung (OTP)",
    registerBtn: "+ Fan registrieren",
    closeBtn: "Schließen",
    gdprEraseBtn: "DSGVO Art. 17 löschen",
    tabExchange: "01 / Fairer Zweitmarkt",
    tabLottery: "02 / Verlosung",
    tabGate: "03 / FairPass & Einlass",
    tabTelemetry: "04 / Telemetrie & Audit",
    faceValueFrom: "Originalpreis ab",
    scalperEst: "Schwarzmarkt ca.",
    myTicketsTitle: "Meine Tickets & offizieller Originalpreis-Pool",
    myTicketsDesc: "Wiederverkauf ist systemseitig strikt auf 100% Originalpreis begrenzt.",
    returnToPoolBtn: "Zum Originalpreis einstellen",
    controlledTransferBtn: "Kontrollierter Transfer",
    waitlistTitle: "Anonyme FIFO-Warteliste & Auto-Kauf",
    waitlistDesc:
      "Zurückgegebene Tickets werden bot-sicher und treuhandfrei an die Warteliste vergeben.",
    autoBuyLabel: "Treuhandfreien Auto-Kauf aktivieren (SetupIntent / Token)",
    joinWaitlistBtn: "Warteliste beitreten",
    breakdownTitle: "Transparente Endpreis-Aufschlüsselung",
    faceValueLine: "Originalpreis",
    buyerPaysLine: "Endpreis Käufer",
    sellerReceivesLine: "Erstattung Verkäufer",
    organizerSubsidyLine: "Zahlungsgebühren (Veranstalter)",
    platformProfitLine: "Plattform-Gewinngebühr",
    lotteryTitle: "Verifizierbare Verlosung (Commit-Reveal)",
    auditDrawBtn: "Los-Fairness lokal prüfen (SHA-256)",
    gateWalletTitle: "Open FairPass Ticket-Wallet",
    gateScannerTitle: "Offline-Einlassscanner (Ed25519 + CRL)",
    offlineVerifyBtn: "1. Offline prüfen",
    onlineCheckInBtn: "2. Einlass verbuchen (Staff)",
    statFanSavings: "Ersparnis für Fans",
    statResales: "Fair-Value-Weiterverkäufe",
    statSubsidy: "Gebühren-Zuschuss",
    statAttendanceProfit: "Einlassquote / Profit",
    auditTrailTitle: "Unveränderliches Audit-Protokoll",
    policySnapshotTitle: "Rechtsraum- & Anti-Scalping-Regelwerk"
  },
  ja: {
    label: "日本語",
    intlLocale: "ja-JP",
    subtitle:
      "米国・欧州・英国・台湾・日本対応のオープンソース定価リセール基盤：本人確認抽選、エスクロー不要の自動返金再発行、GDPR対応、Ed25519オフライン入場認証。",
    actingIdentity: "認証済みセッション (OTP)",
    registerBtn: "+ 本人確認登録",
    closeBtn: "閉じる",
    gdprEraseBtn: "GDPR 第17条 消去",
    tabExchange: "01 / 定価リセール",
    tabLottery: "02 / 本人確認抽選",
    tabGate: "03 / FairPass・入場",
    tabTelemetry: "04 / 分析・監査ログ",
    faceValueFrom: "定価",
    scalperEst: "転売相場目安",
    myTicketsTitle: "保有チケット・公式定価リセール出品",
    myTicketsDesc: "転売価格は購入時の定価100%以下にシステムで強制制限されます。",
    returnToPoolBtn: "定価プールへ出品",
    controlledTransferBtn: "指定譲渡",
    waitlistTitle: "匿名FIFOキャンセル待ち・自動購入",
    waitlistDesc:
      "ボット買い占めを防ぐ匿名ウェイトリスト。事前決済枠により預り金リスクゼロで即時成立。",
    autoBuyLabel: "エスクロー不要の自動定価購入を有効化",
    joinWaitlistBtn: "キャンセル待ち登録",
    breakdownTitle: "総額表示リセール明細",
    faceValueLine: "券面定価",
    buyerPaysLine: "購入者支払総額",
    sellerReceivesLine: "出品者への返金額",
    organizerSubsidyLine: "主催者負担決済コスト",
    platformProfitLine: "プラットフォーム利益手数料",
    lotteryTitle: "検証可能フェア抽選 (Commit-Reveal)",
    auditDrawBtn: "ブラウザで抽選の公正性を検証 (SHA-256)",
    gateWalletTitle: "Open FairPass 動的チケット",
    gateScannerTitle: "会場オフライン入場スキャナー (Ed25519 + CRL)",
    offlineVerifyBtn: "1. オフライン署名検証",
    onlineCheckInBtn: "2. 入場確定 (スタッフ)",
    statFanSavings: "高額転売からの推定節約額",
    statResales: "定価リセール成立枚数",
    statSubsidy: "主催者決済コスト負担",
    statAttendanceProfit: "実入場率 / 手数料利益",
    auditTrailTitle: "改ざん不可監査台帳 (Append-Only)",
    policySnapshotTitle: "法域コンプライアンス設定"
  }
};
