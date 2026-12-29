import type { UiStrings } from "./i18n";

const en = {
  title: "Free events", free: "Free", direct: "Direct entry", results: "Lottery results", take: "Get free ticket",
  enter: "Enter free lottery", claim: "Claim free ticket", wallet: "View my tickets", refresh: "Refresh status",
  rules: "One ticket per fan. No payment or transfers. Claims close when the event starts.",
  pending: "You’re entered. Check My Tickets after the draw.",
  won: "You won. Claim your ticket in My Tickets before the event starts.",
  lost: "Not selected", closed: "Registration and claims have closed.", full: "Sold out",
  ready: "Your ticket is ready. Open My Tickets to show the QR code at the gate.",
  admitted: "Already admitted", login: "Sign in to continue", fan: "Sign in with a fan account to take part.",
  left: "Tickets left", capacity: "Capacity", failure: "Refresh the event and check My Tickets before trying again."
};

const copy: Record<string, typeof en> = {
  "en-US": en,
  "zh-TW": {
    title: "免費活動", free: "免費", direct: "直接取票", results: "抽籤結果", take: "領取免費門票", enter: "登記免費抽籤",
    claim: "領取免費門票", wallet: "查看我的門票", refresh: "更新狀態",
    rules: "每位球迷限取一張，毋須付款，不可轉讓。活動開始時截止領票。",
    pending: "已登記抽籤。開獎後請到「我的門票」查看結果。", won: "恭喜中籤！請在活動開始前到「我的門票」領票。",
    lost: "未中籤", closed: "登記及領票已截止。", full: "已額滿",
    ready: "已成功領票。入場時請開啟「我的門票」出示 QR 碼。", admitted: "已入場",
    login: "登入後繼續", fan: "請以球迷帳戶登入參加。", left: "剩餘門票", capacity: "名額",
    failure: "請更新活動狀態及查閱「我的門票」後再試。"
  },
  "fr-FR": {
    title: "Événements gratuits", free: "Gratuit", direct: "Accès direct", results: "Résultats du tirage", take: "Obtenir un billet gratuit",
    enter: "Participer au tirage gratuit", claim: "Retirer le billet gratuit", wallet: "Voir mes billets", refresh: "Actualiser",
    rules: "Un billet par personne, gratuit et non transférable. Retrait avant le début de l’événement.",
    pending: "Inscription confirmée. Consultez Mes billets après le tirage.",
    won: "Vous avez gagné. Retirez votre billet dans Mes billets avant le début de l’événement.",
    lost: "Non sélectionné", closed: "Inscriptions et retraits terminés.", full: "Complet",
    ready: "Billet disponible. Présentez le code QR dans Mes billets à l’entrée.", admitted: "Entrée validée",
    login: "Se connecter pour continuer", fan: "Connectez-vous avec un compte de spectateur.",
    left: "Billets restants", capacity: "Capacité", failure: "Actualisez la page et consultez Mes billets avant de réessayer."
  },
  "de-DE": {
    title: "Kostenlose Veranstaltungen", free: "Kostenlos", direct: "Direktvergabe", results: "Losergebnis", take: "Gratisticket sichern",
    enter: "An der Verlosung teilnehmen", claim: "Gratisticket abholen", wallet: "Meine Tickets ansehen", refresh: "Status aktualisieren",
    rules: "Ein kostenloses, nicht übertragbares Ticket pro Fan. Abholung bis zum Veranstaltungsbeginn.",
    pending: "Anmeldung bestätigt. Prüfe nach der Ziehung Meine Tickets.",
    won: "Gewonnen! Hole das Ticket vor Beginn unter Meine Tickets ab.",
    lost: "Nicht ausgelost", closed: "Anmeldung und Abholung beendet.", full: "Ausgebucht",
    ready: "Ticket verfügbar. Zeige am Einlass den QR-Code unter Meine Tickets.", admitted: "Eintritt erfolgt",
    login: "Zum Fortfahren anmelden", fan: "Bitte mit einem Fankonto anmelden.", left: "Verfügbare Tickets",
    capacity: "Kapazität", failure: "Bitte aktualisiere die Seite und prüfe Meine Tickets vor einem erneuten Versuch."
  },
  "ja-JP": {
    title: "無料イベント", free: "無料", direct: "先着順", results: "抽選結果", take: "無料チケットを取得", enter: "無料抽選に申し込む",
    claim: "無料チケットを受け取る", wallet: "マイチケットを見る", refresh: "状態を更新",
    rules: "お一人様1枚限り。無料、譲渡不可。開演時に受け取りを締め切ります。",
    pending: "申し込み済みです。抽選後にマイチケットをご確認ください。",
    won: "当選しました。開演前にマイチケットからお受け取りください。",
    lost: "落選", closed: "受付と受け取りは終了しました。", full: "満席",
    ready: "発券済みです。入場時にマイチケットのQRコードを提示してください。", admitted: "入場済み",
    login: "ログインして続ける", fan: "ファンアカウントでログインしてください。",
    left: "残り枚数", capacity: "定員", failure: "再試行の前に画面を更新し、マイチケットをご確認ください。"
  }
};

export function freeCopy(t: UiStrings) {
  return copy[t.intlLocale] ?? en;
}
