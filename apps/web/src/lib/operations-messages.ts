import type { LocaleKey } from "./i18n";

// Columns follow this fixed order so missing translations fail type checking.
const column = { en: 0, "zh-TW": 1, fr: 2, de: 3, ja: 4 } as const satisfies Record<LocaleKey, number>;
const translations = {
  joinQueue: ["Join waitlist", "加入候補", "Rejoindre la liste", "Auf die Warteliste", "キャンセル待ちに登録"],
  resaleWaitlist: [
    "Join the waitlist for one ticket if a fan returns a seat.",
    "如有球迷退回座位，可候補一張門票。",
    "Inscrivez-vous pour une place si un billet est remis en vente.",
    "Lass dich für eine zurückgegebene Karte vormerken.",
    "再販売されるチケット1枚のキャンセル待ちに登録できます。"
  ],
  available: ["Available", "餘票", "Places libres", "Verfügbar", "残席"],
  limit: ["You can buy up to", "尚可購買", "Votre limite", "Dein Limit", "購入上限"],
  allocation: ["Ticket sales", "售票方式", "Vente de billets", "Ticketvergabe", "販売方法"],
  directSale: ["First come, first served", "先到先得", "Premier arrivé, premier servi", "Direktverkauf", "先着順"],
  buyTickets: ["Buy tickets", "立即購票", "Acheter", "Tickets kaufen", "チケット購入"],
  getTickets: ["Get free tickets", "免費領票", "Billets gratuits", "Gratis sichern", "無料で取得"],
  holdInfo: [
    "At checkout we hold tickets for up to 10 minutes or until the event starts. Late payments are refunded.",
    "結帳時最多留票 10 分鐘，開場即截止。逾時付款將退款。",
    "Réservation pendant 10 minutes maximum, jusqu’au début. Les paiements tardifs sont remboursés.",
    "Wir reservieren bis zu 10 Minuten, längstens bis zum Beginn. Verspätete Zahlungen werden erstattet.",
    "確保は決済開始から最長10分、開演までです。期限後の支払いは返金されます。"
  ],
  soldOut: ["Sold out", "已售罄", "Complet", "Ausverkauft", "完売"],
  selectionChanged: [
    "The price or availability changed. Check the selection again.",
    "票價或可購數量已變更，請重新確認。", "Le prix ou les disponibilités ont changé. Vérifiez votre choix.",
    "Preis oder Verfügbarkeit geändert. Bitte prüfe deine Auswahl.", "価格または残席が変わりました。選び直してください。"
  ],
  signInContinue: ["Sign in to continue", "登入並繼續", "Se connecter pour continuer", "Anmelden und weiter", "ログインして続く"],
  heldUntil: ["Held until", "留票至", "Réservé jusqu’à", "Reserviert bis", "確保期限"],
  releaseHold: ["Cancel reservation", "取消留票", "Annuler la réservation", "Reservierung stornieren", "予約を取り消す"],
  showTicket: ["View ticket", "查看票券", "Voir le billet", "Ticket anzeigen", "チケットを表示"],
  noTicket: ["No ticket issued", "未有出票", "Aucun billet émis", "Kein Ticket ausgestellt", "未発券"],
  REFUNDED: ["Refunded", "已退款", "Remboursé", "Erstattet", "返金済み"],
  eventLive: ["Event published", "活動已發布", "Événement publié", "Veranstaltung veröffentlicht", "イベントを公開しました"],
  getStarted: ["Get started", "開始設定", "Premiers pas", "Erste Schritte", "初期設定"],
  websiteStep: ["Website", "網站", "Site web", "Website", "サイト"],
  eventStep: ["First event", "首場活動", "Premier événement", "Erste Veranstaltung", "初めてのイベント"],
  gateLater: [
    "You can invite gate staff now or later.",
    "可以現在或稍後再邀請驗票員。",
    "Invitez votre équipe d’entrée maintenant ou plus tard.",
    "Du kannst dein Einlassteam jetzt oder später einladen.",
    "入場スタッフは今すぐ、または後から招待できます。"
  ],
  hiddenListing: [
    "New events are hidden on your website",
    "網站目前不會顯示新活動",
    "Les nouveaux événements sont masqués sur votre site",
    "Neue Veranstaltungen sind auf deiner Website ausgeblendet",
    "新しいイベントがサイトに表示されない設定です"
  ],
  enableListing: [
    "Open the site editor. Under “{region}”, enable {features}. Save and publish your changes to list the event.",
    "請在網站編輯器的「{region}」開啟「{features}」，儲存草稿並發布網站，讓訪客看到新活動。",
    "Dans l’éditeur, ouvrez « {region} » et activez {features}. Enregistrez et publiez le site pour afficher l’événement.",
    "Aktiviere im Website-Editor unter „{region}“ die Option {features}. Speichere und veröffentliche die Website, damit das Event sichtbar ist.",
    "サイト編集の「{region}」で「{features}」を有効にし、下書きを保存してサイトを公開してください。"
  ],
  chooseTemplate: [
    "Choose a website template",
    "選擇網站範本",
    "Choisissez un modèle de site",
    "Website-Vorlage auswählen",
    "サイトのテンプレートを選択"
  ],
  templateHint: [
    "You can change colors, artwork and copy in the site editor.",
    "您可以在網站編輯器中變更顏色、圖像與文案。",
    "Personnalisez les couleurs, les visuels et le texte dans l’éditeur.",
    "Farben, Bilder und Texte lassen sich im Website-Editor ändern.",
    "サイト編集で色、画像、文章を変更できます。"
  ],
  musicTemplate: ["Live music", "現場音樂", "Concerts", "Livemusik", "ライブ音楽"],
  musicAudience: [
    "Clubs and festivals",
    "音樂展演空間與音樂祭",
    "Clubs et festivals",
    "Clubs und Festivals",
    "ライブハウスとフェス"
  ],
  musicHeading: [
    "See you in the crowd",
    "現場見",
    "On se retrouve dans la foule",
    "Wir sehen uns vor der Bühne",
    "ライブ会場で会いましょう"
  ],
  musicIntro: [
    "Discover the next show and find tickets for a night of live music.",
    "探索下一場演出，為現場音樂之夜尋找門票。",
    "Découvrez les prochains concerts et trouvez vos billets pour une soirée musicale.",
    "Entdecke die nächsten Konzerte und finde Tickets für einen Abend voller Livemusik.",
    "次の公演を探して、ライブの夜を楽しむチケットを見つけましょう。"
  ],
  artsTemplate: ["Performing arts", "表演藝術", "Spectacle vivant", "Bühnenkunst", "舞台芸術"],
  artsAudience: [
    "Theaters and recitals",
    "劇院與獨奏會",
    "Théâtres et récitals",
    "Theater und Rezitale",
    "演劇とリサイタル"
  ],
  artsHeading: [
    "An evening on stage",
    "舞台之夜",
    "Une soirée en scène",
    "Ein Abend im Theater",
    "舞台を楽しむひととき"
  ],
  artsIntro: [
    "Explore the program, compare performance dates and plan your visit.",
    "瀏覽節目、比較演出日期並規劃行程。",
    "Consultez le programme, comparez les dates et préparez votre visite.",
    "Entdecke das Programm, vergleiche Termine und plane deinen Besuch.",
    "プログラムや公演日を確認して、ご来場の予定を立てましょう。"
  ],
  communityTemplate: ["Community", "社群活動", "Vie locale", "Gemeinschaft", "地域イベント"],
  communityAudience: [
    "Meetups and local events",
    "聚會與在地活動",
    "Rencontres et événements locaux",
    "Treffen und lokale Veranstaltungen",
    "交流会や地域の催し"
  ],
  communityHeading: [
    "Meet your neighbors",
    "與鄰里相聚",
    "Rencontrez vos voisins",
    "Triff deine Nachbarschaft",
    "地域の仲間と出会おう"
  ],
  communityIntro: [
    "Find local gatherings, workshops and activities to enjoy together.",
    "探索在地聚會、工作坊和各種同樂活動。",
    "Trouvez des rencontres, des ateliers et des activités près de chez vous.",
    "Finde Treffen, Workshops und Aktionen in deiner Nähe.",
    "地元の集まりやワークショップ、みんなで楽しめる催しを探しましょう。"
  ],
  websiteName: ["Website name", "網站名稱", "Nom du site", "Name der Website", "サイト名"],
  organization: ["Your organization", "您的組織", "Votre organisation", "Deine Organisation", "団体名"],
  keepDesign: [
    "Keep current design",
    "保留目前設計",
    "Garder le design actuel",
    "Aktuelles Design behalten",
    "現在のデザインを維持"
  ],
  openEditor: [
    "Open in site editor",
    "在編輯器中開啟",
    "Ouvrir dans l’éditeur",
    "Im Website-Editor öffnen",
    "サイト編集で開く"
  ],
  replaceDesign: [
    "Replace the theme, homepage text, banner and section order in the editor? You can undo this before saving.",
    "要取代編輯器中的主題、首頁文字、橫幅及區段順序嗎？儲存前可以復原。",
    "Remplacer le thème, le texte d’accueil, la bannière et l’ordre des sections ? Vous pouvez annuler avant d’enregistrer.",
    "Design, Startseitentext, Banner und Reihenfolge der Abschnitte ersetzen? Bis zum Speichern kannst du dies rückgängig machen.",
    "テーマ、トップページの文章、バナー、セクションの順番を置き換えますか？保存前なら元に戻せます。"
  ],
  templates: ["Templates", "範本", "Modèles", "Vorlagen", "テンプレート"],
  saveGuide: [
    "Review the preview and save your draft privately.",
    "確認預覽後儲存私人草稿。",
    "Vérifiez l’aperçu et enregistrez le brouillon privé.",
    "Prüfe die Vorschau und speichere den Entwurf privat.",
    "プレビューを確認し、非公開の下書きを保存してください。"
  ],
  publishGuide: [
    "Your draft is private. Publish it to update the public website.",
    "草稿尚未公開。發布後才會更新公開網站。",
    "Le brouillon est privé. Publiez-le pour mettre le site à jour.",
    "Der Entwurf ist privat. Veröffentliche ihn, um die Website zu aktualisieren.",
    "下書きは非公開です。公開するとサイトに反映されます。"
  ],
  nextEvent: [
    "Continue to event",
    "繼續設定活動",
    "Passer à l’événement",
    "Weiter zur Veranstaltung",
    "イベント設定へ"
  ],
  freeGuide: [
    "This event will be public and free. Choose a policy and check the start time before publishing.",
    "此活動將公開並免費入場。請選擇規則並確認開始時間。",
    "Cet événement sera public et gratuit. Vérifiez les règles et l’heure avant publication.",
    "Diese Veranstaltung ist öffentlich und kostenlos. Prüfe vor der Veröffentlichung die Regeln und die Uhrzeit.",
    "公開される無料イベントです。ポリシーを選択し、開始時刻を確認してください。"
  ],
  useEvent: [
    "Use an existing event",
    "選擇現有活動",
    "Choisir un événement existant",
    "Bestehende Veranstaltung wählen",
    "既存のイベントを使う"
  ],
  openTeam: [
    "Manage gate team",
    "管理驗票團隊",
    "Gérer l’équipe d’entrée",
    "Einlassteam verwalten",
    "入場スタッフを管理"
  ],
  inviteReady: [
    "Gate invitation ready",
    "驗票邀請已建立",
    "Invitation prête",
    "Einladung erstellt",
    "入場スタッフの招待を作成しました"
  ],
  shareStaff: [
    "Share the staff sign-in link privately. No email was sent.",
    "請私下分享員工登入連結。系統沒有寄送郵件。",
    "Partagez le lien de connexion en privé. Aucun e-mail n’a été envoyé.",
    "Teile den Anmeldelink vertraulich. Es wurde keine E-Mail gesendet.",
    "スタッフ用リンクを個別に共有してください。メールは送信されていません。"
  ],

  autoConsent: [
    "Save my payment method and charge me once, up to {total}, when one ticket in this tier becomes available. I can cancel in Tickets before a match.",
    "儲存付款方式。此票種有票時，自動扣款一次購買一張，最多 {total}。配對前可在票券頁取消。",
    "Enregistrer mon moyen de paiement et débiter une seule fois jusqu’à {total} pour une place de cette catégorie dès sa disponibilité. Annulation possible dans Billets avant attribution.",
    "Zahlungsmittel speichern und bei Verfügbarkeit einmalig bis zu {total} für eine Karte dieser Kategorie abbuchen. Bis zur Zuteilung unter Tickets kündbar.",
    "決済方法を保存し、この券種の空きが出たら1枚を上限 {total} で自動購入します。マッチング前にチケット画面で解除できます。"
  ],
  setupReady: [
    "Auto-Buy authorized",
    "已授權自動購票",
    "Achat automatique autorisé",
    "Automatischer Kauf genehmigt",
    "自動購入を承認済み"
  ],
  setupPending: [
    "Finish Auto-Buy setup",
    "完成自動購票設定",
    "Finaliser l’achat automatique",
    "Automatischen Kauf einrichten",
    "自動購入の設定を完了"
  ],
  cancelAuto: [
    "Cancel Auto-Buy",
    "取消自動購票",
    "Annuler l’achat automatique",
    "Automatischen Kauf stoppen",
    "自動購入を解除"
  ],
  autoFailed: [
    "Auto-Buy could not complete. You can rejoin the waitlist in Marketplace.",
    "自動購票未完成，可在市場重新加入候補。",
    "Achat automatique non abouti. Vous pouvez vous réinscrire à la liste d’attente.",
    "Automatischer Kauf fehlgeschlagen. Du kannst dich erneut auf die Warteliste setzen.",
    "自動購入できませんでした。マーケットでキャンセル待ちに再登録できます。"
  ],
  autoCancelled: [
    "Auto-Buy and waitlist entry cancelled",
    "已取消自動購票和候補",
    "Achat automatique et inscription annulés",
    "Automatischer Kauf und Wartelistenplatz storniert",
    "自動購入とキャンセル待ちを解除しました"
  ],
  resumePayment: ["Check payment", "查看付款", "Vérifier le paiement", "Zahlung prüfen", "決済を確認"],
  refundConfirmed: [
    "Refund confirmed",
    "已退款",
    "Remboursement confirmé",
    "Erstattung bestätigt",
    "返金確認済み"
  ],
  refundHeld: [
    "Refund pending",
    "退款處理中",
    "Remboursement en attente",
    "Erstattung ausstehend",
    "返金処理中"
  ],
  refundReview: [
    "Refund under review",
    "退款審查中",
    "Remboursement en examen",
    "Erstattung wird geprüft",
    "返金確認中"
  ],
  paymentPending: [
    "Payment is pending. Check your tickets again shortly.",
    "正在等待付款確認，請稍後再查看票券。",
    "Paiement en attente. Consultez vos billets dans quelques instants.",
    "Zahlung ausstehend. Prüfe deine Tickets in Kürze erneut.",
    "決済の確認待ちです。しばらくしてからチケットをご確認ください。"
  ],
  paymentRetry: [
    "Checkout was not completed. You can try again from your tickets.",
    "尚未完成付款，可從票券頁面重試。",
    "Paiement non finalisé. Vous pouvez réessayer depuis vos billets.",
    "Zahlung nicht abgeschlossen. Versuche es unter Tickets erneut.",
    "決済が完了していません。チケット画面からやり直せます。"
  ],
  exchangeUnavailable: [
    "Ticket exchange is unavailable with this payment provider.",
    "此付款服務暫不支援票券交換。",
    "L’échange est indisponible avec ce prestataire de paiement.",
    "Dieser Zahlungsanbieter unterstützt den Tickettausch derzeit nicht.",
    "この決済サービスではチケット交換を利用できません。"
  ],
  fanEnrollment: [
    "First visit? Verify your email to create a fan account.",
    "第一次來嗎？驗證電子郵件即可建立粉絲帳戶。",
    "Première visite ? Vérifiez votre adresse pour créer un compte fan.",
    "Neu hier? Bestätige deine E-Mail-Adresse, um ein Fankonto anzulegen.",
    "初めての方は、メールアドレスを確認するとファンアカウントが作成されます。"
  ],
  emailOnly: [
    "Allow entry with email verification alone (no SMS check)",
    "允許只驗證電子郵件（不驗證簡訊）",
    "Accepter la vérification par e-mail sans SMS",
    "Bestätigung per E-Mail ohne SMS zulassen",
    "メール認証のみでの参加を許可する（SMS 認証なし）"
  ],
  teamAccess: ["Team access", "團隊權限", "Accès de l’équipe", "Teamzugriff", "チーム権限"],
  role: ["Role", "角色", "Rôle", "Rolle", "役割"],
  SITE_DESIGNER: ["Website designer", "網站設計師", "Conception du site", "Webdesign", "サイトデザイナー"],
  EVENT_MANAGER: [
    "Event manager",
    "活動經理",
    "Gestion des événements",
    "Veranstaltungsleitung",
    "イベント管理者"
  ],
  GATE_SUPERVISOR: ["Gate supervisor", "驗票主管", "Supervision des entrées", "Einlassleitung", "入場責任者"],
  hosting: ["Hosting", "代管", "Hébergement", "Hosting", "ホスティング"],
  hostingAuto: ["Automatic payments", "自動付款", "Paiements automatiques", "Automatische Zahlungen", "自動支払い"],
  hostingSandbox: ["Stripe sandbox", "Stripe 測試環境", "Test Stripe", "Stripe-Testumgebung", "Stripe テスト環境"],
  hostingOn: [
    "Automatic payments on",
    "已啟用自動付款",
    "Paiements automatiques activés",
    "Automatische Zahlung aktiv",
    "自動支払い有効"
  ],
  hostingManual: ["Manual payments", "手動付款", "Paiements manuels", "Manuelle Zahlung", "手動支払い"],
  hostingAutoHelp: [
    "Use a test card only. Stripe handles card details. Turning off future payments leaves the plan and any payment in progress unchanged.",
    "僅限測試卡。卡片資料由 Stripe 處理。停用後，方案與處理中的付款不受影響。",
    "Utilisez une carte de test. Stripe gère ses données. La désactivation ne modifie ni le forfait ni les paiements en cours.",
    "Nur Testkarten verwenden. Stripe verarbeitet die Kartendaten. Abschalten ändert weder den Tarif noch laufende Zahlungen.",
    "テストカードのみ使用してください。カード情報は Stripe が管理します。停止しても契約や処理中の支払いには影響しません。"
  ],
  hostingConsent: [
    "I authorize {amount} each month starting {period} UTC on the card I just saved. The first payment can run immediately. I can turn this off here.",
    "我同意自 {period} UTC 起，每月以剛儲存的卡片支付 {amount}。首次付款可能立即進行，可在此停用。",
    "J’autorise le débit mensuel de {amount} dès {period} UTC sur la carte enregistrée. Le premier débit peut être immédiat. Je peux désactiver cette option ici.",
    "Ich erlaube ab {period} UTC monatlich {amount} von der gespeicherten Karte. Die erste Zahlung ist sofort möglich. Ich kann dies hier abschalten.",
    "{period} UTC から毎月 {amount} を保存したカードで支払うことに同意します。初回は即時決済の場合があります。ここで停止できます。"
  ],
  hostingStale: [
    "This setup cannot be approved. Cancel and start again.",
    "無法核准此設定。請取消後重試。",
    "Configuration invalide. Annulez et recommencez.",
    "Einrichtung ungültig. Abbrechen und neu starten.",
    "承認できません。キャンセルしてやり直してください。"
  ],
  hostingApprove: [
    "Approve monthly payments",
    "核准每月付款",
    "Autoriser les paiements mensuels",
    "Monatliche Zahlung bestätigen",
    "月額支払いを承認"
  ],
  hostingAdd: [
    "Set up with Stripe",
    "使用 Stripe 設定",
    "Configurer avec Stripe",
    "Mit Stripe einrichten",
    "Stripe で設定"
  ],
  hostingReplace: ["Update card", "更新卡片", "Changer de carte", "Karte ändern", "カードを変更"],
  hostingWithdraw: [
    "Turn off automatic payments",
    "停用自動付款",
    "Désactiver les paiements automatiques",
    "Automatische Zahlungen stoppen",
    "自動支払いを停止"
  ],
  hostingCheck: ["Check payment status", "查詢付款狀態", "Vérifier les paiements", "Zahlungsstatus prüfen", "支払い状況を確認"],
  hostingActionFailed: [
    "Couldn’t confirm this change. Refresh and check Stripe before retrying.",
    "無法確認此變更。請重新整理並檢查 Stripe 後重試。",
    "Modification non confirmée. Actualisez et vérifiez Stripe avant de réessayer.",
    "Änderung unbestätigt. Aktualisieren und Stripe vor erneutem Versuch prüfen.",
    "変更を確認できません。更新して Stripe を確認後、再試行してください。"
  ],
  hostingAction: [
    "Card authentication required",
    "需要卡片驗證",
    "Authentification requise",
    "Kartenbestätigung erforderlich",
    "カード認証が必要です"
  ],
  hostingContact: [
    "Contact your operator to check the original payment.",
    "請聯絡營運商確認原付款。",
    "Contactez votre hébergeur pour vérifier le paiement initial.",
    "Lassen Sie die ursprüngliche Zahlung vom Betreiber prüfen.",
    "元の決済について運営者にお問い合わせください。"
  ],
  hostingVerify: [
    "Authenticate with Stripe",
    "透過 Stripe 驗證",
    "Authentifier avec Stripe",
    "Bei Stripe bestätigen",
    "Stripe で認証"
  ],
  hostingDeclined: ["Payment declined", "付款遭拒", "Paiement refusé", "Zahlung abgelehnt", "支払い拒否"],
  hostingRetry: ["Retry payment", "重試付款", "Réessayer le paiement", "Erneut bezahlen", "支払いを再試行"],
  hostingProcessing: [
    "Awaiting payment confirmation",
    "等待付款確認",
    "En attente de confirmation",
    "Bestätigung ausstehend",
    "決済確認待ち"
  ],
  hostingAskRefund: ["Request refund", "申請退款", "Demander un remboursement", "Erstattung anfragen", "返金を申請"],
  hostingSubmitRefund: [
    "Send full refund request",
    "送出全額退款申請",
    "Demander un remboursement intégral",
    "Volle Erstattung anfragen",
    "全額返金を申請"
  ],
  hostingRequested: ["Refund requested", "已申請退款", "Remboursement demandé", "Erstattung angefragt", "返金申請済み"],
  hostingRefundPending: ["Refund pending", "退款處理中", "Remboursement en cours", "Erstattung ausstehend", "返金処理中"],
  hostingPartial: ["Partially refunded", "已部分退款", "Remboursement partiel", "Teilweise erstattet", "一部返金済み"],
  hostingRefunded: ["Refunded", "已退款", "Remboursé", "Erstattet", "返金済み"],
  hostingRefundFailed: [
    "Refund failed · Contact support",
    "退款失敗 · 請聯絡客服",
    "Échec du remboursement · Contactez le support",
    "Erstattung fehlgeschlagen · Support kontaktieren",
    "返金失敗 · サポートにご連絡ください"
  ],
  hostingDisputeCheck: [
    "Dispute detected · Contact your operator to verify the outcome",
    "偵測到爭議 · 請聯絡營運商確認結果",
    "Litige détecté · Contactez votre hébergeur pour vérifier le résultat",
    "Streitfall erkannt · Kontaktieren Sie den Betreiber, um das Ergebnis zu prüfen",
    "異議申し立てを検出しました。結果について運営者にお問い合わせください"
  ],
  hostingDispute: [
    "Dispute open · Contact your operator",
    "爭議待處理 · 請聯絡營運商",
    "Litige ouvert · Contactez votre hébergeur",
    "Streitfall offen · Betreiber kontaktieren",
    "異議申し立て中 · 運営者にご連絡ください"
  ],
  hostingReview: ["Dispute under review", "爭議審核中", "Litige en cours d’examen", "Streitfall in Prüfung", "異議審査中"],
  hostingWon: ["Dispute won", "爭議勝訴", "Litige gagné", "Streitfall gewonnen", "異議申し立て勝訴"],
  hostingLost: ["Dispute lost", "爭議敗訴", "Litige perdu", "Streitfall verloren", "異議申し立て敗訴"],
  hostingClosed: ["Dispute closed", "爭議已結束", "Litige clos", "Streitfall geschlossen", "異議申し立て終了"],
  hostingPlan: ["Monthly plan", "月費方案", "Forfait mensuel", "Monatstarif", "月額プラン"],
  hostingUsage: ["Events created", "已建立活動", "Événements créés", "Erstellte Veranstaltungen", "作成したイベント"],
  hostingNext: ["Next month", "下個月", "Mois prochain", "Nächster Monat", "翌月"],
  hostingEnds: ["No renewal", "不再續訂", "Sans renouvellement", "Keine Verlängerung", "更新なし"],
  hostingCanceled: ["Canceled", "已取消", "Résilié", "Gekündigt", "解約済み"],
  hostingPastDue: ["Past due", "逾期", "En retard", "Überfällig", "支払期限超過"],
  hostingInvoices: ["Hosting invoices", "代管帳單", "Factures d’hébergement", "Hosting-Rechnungen", "ホスティング請求書"],
  hostingDue: ["Due", "到期日", "Échéance", "Fällig", "支払期限"],
  hostingPaid: ["Paid", "已付款", "Payée", "Bezahlt", "支払済み"],
  hostingVoid: ["Void", "已作廢", "Annulée", "Storniert", "無効"],
  hostingOpen: ["Unpaid", "未付款", "À payer", "Unbezahlt", "未払い"],
  hostingHelp: [
    "Hosting is billed separately from ticket sales. Existing tickets, scanning and exports stay available.",
    "代管費與票款分開計費。現有票券、驗票及匯出功能仍可使用。",
    "L’hébergement est facturé séparément des ventes de billets. Les billets existants, le contrôle et les exports restent disponibles.",
    "Das Hosting wird getrennt vom Ticketverkauf abgerechnet. Bestehende Tickets, Einlass und Exporte bleiben verfügbar.",
    "ホスティング料金はチケット売上とは別に請求されます。既存のチケット、スキャン、エクスポートは引き続き利用できます。"
  ],
  hostingBlocked: [
    "New events are paused. Contact your hosting operator about your plan or outstanding invoices.",
    "暫時無法建立活動。請聯絡代管業者確認方案或未付帳單。",
    "La création d’événements est suspendue. Contactez votre hébergeur au sujet du forfait ou des factures impayées.",
    "Neue Veranstaltungen sind gesperrt. Wenden Sie sich wegen Ihres Tarifs oder offener Rechnungen an den Hosting-Anbieter.",
    "新規イベントの作成は停止中です。プランや未払いの請求について運営者にお問い合わせください。"
  ],
  hostingLimit: [
    "Monthly event limit reached. Try again next month (UTC) or contact your hosting operator.",
    "已達每月活動上限。請於下個月（UTC）重試或聯絡代管業者。",
    "Limite mensuelle atteinte. Réessayez le mois prochain (UTC) ou contactez votre hébergeur.",
    "Monatslimit erreicht. Versuchen Sie es nächsten Monat (UTC) erneut oder kontaktieren Sie den Hosting-Anbieter.",
    "今月のイベント上限に達しました。来月（UTC）に再試行するか、運営者にお問い合わせください。"
  ],
  hostingUnavailable: [
    "Hosting details are unavailable. Try again or contact your hosting operator.",
    "無法載入代管資料。請重試或聯絡代管業者。",
    "Détails de l’hébergement indisponibles. Réessayez ou contactez votre hébergeur.",
    "Hosting-Daten sind nicht verfügbar. Versuchen Sie es erneut oder kontaktieren Sie den Hosting-Anbieter.",
    "ホスティング情報を取得できません。再試行するか運営者にお問い合わせください。"
  ],
  FINANCE: ["Finance", "財務", "Finances", "Finanzen", "経理"],
  INACTIVE: ["Access removed", "已移除權限", "Accès retiré", "Zugriff entzogen", "アクセス停止"],
  draftHelp: [
    "Edit drafts and upload images. An administrator publishes or rolls back the site.",
    "編輯草稿及上傳圖片。由管理員發佈或還原網站。",
    "Modifier les brouillons et importer des images. Un administrateur publie ou restaure le site.",
    "Entwürfe bearbeiten und Bilder hochladen. Die Administration veröffentlicht Änderungen oder setzt sie zurück.",
    "下書きの編集と画像のアップロードができます。公開と復元は管理者が行います。"
  ],
  eventHelp: [
    "Create and publish events with a ticket price and capacity.",
    "設定票價和人數上限，建立並發佈活動。",
    "Créer et publier des événements avec un prix et une capacité.",
    "Veranstaltungen mit Preis und Kapazität erstellen und veröffentlichen.",
    "料金と定員を設定してイベントを作成・公開できます。"
  ],
  gateHelp: [
    "Assign gate staff, revoke assignments and review rejected scans.",
    "指派或撤銷驗票任務並審核遭拒的掃描紀錄。",
    "Affecter les agents, révoquer des accès et examiner les scans refusés.",
    "Einlasspersonal zuweisen, Zuweisungen widerrufen und abgelehnte Scans prüfen.",
    "入場スタッフの配置、割り当て解除、拒否された読み取りの確認ができます。"
  ],
  payments: ["Payment activity", "付款紀錄", "Activité des paiements", "Zahlungsaktivität", "決済履歴"],
  eventTotals: ["Event totals", "活動總計", "Totaux par événement", "Veranstaltungssummen", "イベント別集計"],
  open: ["Unresolved", "未解決", "En cours", "Offen", "未解決"],
  fulfillment: ["Issuance failed", "出票失敗", "Échec d’émission", "Ausgabe fehlgeschlagen", "発券失敗"],
  refunds: ["Open refunds", "未完成退款", "Remboursements ouverts", "Offene Erstattungen", "未完了の返金"],
  all: ["All activity", "所有紀錄", "Toute l’activité", "Alle Vorgänge", "すべて"],
  searchPayment: ["Event or reference", "活動或編號", "Événement ou référence", "Veranstaltung oder Referenz", "イベントまたは参照番号"],
  search: ["Search", "搜尋", "Rechercher", "Suchen", "検索"],
  clear: ["Clear", "清除", "Effacer", "Löschen", "クリア"],
  previous: ["Previous", "上一頁", "Précédent", "Zurück", "前へ"],
  next: ["Next", "下一頁", "Suivant", "Weiter", "次へ"],
  noPayments: ["No matching activity.", "沒有符合的紀錄。", "Aucun résultat.", "Keine passenden Vorgänge.", "該当する履歴はありません。"],
  noOpen: ["No unresolved payments or refunds.", "沒有未解決的付款或退款。", "Aucun paiement ou remboursement en attente.", "Keine offenen Zahlungen oder Erstattungen.", "未解決の決済や返金はありません。"],
  PRIMARY: ["Lottery purchase", "抽籤購票", "Achat par tirage au sort", "Kauf nach Auslosung", "抽選購入"],
  MANUAL: ["Resale", "轉售", "Revente", "Weiterverkauf", "リセール"],
  AUTO: ["Auto-Buy", "自動購票", "Achat automatique", "Automatischer Kauf", "自動購入"],
  SETUP: ["Auto-Buy limit", "自動購票上限", "Plafond d’achat automatique", "Kauflimit für automatischen Kauf", "自動購入上限"],
  REFUND: ["Seller refund", "賣方退款", "Remboursement du vendeur", "Erstattung an Verkäufer", "出品者への返金"],
  PENDING: ["Pending", "待確認", "En attente", "Ausstehend", "保留中"],
  FULFILLMENT_FAILED: ["Paid · issuance failed", "已付款 · 出票失敗", "Payé · échec d’émission", "Bezahlt · Ausgabe fehlgeschlagen", "支払済み · 発券失敗"],
  PAID: ["Paid", "已付款", "Payé", "Bezahlt", "支払済み"],
  EXPIRED: ["Expired", "已過期", "Expiré", "Abgelaufen", "期限切れ"],
  FAILED: ["Failed", "失敗", "Échec", "Fehlgeschlagen", "失敗"],
  READY: ["Authorized", "已授權", "Autorisé", "Autorisiert", "承認済み"],
  CANCELLED: ["Cancelled", "已取消", "Annulé", "Storniert", "キャンセル済み"],
  SCHEDULED: ["Scheduled", "已排程", "Planifié", "Geplant", "予定済み"],
  FROZEN_DISPUTE: ["Dispute hold", "爭議凍結", "Litige en cours", "Wegen Streitfall gesperrt", "異議申立中"],
  REFUND_REVIEW: ["Needs review", "需審核", "À examiner", "Prüfung erforderlich", "要確認"],
  REFUND_PENDING: ["Refund pending", "退款處理中", "Remboursement en attente", "Erstattung ausstehend", "返金処理中"],
  RELEASED: ["Refunded", "已退款", "Remboursé", "Erstattet", "返金済み"],
  reference: ["Reference", "編號", "Référence", "Referenz", "参照番号"],
  recheck: ["Recheck status", "重新確認狀態", "Revérifier le statut", "Status erneut prüfen", "状態を再確認"],
  checkProgress: ["Rechecking…", "重新確認中…", "Vérification…", "Prüfung läuft…", "再確認中…"],
  checkHelp: [
    "Rechecking can issue missing tickets for a verified payment. It never starts a charge or refund.",
    "重新確認已驗證的付款可補發票券，不會扣款或發起退款。",
    "La vérification peut émettre les billets manquants après confirmation du paiement. Elle ne déclenche aucun débit ni remboursement.",
    "Die Prüfung kann fehlende Tickets für bestätigte Zahlungen ausstellen. Sie löst keine Abbuchung oder Erstattung aus.",
    "決済が確認できると未発券のチケットを発行できます。新たな請求や返金は行いません。"
  ],
  refundHelp: [
    "Check the refund with the provider and replay the signed refund event before taking further action.",
    "請先向付款服務商確認退款，並重新傳送已簽署的退款事件。",
    "Vérifiez le remboursement auprès du prestataire et rejouez l’événement signé avant toute autre action.",
    "Erstattung beim Zahlungsanbieter prüfen und das signierte Erstattungsereignis erneut zustellen lassen.",
    "決済事業者で返金を確認し、署名済みの返金イベントを再送してください。"
  ],
  checkHistory: ["Recent rechecks", "最近重新確認紀錄", "Dernières vérifications", "Letzte Prüfungen", "最近の再確認"],
  STARTED: ["Started", "已開始", "Démarré", "Gestartet", "開始済み"],
  CHECKED: ["Checked", "已確認", "Vérifié", "Geprüft", "確認済み"],
  ERROR: ["Recheck failed", "重新確認失敗", "Échec de vérification", "Prüfung fehlgeschlagen", "再確認失敗"],
  operator: ["Operator", "操作員", "Opérateur", "Bearbeiter", "担当者"],
  financeHelp: [
    "View paid orders and settlement totals by event. Amounts are gross charges before refunds.",
    "按活動查看已付款訂單和結算總額。收款金額為退款前總額。",
    "Voir les commandes payées et les règlements par événement. Les montants facturés sont bruts avant remboursement.",
    "Bezahlte Bestellungen und Abrechnungen pro Veranstaltung ansehen. Die Beträge sind Bruttowerte vor Erstattungen.",
    "イベントごとに支払済みの注文と精算額を確認できます。請求額は返金前の合計です。"
  ],
  accessHelp: [
    "Assign one role per work address. Share the organizer sign-in link privately. Use Gate team for ticket scanners.",
    "每個工作信箱只能指派一個角色。請私下分享主辦方登入連結。驗票人員請至「驗票團隊」設定。",
    "Un rôle par adresse professionnelle. Partagez le lien de connexion en privé. Utilisez Équipe d’entrée pour les agents de contrôle.",
    "Eine Rolle pro Geschäftsadresse. Den Anmeldelink vertraulich teilen. Einlasskräfte unter „Einlassteam“ einrichten.",
    "業務用アドレスごとに1つの役割を設定し、主催者用ログインリンクを個別に共有してください。入場スタッフは「入場管理」で設定します。"
  ],
  addMember: ["Add member", "新增成員", "Ajouter un membre", "Mitglied hinzufügen", "メンバーを追加"],
  memberList: ["Company members", "公司成員", "Membres de l’organisation", "Teammitglieder", "メンバー一覧"],
  noMembers: [
    "No delegated roles yet.",
    "尚未指派角色。",
    "Aucun rôle attribué.",
    "Noch keine Rollen vergeben.",
    "役割はまだ割り当てられていません。"
  ],
  editAccess: ["Edit access", "編輯權限", "Modifier l’accès", "Zugriff ändern", "権限を編集"],
  newRole: ["New role", "新角色", "Nouveau rôle", "Neue Rolle", "新しい役割"],
  removeAccess: ["Remove access", "移除權限", "Retirer l’accès", "Zugriff entziehen", "アクセスを停止"],
  confirmAccess: [
    "Confirm change",
    "確認變更",
    "Confirmer la modification",
    "Änderung bestätigen",
    "変更を確定"
  ],
  accessWarning: [
    "This change ends current sessions and invalidates outstanding codes and registered passkeys.",
    "此變更會登出所有裝置，並使未使用的驗證碼和已註冊的通行密鑰失效。",
    "Cette action ferme les sessions et invalide les codes et clés d’accès existants.",
    "Diese Änderung beendet Sitzungen und macht offene Codes und registrierte Passkeys ungültig.",
    "現在のセッションを終了し、発行済みコードと登録済みパスキーを無効にします。"
  ],
  accessSaved: [
    "Access updated.",
    "權限已更新。",
    "Accès mis à jour.",
    "Zugriff aktualisiert.",
    "権限を更新しました。"
  ],
  memberConflict: [
    "Access changed. Refresh the list before editing.",
    "權限已有變更。請先更新成員清單。",
    "Accès modifié. Actualisez la liste avant de continuer.",
    "Zugriff geändert. Liste vor dem Bearbeiten aktualisieren.",
    "権限が変更されました。一覧を更新してください。"
  ],
  organizerLink: [
    "Organizer sign-in link",
    "主辦方登入連結",
    "Lien de connexion organisateur",
    "Anmeldelink für Veranstalter",
    "主催者ログインリンク"
  ],
  eventList: [
    "Company events",
    "公司活動",
    "Événements de l’organisation",
    "Veranstaltungen",
    "イベント一覧"
  ],
  paidOrders: ["Paid orders", "已付款訂單", "Commandes payées", "Bezahlte Bestellungen", "支払済み注文"],
  charged: ["Gross charges", "收款總額", "Montant brut facturé", "Bruttobetrag", "請求総額"],
  held: ["Pending settlements", "待結算款項", "Règlements en attente", "Offene Auszahlungen", "精算待ち"],
  disputed: [
    "Disputed settlements",
    "爭議款項",
    "Règlements contestés",
    "Strittige Auszahlungen",
    "異議申立中"
  ],
  noEvents: [
    "No events yet.",
    "尚無活動。",
    "Aucun événement.",
    "Noch keine Veranstaltungen.",
    "イベントはまだありません。"
  ],
  checkDevice: ["Test scanner", "測試掃描器", "Tester le lecteur", "Scanner testen", "スキャナーをテスト"],
  checkHint: [
    "Scan the sample on a second screen or a printout. This test runs on this device and never records entry.",
    "請掃描另一個螢幕或紙張上的測試碼。測試只在此裝置上進行，不會記錄入場。",
    "Scannez le modèle sur un autre écran ou sur papier. Ce test reste sur cet appareil et n’enregistre aucune entrée.",
    "Den Testcode auf einem zweiten Bildschirm oder einem Ausdruck scannen. Dieser lokale Test erfasst keinen Einlass.",
    "別の画面や印刷物に表示したテスト用コードを読み取ってください。この端末でのみテストし、入場は記録しません。"
  ],
  sampleCode: ["Test QR code", "測試用 QR 碼", "QR code de test", "Test-QR-Code", "テスト用QRコード"],
  downloadSample: [
    "Download test QR",
    "下載測試碼",
    "Télécharger le QR code",
    "Testcode herunterladen",
    "テスト用QRコードを保存"
  ],
  checkCamera: ["Camera", "相機", "Caméra", "Kamera", "カメラ"],
  checkReader: [
    "USB or Bluetooth reader",
    "USB 或藍牙掃描器",
    "Lecteur USB ou Bluetooth",
    "USB- oder Bluetooth-Scanner",
    "USB・Bluetoothリーダー"
  ],
  readerHint: [
    "Select the field, scan in keyboard mode, then press Enter if needed.",
    "請點選欄位，以鍵盤模式掃描，必要時按 Enter。",
    "Sélectionnez le champ, scannez en mode clavier et appuyez sur Entrée si nécessaire.",
    "Feld auswählen, im Tastaturmodus scannen und bei Bedarf die Eingabetaste drücken.",
    "入力欄を選択してキーボードモードで読み取り、必要に応じてEnterキーを押してください。"
  ],
  readerField: ["Reader input", "掃描器輸入欄", "Saisie du lecteur", "Scannereingabe", "リーダー入力欄"],
  checkInput: ["Check scan", "檢查掃描結果", "Vérifier le code", "Scan prüfen", "読み取りを確認"],
  cameraMatched: [
    "Camera read the test code correctly.",
    "相機已正確讀取測試碼。",
    "La caméra a bien lu le code de test.",
    "Die Kamera hat den Testcode richtig gelesen.",
    "カメラで正しく読み取れました。"
  ],
  readerMatched: [
    "Reader input matches the test code.",
    "掃描器輸入內容與測試碼相符。",
    "La saisie correspond au code de test.",
    "Die Eingabe stimmt mit dem Testcode überein.",
    "リーダーの入力がテスト用コードと一致しました。"
  ],
  checkFailed: [
    "Code did not match. Use the test QR and check the reader’s keyboard layout.",
    "內容不符。請使用測試碼並確認掃描器的鍵盤配置。",
    "Code différent. Utilisez le QR code de test et vérifiez la disposition du clavier du lecteur.",
    "Code stimmt nicht überein. Testcode verwenden und Tastaturlayout prüfen.",
    "コードが一致しません。テスト用QRコードとリーダーのキーボード配列を確認してください。"
  ],
  cameraHelp: [
    "Camera unavailable. Check HTTPS and camera permissions, then try again.",
    "無法使用相機。請確認 HTTPS 連線與相機權限後再試。",
    "Caméra indisponible. Vérifiez la connexion HTTPS et les autorisations, puis réessayez.",
    "Kamera nicht verfügbar. HTTPS und Kamerazugriff prüfen und erneut versuchen.",
    "カメラを使用できません。HTTPS接続とカメラの権限を確認してもう一度お試しください。"
  ],
  checkClose: ["Close test", "關閉測試", "Fermer le test", "Test schließen", "テストを閉じる"],
  studio: [
    "Organizer studio",
    "主辦方工作室",
    "Espace organisateur",
    "Veranstalterbereich",
    "主催者スタジオ"
  ],
  staff: ["Gate staff", "驗票人員", "Équipe de contrôle", "Einlasspersonal", "入場スタッフ"],
  editor: ["Site editor", "網站編輯器", "Éditeur du site", "Website-Editor", "サイト編集"],
  team: ["Gate team", "驗票團隊", "Équipe d’entrée", "Einlassteam", "入場管理"],
  signOut: ["Sign out", "登出", "Se déconnecter", "Abmelden", "ログアウト"],
  checking: [
    "Checking session…",
    "正在確認登入狀態…",
    "Vérification de la session…",
    "Anmeldung wird geprüft…",
    "ログイン状態を確認中…"
  ],
  sessionError: [
    "Unable to check your session.",
    "無法確認登入狀態。",
    "Impossible de vérifier la session.",
    "Anmeldung konnte nicht geprüft werden.",
    "ログイン状態を確認できません。"
  ],
  organizerLogin: [
    "Organizer sign-in",
    "主辦方登入",
    "Connexion organisateur",
    "Anmeldung für Veranstalter",
    "主催者ログイン"
  ],
  employeeLogin: [
    "Staff sign-in",
    "工作人員登入",
    "Connexion du personnel",
    "Anmeldung für Personal",
    "スタッフログイン"
  ],
  adminHint: [
    "Use your work email to access your company workspace.",
    "請使用工作信箱登入公司工作區。",
    "Utilisez votre adresse professionnelle pour accéder à votre espace.",
    "Mit der Geschäftsadresse im Arbeitsbereich anmelden.",
    "業務用メールアドレスで管理画面にログインしてください。"
  ],
  staffHint: [
    "Use the work address your organizer invited.",
    "請使用主辦方邀請的工作信箱。",
    "Utilisez l’adresse professionnelle invitée par l’organisateur.",
    "Verwenden Sie die dienstliche E-Mail-Adresse, an die die Einladung ging.",
    "主催者から招待された勤務先のメールアドレスを使用してください。"
  ],
  switchRole: [
    "Sign in with a different account to switch roles.",
    "請用其他帳號登入以切換身分。",
    "Changez de compte pour changer de rôle.",
    "Melden Sie sich für eine andere Rolle mit einem anderen Konto an.",
    "役割を切り替えるには別のアカウントでログインしてください。"
  ],
  useDemo: [
    "Use demo organizer",
    "使用示範主辦方帳號",
    "Utiliser le compte de démonstration",
    "Demokonto verwenden",
    "デモ主催者を使用"
  ],
  email: [
    "Work email",
    "工作信箱",
    "Adresse professionnelle",
    "Dienstliche E-Mail-Adresse",
    "勤務先のメールアドレス"
  ],
  code: ["Sign-in code", "登入驗證碼", "Code de connexion", "Anmeldecode", "ログインコード"],
  testCode: ["Test code", "測試驗證碼", "Code de test", "Testcode", "テストコード"],
  checkInbox: [
    "Check your inbox. The code expires in ten minutes.",
    "請查看收件匣，驗證碼十分鐘內有效。",
    "Consultez votre messagerie. Le code expire dans dix minutes.",
    "Prüfen Sie Ihr Postfach. Der Code ist zehn Minuten gültig.",
    "受信トレイをご確認ください。コードの有効期限は10分です。"
  ],
  newCode: [
    "Use another email or request a new code",
    "更換信箱或重新取得驗證碼",
    "Changer d’adresse ou demander un nouveau code",
    "Adresse ändern oder neuen Code anfordern",
    "メールアドレスを変更またはコードを再発行"
  ],
  signIn: ["Sign in", "登入", "Se connecter", "Anmelden", "ログイン"],
  requestCode: ["Request code", "取得驗證碼", "Demander un code", "Code anfordern", "コードを取得"],
  languageSelector: [
    "Workspace language",
    "工作區語言",
    "Langue de l’espace",
    "Sprache des Arbeitsbereichs",
    "管理画面の言語"
  ],
  cancel: ["Cancel", "取消", "Annuler", "Abbrechen", "キャンセル"],
  refresh: ["Refresh", "重新整理", "Actualiser", "Aktualisieren", "更新"],
  allGates: ["All gates", "所有閘口", "Toutes les entrées", "Alle Eingänge", "すべてのゲート"],
  yourAssignments: ["Your assignments", "我的驗票任務", "Vos affectations", "Ihre Einsätze", "担当ゲート"],
  invited: [
    "Invitation created. Share the staff link privately with the invited employee.",
    "邀請已建立。請私下將登入連結傳給受邀人員。",
    "Invitation créée. Transmettez le lien en privé à la personne invitée.",
    "Einladung erstellt. Senden Sie der eingeladenen Person den Link privat.",
    "招待を作成しました。対象のスタッフにログインリンクを個別に共有してください。"
  ],
  inviteStaff: [
    "Invite gate staff",
    "邀請驗票人員",
    "Inviter du personnel",
    "Einlasspersonal einladen",
    "入場スタッフを招待"
  ],
  assignmentHint: [
    "Give one work address access to one gate. The employee has 48 hours to accept.",
    "每次為一個工作信箱指派一個閘口。員工須在 48 小時內接受邀請。",
    "Affectez une adresse professionnelle à une entrée. La personne a 48 heures pour accepter.",
    "Weisen Sie einer dienstlichen Adresse einen Eingang zu. Die Einladung gilt 48 Stunden.",
    "勤務先のアドレスごとにゲートを1つ割り当てます。48時間以内に招待を承認してください。"
  ],
  staffEmail: [
    "Staff email",
    "員工信箱",
    "E-mail du personnel",
    "E-Mail der Einsatzkraft",
    "スタッフのメールアドレス"
  ],
  event: ["Event", "活動", "Événement", "Veranstaltung", "イベント"],
  gate: ["Gate ID", "閘口編號", "Identifiant de l’entrée", "Eingangskennung", "ゲートID"],
  invite: ["Create invitation", "建立邀請", "Créer une invitation", "Einladung erstellen", "招待を作成"],
  link: [
    "Staff sign-in link",
    "員工登入連結",
    "Lien de connexion du personnel",
    "Anmeldelink für Personal",
    "スタッフ用ログインリンク"
  ],
  linkHelp: [
    "Send this link yourself. Employees sign in with a one-time code. Use a separate address from a fan or organizer account.",
    "請自行分享連結。員工以一次性驗證碼登入，請勿使用觀眾或主辦方帳號的信箱。",
    "Transmettez ce lien vous-même. Le personnel se connecte avec un code à usage unique. Utilisez une adresse distincte de celle du public ou de l’organisateur.",
    "Versenden Sie den Link selbst. Die Anmeldung erfolgt per Einmalcode. Verwenden Sie eine andere Adresse als für Fan- oder Veranstalterkonten.",
    "このリンクはご自身で共有してください。スタッフはワンタイムコードでログインします。来場者や主催者とは別のメールアドレスをご利用ください。"
  ],
  reports: [
    "Scanner reports · {count} with outstanding scans",
    "驗票裝置回報 · {count} 筆回報有待處理紀錄",
    "Rapports des lecteurs · {count} avec des scans en attente",
    "Scannerberichte · {count} mit offenen Scans",
    "スキャナー報告 · 未処理の記録がある報告は{count}件"
  ],
  reportHint: [
    "Latest reports per gate and device. Offline devices may have further scans. Refresh after reconnecting.",
    "以下為各閘口及裝置的最新回報。離線裝置可能還有其他紀錄，請於重新連線後重新整理。",
    "Dernier rapport par entrée et appareil. Des scans peuvent rester hors ligne. Actualisez après la reconnexion.",
    "Letzter Bericht je Eingang und Gerät. Offlinegeräte können weitere Scans enthalten. Nach der Verbindung aktualisieren.",
    "各ゲートと端末の最新報告です。オフライン端末には未報告の記録がある場合があります。再接続後に更新してください。"
  ],
  device: ["Device", "裝置", "Appareil", "Gerät", "端末"],
  queued: [
    "{count} queued",
    "佇列中有 {count} 筆",
    "En attente · {count}",
    "In Warteschlange · {count}",
    "待機中 {count}件"
  ],
  retireScanner: ["Retire this scanner", "停用此掃描器", "Retirer ce scanner", "Scanner stilllegen", "この端末を停止"],
  scannerRetired: ["Scanner retired", "掃描器已停用", "Scanner retiré", "Scanner stillgelegt", "端末を停止しました"],
  retireHint: [
    "Moving servers? Reconnect, sync every scan and resolve any conflicts before retiring this device at this gate.",
    "準備遷移伺服器？請先連線、同步所有掃描並解決衝突，再停用此入口的裝置。",
    "Changement de serveur ? Reconnectez-vous, synchronisez les scans et réglez les conflits avant de retirer cet appareil à cette entrée.",
    "Serverwechsel? Vor der Stilllegung an diesem Eingang online gehen, alle Scans synchronisieren und Konflikte klären.",
    "サーバー移行時は、再接続してすべてのスキャンを同期し、競合を解決してからこのゲートの端末を停止してください。"
  ],
  retirePending: [
    "Sync this gate, ask a supervisor to review any earlier conflicts and retry after the next report.",
    "同步此入口，請主管審核先前的衝突，並在下次回報後重試。",
    "Synchronisez cette entrée, faites vérifier les conflits antérieurs et réessayez après le prochain rapport.",
    "Eingang synchronisieren, frühere Konflikte prüfen lassen und nach dem nächsten Bericht erneut versuchen.",
    "このゲートを同期し、過去の競合の確認を責任者に依頼して、次の報告後に再試行してください。"
  ],
  retireConfirm: [
    "Retire this scanner at this gate? The last device closes the assignment. Returning requires a new invitation.",
    "停用此入口的掃描器？最後一部裝置停用後將結束指派，需重新邀請。",
    "Retirer ce scanner ? Le dernier appareil clôt l’affectation. Il faudra une nouvelle invitation.",
    "Scanner stilllegen? Mit dem letzten Gerät endet die Zuweisung. Danach ist eine neue Einladung nötig.",
    "この端末を停止しますか？最後の端末で担当が終了し、再招待が必要になります。"
  ],
  lastSeen: ["Last seen", "最後連線", "Dernière connexion", "Zuletzt online", "最終接続"],
  reported: ["Reported", "回報時間", "Rapport du", "Gemeldet am", "報告日時"],
  reviewWait: [
    "Reviewed. Waiting for the device to reconnect.",
    "已審核，等待裝置重新連線。",
    "Examen terminé. En attente de reconnexion de l’appareil.",
    "Geprüft. Warten auf erneute Verbindung des Geräts.",
    "確認済みです。端末の再接続を待っています。"
  ],
  review: ["Review conflicts", "審核衝突", "Examiner les conflits", "Konflikte prüfen", "競合を確認"],
  reviewHint: [
    "Check the original entry with the gate lead. Acknowledging clears these rejected records when the scanner reconnects. It does not grant admission.",
    "請與閘口主管核對原始入場紀錄。確認後，裝置將於重新連線時清除這些遭拒紀錄。此操作不會核准入場。",
    "Vérifiez l’entrée initiale avec le responsable. La confirmation efface ces refus à la reconnexion du lecteur. Elle n’autorise aucune entrée.",
    "Prüfen Sie den ersten Einlass mit der Einlassleitung. Nach der Bestätigung werden die abgelehnten Scans beim nächsten Verbinden gelöscht. Es wird kein Einlass gewährt.",
    "元の入場記録を責任者と照合してください。確認後、端末の再接続時にこれらの拒否記録が消えます。入場は許可されません。"
  ],
  reviewed: [
    "Review recorded in the audit trail.",
    "審核結果已寫入稽核紀錄。",
    "Examen consigné dans le journal d’audit.",
    "Prüfung im Protokoll erfasst.",
    "確認結果を監査ログに記録しました。"
  ],
  acknowledge: [
    "Acknowledge rejected scans",
    "確認遭拒的驗票紀錄",
    "Confirmer les scans refusés",
    "Abgelehnte Scans bestätigen",
    "拒否された記録を確認"
  ],
  assignments: ["Assignments", "閘口指派", "Affectations", "Einsätze", "割り当て"],
  loading: ["Loading…", "載入中…", "Chargement…", "Wird geladen…", "読み込み中…"],
  none: [
    "No assignments yet.",
    "尚未指派閘口。",
    "Aucune affectation pour le moment.",
    "Noch keine Einsätze.",
    "割り当てはありません。"
  ],
  revoked: ["Revoked", "已撤銷", "Révoquée", "Widerrufen", "取り消し済み"],
  active: ["Active", "有效", "Active", "Aktiv", "有効"],
  expired: ["Expired", "已到期", "Expirée", "Abgelaufen", "期限切れ"],
  pending: ["Pending", "待接受", "En attente", "Ausstehend", "承認待ち"],
  acceptHint: [
    "Accept to start scanning.",
    "接受邀請後即可驗票。",
    "Acceptez pour commencer le contrôle.",
    "Einladung zum Scannen annehmen.",
    "承認するとスキャンを開始できます。"
  ],
  staffAccess: ["Staff access", "員工權限", "Accès du personnel", "Personalzugang", "スタッフ権限"],
  revokedNotice: [
    "Online gate access revoked.",
    "已撤銷線上驗票權限。",
    "Accès en ligne révoqué.",
    "Online-Zugang zum Eingang widerrufen.",
    "オンラインでのゲート権限を取り消しました。"
  ],
  confirmRevoke: [
    "Confirm revoke",
    "確認撤銷",
    "Confirmer la révocation",
    "Widerruf bestätigen",
    "取り消しを確定"
  ],
  revoke: ["Revoke", "撤銷", "Révoquer", "Widerrufen", "取り消す"],
  accepted: [
    "Invitation accepted.",
    "已接受邀請。",
    "Invitation acceptée.",
    "Einladung angenommen.",
    "招待を承認しました。"
  ],
  accept: ["Accept invitation", "接受邀請", "Accepter l’invitation", "Einladung annehmen", "招待を承認"],
  openScanner: ["Open scanner", "開啟驗票器", "Ouvrir le lecteur", "Scanner öffnen", "スキャナーを開く"],
  future: [
    "Choose a future date and time.",
    "請選擇未來的日期和時間。",
    "Choisissez une date et une heure à venir.",
    "Wählen Sie einen zukünftigen Termin.",
    "現在より後の日時を選択してください。"
  ],
  decimals: [
    "Check the number of decimal places for this currency.",
    "請確認此幣別的小數位數。",
    "Vérifiez les décimales de cette devise.",
    "Prüfen Sie die Nachkommastellen für diese Währung.",
    "この通貨の小数点以下の桁数を確認してください。"
  ],
  priceError: [
    "Check the ticket price.",
    "請確認票價。",
    "Vérifiez le prix du billet.",
    "Prüfen Sie den Ticketpreis.",
    "チケットの価格を確認してください。"
  ],
  created: [
    "Event created. Select it below to invite gate staff.",
    "已建立活動。請在下方選取活動以邀請驗票人員。",
    "Événement créé. Sélectionnez-le ci-dessous pour inviter le personnel.",
    "Veranstaltung erstellt. Wählen Sie sie unten aus, um Personal einzuladen.",
    "イベントを作成しました。下で選択してスタッフを招待してください。"
  ],
  createEvent: [
    "Create an event",
    "建立活動",
    "Créer un événement",
    "Veranstaltung erstellen",
    "イベントを作成"
  ],
  createHint: [
    "Create a public event with one ticket tier. Check the policy preset, currency and venue time before publishing.",
    "建立單一票種的公開活動。發布前請核對規則、幣別及場地當地時間。",
    "Créez un événement public avec un seul tarif. Vérifiez les règles, la devise et l’heure locale avant publication.",
    "Erstellen Sie eine öffentliche Veranstaltung mit einer Preiskategorie. Prüfen Sie die Regeln, die Währung und die Ortszeit vor der Veröffentlichung.",
    "券種が1つの公開イベントを作成します。公開前に規定、通貨、会場の現地時間をご確認ください。"
  ],
  eventName: ["Event name", "活動名稱", "Nom de l’événement", "Veranstaltungsname", "イベント名"],
  slug: ["Website slug", "網址代稱", "Identifiant dans l’URL", "URL-Kürzel", "URLの末尾"],
  slugHint: [
    "Use 2–101 lowercase letters (a–z), digits or hyphens. Start with a letter or digit.",
    "請輸入 2 至 101 個小寫英文字母、數字或連字號，並以字母或數字開頭。",
    "Utilisez 2 à 101 lettres minuscules (a–z), chiffres ou tirets. Commencez par une lettre ou un chiffre.",
    "Verwende 2–101 Kleinbuchstaben (a–z), Ziffern oder Bindestriche. Beginne mit einem Buchstaben oder einer Ziffer.",
    "半角英小文字・数字・ハイフンを2〜101文字で入力し、先頭は英数字にしてください。"
  ],
  slugTaken: [
    "Another event uses this address. Choose a different one.",
    "其他活動已使用這個網址，請選擇另一個。",
    "Cette adresse est déjà utilisée. Choisissez-en une autre.",
    "Diese Adresse ist bereits vergeben. Wähle eine andere.",
    "このURLは使用中です。別のURLを選んでください。"
  ],
  suggestSlug: ["Use suggested address", "使用建議網址", "Utiliser l’adresse proposée", "Vorschlag übernehmen", "推奨URLを使う"],
  ticketOptions: ["Ticket options", "票券設定", "Options du billet", "Ticketoptionen", "チケット設定"],
  city: ["City", "城市", "Ville", "Stadt", "市区町村"],
  venue: ["Venue", "場館", "Lieu", "Veranstaltungsort", "会場"],
  eventTimeZone: ["Event time zone", "活動時區", "Fuseau horaire de l’événement", "Zeitzone der Veranstaltung", "イベントのタイムゾーン"],
  invalidZone: [
    "Enter a time zone such as Asia/Hong_Kong.", "請輸入時區，例如 Asia/Hong_Kong。",
    "Indiquez un fuseau horaire comme Europe/Paris.", "Eine Zeitzone wie Europe/Berlin eingeben.",
    "Asia/Tokyo などのタイムゾーンを入力してください。"
  ],
  start: [
    "Start in the selected time zone",
    "開始時間（依所選時區）",
    "Début dans le fuseau sélectionné",
    "Beginn in der gewählten Zeitzone",
    "開始日時（選択したタイムゾーン）"
  ],
  clockGap: [
    "The clock skips this time. Choose another start time.",
    "時鐘調快後會略過此時間，請選擇其他開始時間。",
    "Le changement d’heure saute cet horaire. Choisissez une autre heure de début.",
    "Die Uhr überspringt diese Zeit. Bitte eine andere Startzeit wählen.",
    "時計が進むため、この時刻は存在しません。別の開始時刻を選択してください。"
  ],
  clockOverlap: [
    "The clock repeats this time. Which start do you mean?",
    "時鐘撥慢後會出現兩次此時間。活動在哪一次開始？",
    "Cet horaire se répète. Quel début souhaitez-vous ?",
    "Diese Uhrzeit kommt zweimal vor. Welcher Beginn ist gemeint?",
    "この時刻は2回あります。どちらの時刻に開始しますか？"
  ],
  chooseOccurrence: [
    "Choose a time and offset", "請選擇時間及時差", "Choisissez l’heure et le décalage",
    "Uhrzeit und Zeitversatz wählen", "時刻と時差を選択してください"
  ],
  policy: ["Policy preset", "規則範本", "Règles prédéfinies", "Regelvorlage", "規定のテンプレート"],
  choosePolicy: [
    "Choose a preset",
    "選擇範本",
    "Choisir des règles",
    "Vorlage auswählen",
    "テンプレートを選択"
  ],
  tier: ["Ticket tier", "票種", "Catégorie de billet", "Preiskategorie", "券種"],
  general: ["General admission", "一般入場", "Entrée générale", "Freie Platzwahl", "一般入場"],
  capacity: ["Capacity", "總票數", "Capacité", "Kapazität", "定員"],
  currency: ["Currency", "幣別", "Devise", "Währung", "通貨"],
  faceValue: ["Face value", "票面價格", "Valeur faciale", "Nennwert", "額面価格"],
  publishEvent: [
    "Publish event",
    "發布活動",
    "Publier l’événement",
    "Veranstaltung veröffentlichen",
    "イベントを公開"
  ],
  siteLoadError: [
    "Could not load the site. Sign in again or reload.",
    "無法載入網站。請重新登入或整理頁面。",
    "Chargement impossible. Reconnectez-vous ou rechargez la page.",
    "Website konnte nicht geladen werden. Melden Sie sich erneut an oder laden Sie die Seite neu.",
    "サイトを読み込めません。再ログインするかページを再読み込みしてください。"
  ],
  saved: [
    "Draft saved privately.",
    "已儲存私人草稿。",
    "Brouillon privé enregistré.",
    "Privater Entwurf gespeichert.",
    "非公開の下書きを保存しました。"
  ],
  published: [
    "Site published.",
    "網站已發布。",
    "Site publié.",
    "Website veröffentlicht.",
    "サイトを公開しました。"
  ],
  restored: [
    "Previous site restored.",
    "網站已還原至上一版。",
    "Version précédente restaurée.",
    "Vorherige Version wiederhergestellt.",
    "以前のバージョンを復元しました。"
  ],
  jsonSize: [
    "Choose a JSON file under 1 MiB.",
    "請選擇小於 1 MiB 的 JSON 檔。",
    "Choisissez un fichier JSON de moins de 1 Mio.",
    "Wählen Sie eine JSON-Datei unter 1 MiB.",
    "1 MiB以下のJSONファイルを選択してください。"
  ],
  emptyFile: [
    "This file is empty.",
    "檔案是空的。",
    "Ce fichier est vide.",
    "Die Datei ist leer.",
    "ファイルが空です。"
  ],
  imageSize: [
    "Choose an image under 1 MiB.",
    "請選擇小於 1 MiB 的圖片。",
    "Choisissez une image de moins de 1 Mio.",
    "Wählen Sie ein Bild unter 1 MiB.",
    "1 MiB以下の画像を選択してください。"
  ],
  imageFormat: [
    "Use a PNG, JPEG or WebP.",
    "請使用 PNG、JPEG 或 WebP 圖片。",
    "Utilisez une image PNG, JPEG ou WebP.",
    "Verwenden Sie PNG, JPEG oder WebP.",
    "PNG、JPEG、WebPの画像を使用してください。"
  ],
  imageError: [
    "Unable to read this image.",
    "無法讀取圖片。",
    "Impossible de lire cette image.",
    "Bild konnte nicht gelesen werden.",
    "この画像を読み込めません。"
  ],
  loadingSite: [
    "Loading site…",
    "正在載入網站…",
    "Chargement du site…",
    "Website wird geladen…",
    "サイトを読み込み中…"
  ],
  validation: [
    "Check {field} before saving.",
    "儲存前請檢查「{field}」。",
    "Vérifiez le champ « {field} » avant d’enregistrer.",
    "Prüfen Sie „{field}“ vor dem Speichern.",
    "保存前に「{field}」をご確認ください。"
  ],
  configuration: ["the configuration", "設定", "configuration", "Konfiguration", "設定"],
  undo: ["Undo", "復原", "Annuler", "Rückgängig", "元に戻す"],
  redo: ["Redo", "重做", "Rétablir", "Wiederholen", "やり直す"],
  importLabel: [
    "Import site configuration",
    "匯入網站設定",
    "Importer la configuration du site",
    "Website-Einstellungen importieren",
    "サイト設定を読み込む"
  ],
  importAction: ["Import", "匯入", "Importer", "Importieren", "読み込む"],
  importTheme: ["Apply theme file", "套用主題檔案", "Appliquer un fichier de thème", "Themendatei anwenden", "テーマファイルを適用"],
  invalidTheme: [
    "Choose a version 1 theme file containing only a theme and optional extensions.",
    "請選擇第 1 版主題檔案，只可包含主題及選用的擴充功能。",
    "Choisissez un fichier de thème de version 1 contenant uniquement le thème et ses éventuelles extensions.",
    "Wählen Sie eine Themendatei der Version 1, die nur das Thema und optionale Erweiterungen enthält.",
    "テーマと任意の拡張機能のみを含むバージョン 1 のテーマファイルを選択してください。"
  ],
  exportAction: ["Export JSON", "匯出 JSON", "Exporter en JSON", "JSON exportieren", "JSONを書き出す"],
  viewLive: [
    "View live site ↗",
    "檢視公開網站 ↗",
    "Voir le site en ligne ↗",
    "Website öffnen ↗",
    "公開サイトを表示 ↗"
  ],
  rollback: ["Roll back", "還原上一版", "Restaurer", "Zurücksetzen", "以前の版に戻す"],
  save: ["Save draft", "儲存草稿", "Enregistrer le brouillon", "Entwurf speichern", "下書きを保存"],
  publish: ["Publish", "發布", "Publier", "Veröffentlichen", "公開"],
  customize: ["Customize", "自訂網站", "Personnaliser", "Anpassen", "カスタマイズ"],
  useDefaults: ["Use defaults", "使用預設值", "Par défaut", "Standardwerte", "既定値を使用"],
  publicOnly: [
    "Use public content only. Save a draft to keep your edits. Exported JSON references uploaded files on this installation.",
    "僅使用可公開的內容。請儲存草稿以保留變更。匯出的 JSON 會引用此系統中的檔案。",
    "Utilisez des contenus publics. Enregistrez un brouillon pour garder vos modifications. Le JSON exporté référence les fichiers de cette installation.",
    "Verwenden Sie nur öffentliche Inhalte. Speichern Sie Ihre Änderungen als Entwurf. Der JSON-Export verweist auf Dateien dieser Installation.",
    "公開可能な内容のみ入力し、編集後は下書きを保存してください。書き出したJSONはこの環境のファイルを参照します。"
  ],
  desktop: ["Desktop", "電腦版", "Ordinateur", "Desktop", "デスクトップ"],
  mobile: ["Mobile", "手機版", "Mobile", "Mobil", "モバイル"],
  unsaved: [
    "Unsaved changes",
    "尚未儲存",
    "Modifications non enregistrées",
    "Ungespeicherte Änderungen",
    "未保存の変更"
  ],
  draft: ["Private draft", "私人草稿", "Brouillon privé", "Privater Entwurf", "非公開の下書き"],
  live: ["Live site", "公開網站", "Site en ligne", "Öffentliche Website", "公開中のサイト"],
  publishPrompt: [
    "Publish this draft?",
    "發布此草稿？",
    "Publier ce brouillon ?",
    "Diesen Entwurf veröffentlichen?",
    "この下書きを公開しますか？"
  ],
  rollbackPrompt: [
    "Restore the previous site?",
    "還原至上一版網站？",
    "Restaurer la version précédente ?",
    "Vorherige Website wiederherstellen?",
    "以前のサイトを復元しますか？"
  ],
  visibility: [
    "Visitors will see {site} on their next page load.",
    "訪客下次載入頁面時將看到「{site}」。",
    "Les visiteurs verront {site} au prochain chargement.",
    "Beim nächsten Laden der Seite sehen Besucher „{site}“.",
    "次にページを開いたときに「{site}」が表示されます。"
  ],
  changes: [
    "Changed settings ·",
    "變更的設定 ·",
    "Réglages modifiés ·",
    "Geänderte Einstellungen ·",
    "変更した設定 ·"
  ],
  noChanges: ["No changes", "無變更", "Aucune modification", "Keine Änderungen", "変更なし"],
  rollbackHint: [
    "This uses the single saved rollback. Any private draft stays available.",
    "將使用唯一保留的還原版本，私人草稿仍會保留。",
    "Cette restauration utilise la seule version précédente. Votre brouillon reste disponible.",
    "Sie verwenden die einzige gesicherte Vorversion. Ihr privater Entwurf bleibt erhalten.",
    "保存されている復元用の版は1つだけです。非公開の下書きは残ります。"
  ],
  confirmPublish: [
    "Confirm publish",
    "確認發布",
    "Confirmer la publication",
    "Veröffentlichung bestätigen",
    "公開を確定"
  ],
  confirmRollback: [
    "Confirm rollback",
    "確認還原",
    "Confirmer la restauration",
    "Wiederherstellung bestätigen",
    "復元を確定"
  ],
  preview: ["Website preview", "網站預覽", "Aperçu du site", "Website-Vorschau", "サイトのプレビュー"],
  harbor: ["Harbor", "海港", "Port", "Hafen", "港"],
  arena: ["Arena", "競技場", "Arène", "Arena", "アリーナ"],
  plum: ["Plum", "梅紫", "Prune", "Pflaume", "プラム"],
  grove: ["Grove", "森林", "Bosquet", "Hain", "木立"],
  headline: ["Headline", "主視覺", "En-tête", "Kopfbereich", "メイン見出し"],
  guarantees: ["Ticket guarantees", "購票保障", "Garanties", "Ticketgarantien", "チケット保証"],
  featured: [
    "Featured events",
    "精選活動",
    "Événements à la une",
    "Empfohlene Veranstaltungen",
    "注目のイベント"
  ],
  moveUp: [
    "Move {name} up",
    "將「{name}」上移",
    "Monter « {name} »",
    "„{name}“ nach oben",
    "「{name}」を上に移動"
  ],
  moveDown: [
    "Move {name} down",
    "將「{name}」下移",
    "Descendre « {name} »",
    "„{name}“ nach unten",
    "「{name}」を下に移動"
  ],
  logoPath: [
    "Logo URL or path",
    "標誌網址或路徑",
    "URL ou chemin du logo",
    "Logo-URL oder Pfad",
    "ロゴのURLまたはパス"
  ],
  bannerPath: [
    "Banner URL or path",
    "橫幅網址或路徑",
    "URL ou chemin de la bannière",
    "Banner-URL oder Pfad",
    "バナーのURLまたはパス"
  ],
  uploadLogo: ["Upload logo", "上傳標誌", "Importer le logo", "Logo hochladen", "ロゴをアップロード"],
  uploadBanner: [
    "Upload banner",
    "上傳橫幅",
    "Importer la bannière",
    "Banner hochladen",
    "バナーをアップロード"
  ],
  label: ["Label", "標籤", "Libellé", "Beschriftung", "ラベル"],
  url: ["Link URL", "連結網址", "URL du lien", "Link-URL", "リンク先URL"],
  removeLink: ["Remove link", "移除連結", "Supprimer le lien", "Link entfernen", "リンクを削除"],
  info: ["Info", "資訊", "Infos", "Info", "詳細"],
  addLink: ["Add link", "新增連結", "Ajouter un lien", "Link hinzufügen", "リンクを追加"],
  brand: ["Brand & theme", "品牌與主題", "Marque et thème", "Marke und Design", "ブランドとテーマ"],
  siteName: ["Site name", "網站名稱", "Nom du site", "Name der Website", "サイト名"],
  themes: ["Theme presets", "主題範本", "Thèmes prédéfinis", "Designvorlagen", "テーマのプリセット"],
  primary: ["Primary", "主色", "Couleur principale", "Primärfarbe", "メインカラー"],
  accent: ["Accent", "強調色", "Couleur d’accent", "Akzentfarbe", "アクセントカラー"],
  font: ["Typography", "字型", "Typographie", "Schrift", "書体"],
  radius: ["Corner radius ·", "圓角半徑 ·", "Rayon des angles ·", "Eckenradius ·", "角の丸み ·"],
  defaultFont: ["Default", "預設", "Par défaut", "Standard", "既定"],
  serif: ["Serif", "襯線體", "Avec empattement", "Serifenschrift", "明朝体"],
  system: ["System", "系統字型", "Système", "Systemschrift", "システム"],
  rounded: ["Rounded", "圓體", "Arrondie", "Abgerundet", "丸ゴシック"],
  homepage: ["Homepage", "首頁", "Page d’accueil", "Startseite", "ホームページ"],
  drag: [
    "Drag sections or use the arrows",
    "拖曳區塊或使用箭頭調整順序",
    "Faites glisser les blocs ou utilisez les flèches",
    "Abschnitte ziehen oder Pfeile verwenden",
    "ドラッグまたは矢印で並べ替え"
  ],
  eyebrow: ["Eyebrow", "標題上方短句", "Surtitre", "Dachzeile", "見出し上の文言"],
  heading: ["Heading", "標題", "Titre", "Überschrift", "見出し"],
  highlight: ["Highlight", "醒目文字", "Texte mis en valeur", "Hervorhebung", "強調テキスト"],
  description: ["Description", "說明", "Description", "Beschreibung", "説明"],
  navFooter: [
    "Navigation & footer",
    "導覽與頁尾",
    "Navigation et pied de page",
    "Navigation und Fußzeile",
    "ナビゲーションとフッター"
  ],
  menuLinks: ["Menu links", "選單連結", "Liens du menu", "Menülinks", "メニューリンク"],
  footerText: ["Footer text", "頁尾文字", "Texte du pied de page", "Fußzeilentext", "フッターのテキスト"],
  footerLinks: ["Footer links", "頁尾連結", "Liens du pied de page", "Fußzeilenlinks", "フッターリンク"],
  socialLinks: ["Social links", "社群連結", "Réseaux sociaux", "Soziale Netzwerke", "SNSリンク"],
  region: ["Features & region", "功能與地區", "Fonctions et région", "Funktionen und Region", "機能と地域"],
  wallet: ["Ticket wallet", "票券錢包", "Portefeuille de billets", "Ticket-Wallet", "チケットウォレット"],
  marketplace: ["Marketplace", "票券市場", "Marché", "Marktplatz", "マーケット"],
  lottery: ["Lottery", "抽籤", "Tirage au sort", "Verlosung", "抽選"],
  showOps: [
    "Venue Ops on public site",
    "在公開網站顯示場館營運",
    "Afficher les opérations sur le site public",
    "Einlassbereich öffentlich anzeigen",
    "公開サイトに会場管理を表示"
  ],
  staffHintLink: [
    "Staff can always use the separate /staff sign-in.",
    "工作人員仍可從 /staff 登入。",
    "Le personnel peut toujours se connecter via /staff.",
    "Das Personal kann sich jederzeit über /staff anmelden.",
    "スタッフは引き続き /staff からログインできます。"
  ],
  language: ["Language", "語言", "Langue", "Sprache", "言語"],
  currencyHint: [
    "The currency default applies to new events.",
    "預設幣別適用於新活動。",
    "La devise par défaut s’applique aux nouveaux événements.",
    "Die Standardwährung gilt für neue Veranstaltungen.",
    "既定の通貨は新規イベントに適用されます。"
  ],
  site: ["Site", "網站", "Site", "Website", "サイト"],
  theme: ["Theme", "主題", "Thème", "Design", "テーマ"],
  extensions: ["Homepage extensions", "首頁擴充功能", "Extensions de l’accueil", "Startseitenerweiterungen", "ホームページの拡張機能"],
  aboveHome: ["Top of homepage", "首頁頂部", "Haut de l’accueil", "Oben auf der Startseite", "ホームページ上部"],
  belowHome: ["Bottom of homepage", "首頁底部", "Bas de l’accueil", "Unten auf der Startseite", "ホームページ下部"],
  question: ["Question", "問題", "Question", "Frage", "質問"],
  answer: ["Answer", "回答", "Réponse", "Antwort", "回答"],
  removeExtension: ["Remove extension", "移除擴充功能", "Supprimer l’extension", "Erweiterung entfernen", "拡張機能を削除"],
  home: ["Home", "首頁", "Accueil", "Startseite", "ホーム"],
  eventArtwork: ["Event images", "活動圖片", "Images des événements", "Veranstaltungsbilder", "イベント画像"],
  navigation: ["Navigation", "導覽", "Navigation", "Navigation", "ナビゲーション"],
  footer: ["Footer", "頁尾", "Pied de page", "Fußzeile", "フッター"],
  features: ["Features", "功能", "Fonctions", "Funktionen", "機能"],
  tickets: ["Tickets", "票券", "Billets", "Tickets", "チケット"],
  account: ["Account", "帳號", "Compte", "Konto", "アカウント"],
  ops: ["Venue Ops", "場館營運", "Opérations", "Einlass", "会場管理"],
  invalidCode: [
    "The code is invalid or expired. Request a new code.",
    "驗證碼錯誤或已過期，請重新取得。",
    "Code incorrect ou expiré. Demandez un nouveau code.",
    "Code ungültig oder abgelaufen. Fordern Sie einen neuen an.",
    "コードが無効か期限切れです。再発行してください。"
  ],
  deliveryFailed: [
    "Could not send a code. Check the address or contact the organizer.",
    "無法傳送驗證碼，請確認信箱或聯絡主辦方。",
    "Envoi impossible. Vérifiez votre adresse ou contactez l’organisateur.",
    "Code konnte nicht gesendet werden. Prüfen Sie die Adresse oder wenden Sie sich an den Veranstalter.",
    "コードを送信できません。アドレスを確認するか主催者に連絡してください。"
  ],
  failed: [
    "Unable to complete the request. Check your connection and try again.",
    "無法完成操作，請檢查網路後再試。",
    "Échec de la requête. Vérifiez votre connexion et réessayez.",
    "Anfrage fehlgeschlagen. Prüfen Sie die Verbindung und versuchen Sie es erneut.",
    "処理できませんでした。接続を確認して再試行してください。"
  ],
  conflict: [
    "Another organizer updated the site. Export your changes and reload.",
    "其他主辦人員已更新網站，請先匯出變更，再重新載入。",
    "Le site a été modifié. Exportez vos changements et rechargez la page.",
    "Die Website wurde geändert. Exportieren Sie Ihre Änderungen und laden Sie die Seite neu.",
    "別の主催者が更新しました。変更を書き出して再読み込みしてください。"
  ],
  invalidFile: [
    "Invalid site configuration. Check the JSON file.",
    "網站設定無效，請檢查 JSON 檔。",
    "Configuration incorrecte. Vérifiez le fichier JSON.",
    "Ungültige Einstellungen. Prüfen Sie die JSON-Datei.",
    "サイト設定が無効です。JSONファイルを確認してください。"
  ],
  duplicate: [
    "This address already has an invitation or assignment at this gate.",
    "該信箱已有此閘口的邀請或指派。",
    "Cette adresse a déjà une invitation ou une affectation à cette entrée.",
    "Diese Adresse ist bereits für diesen Eingang eingeladen oder eingeteilt.",
    "このアドレスはすでにこのゲートに招待済みまたは割り当て済みです。"
  ],
  separate: [
    "Use a separate work address for this role.",
    "請為此身分使用另一個工作信箱。",
    "Utilisez une adresse professionnelle distincte pour ce rôle.",
    "Verwenden Sie eine eigene dienstliche Adresse für diese Rolle.",
    "この役割には別の勤務先メールアドレスを使用してください。"
  ],
  unavailable: [
    "Invitation expired or unavailable.",
    "邀請已過期或無法使用。",
    "Invitation expirée ou indisponible.",
    "Einladung abgelaufen oder nicht verfügbar.",
    "招待が期限切れか無効です。"
  ],
  noAccess: [
    "No active assignment for this event and gate.",
    "您沒有此活動及閘口的有效權限。",
    "Aucune affectation active à cette entrée pour cet événement.",
    "Kein aktiver Einsatz für diese Veranstaltung und diesen Eingang.",
    "このイベントとゲートへの有効な割り当てがありません。"
  ],
  changedReport: [
    "This report changed. Refresh before reviewing.",
    "回報已變更，請重新整理後再審核。",
    "Ce rapport a changé. Actualisez avant de l’examiner.",
    "Bericht geändert. Vor der Prüfung aktualisieren.",
    "報告が変わりました。更新してから確認してください。"
  ],
  sessionExpired: [
    "Sign in again to continue.",
    "請重新登入後繼續。",
    "Reconnectez-vous pour continuer.",
    "Bitte erneut anmelden.",
    "もう一度ログインしてください。"
  ],
  offline: [
    "Offline · Keep this tab open and save each verified scan to the queue.",
    "已離線 · 請保持此頁面開啟，驗證後逐筆暫存。",
    "Hors ligne · Gardez cet onglet ouvert et mettez chaque scan vérifié en attente.",
    "Offline · Lassen Sie diesen Tab geöffnet und speichern Sie geprüfte Scans in der Warteschlange.",
    "オフライン · このタブを開いたまま、確認した記録を1件ずつ保存してください。"
  ],
  checkEntry: ["Check entry status", "查詢入場紀錄", "Vérifier l’entrée", "Einlass prüfen", "入場記録を確認"],
  entryUncertain: [
    "No confirmation received. Hold entry and check the server before scanning again.",
    "未收到核銷確認。請暫停放行，先查詢入場紀錄再掃票。",
    "Confirmation non reçue. Suspendez l’entrée et vérifiez le serveur avant de scanner à nouveau.",
    "Bestätigung fehlt. Einlass anhalten und vor dem nächsten Scan den Server prüfen.",
    "入場確認が届いていません。入場を保留し、再スキャンの前に入場記録を確認してください。"
  ],
  entryMissing: [
    "No entry found yet. Ask a supervisor before retrying this ticket online. Offline entry is blocked.",
    "暫未查到入場紀錄。請先交由主管核對，此票只可在線上重新核銷，不能離線入場。",
    "Aucune entrée trouvée pour le moment. Consultez un responsable avant de réessayer en ligne. Entrée hors ligne bloquée.",
    "Noch kein Eintrag gefunden. Vor dem erneuten Online-Scan die Einlassleitung fragen. Offline-Einlass gesperrt.",
    "まだ入場記録がありません。責任者に確認のうえ、オンラインで再試行してください。オフライン入場はできません。"
  ],
  gateUnavailable: [
    "Cannot refresh gate data. Check the connection and try again.",
    "無法更新驗票資料。請檢查網絡連線後重試。",
    "Impossible d’actualiser les données de contrôle. Vérifiez la connexion et réessayez.",
    "Einlassdaten konnten nicht aktualisiert werden. Verbindung prüfen und erneut versuchen.",
    "入場データを更新できません。接続を確認して再試行してください。"
  ],
  verifiedAt: [
    "Gate data updated {time}",
    "驗票資料更新時間 {time}",
    "Données de contrôle actualisées à {time}",
    "Einlassdaten aktualisiert um {time}",
    "入場データの更新時刻 {time}"
  ],
  syncReady: [
    "Sync the queued scans before closing this gate.",
    "請先同步佇列再關閉閘口。",
    "Synchronisez les scans avant de fermer cette entrée.",
    "Synchronisieren Sie die Scans vor dem Schließen des Eingangs.",
    "このゲートを閉じる前に記録を同期してください。"
  ],
  blocked: [
    "Ticket already scanned. Refer the guest to a supervisor.",
    "此票已驗票，請交由主管處理。",
    "Billet déjà scanné. Adressez-vous au responsable.",
    "Ticket bereits gescannt. Bitte die Einlassleitung hinzuziehen.",
    "使用済みのチケットです。責任者に連絡してください。"
  ],
  invalidPass: [
    "Entry denied. Check the event and ask for the current pass.",
    "拒絕入場。請核對活動並出示最新票券。",
    "Entrée refusée. Vérifiez l’événement et demandez le billet en cours.",
    "Einlass abgelehnt. Veranstaltung prüfen und aktuellen Pass anfordern.",
    "入場できません。イベントを確認し、最新のチケットを提示してもらってください。"
  ],
  siteUpdateError: [
    "Review the event details and use a unique website slug.",
    "請確認活動資訊及網址代稱未重複。",
    "Vérifiez les détails et choisissez un identifiant d’URL unique.",
    "Details prüfen und ein eindeutiges URL-Kürzel verwenden.",
    "イベントの詳細を確認し、未使用のURLを指定してください。"
  ],
  slowDown: [
    "Too many attempts. Wait a minute and try again.",
    "嘗試次數過多，請稍候一分鐘再試。",
    "Trop de tentatives. Réessayez dans une minute.",
    "Zu viele Versuche. Versuchen Sie es in einer Minute erneut.",
    "試行回数が多すぎます。1分後に再試行してください。"
  ],
  notReady: [
    "Connect to load verification data before scanning offline.",
    "請先連線載入驗票資料，再進行離線驗票。",
    "Connectez-vous pour charger les données avant le contrôle hors ligne.",
    "Laden Sie zuerst die Prüfdaten über eine Verbindung.",
    "接続して検証データを読み込んでからオフラインでスキャンしてください。"
  ]
} satisfies Record<string, [string, string, string, string, string]>;

export type OperationsText = Record<keyof typeof translations, string>;

export function messagesFor(locale: LocaleKey): OperationsText {
  return Object.fromEntries(
    Object.entries(translations).map(([key, text]) => [key, text[column[locale]]])
  ) as OperationsText;
}
