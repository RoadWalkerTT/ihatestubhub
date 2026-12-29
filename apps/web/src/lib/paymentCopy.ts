import type { UiStrings } from "./i18n";
import type { Checkout } from "./api";

export const checkoutWindowMs = 35 * 60_000;

const en = {
  events: "Events", create: "Create paid event", price: "Ticket price", test: "Test payments",
  intro: "One ticket per fan. Paid events use Stripe in test mode.",
  rule: "One ticket per fan. No transfers. Start checkout more than 35 minutes before the event. No real money moves.",
  cutoff: "Choose a start time more than 35 minutes from now.",
  badPrice: "Enter a price from 1.00 to 99,999.99 with up to two decimal places.",
  enter: "Enter lottery", won: "You won. Go to My Tickets to pay.", checkout: "Continue to Stripe",
  unavailable: "Checkout is unavailable. Check My Tickets for existing payments.",
  search: "Search by reference, event or status", more: "Show more",
  dashboard: "Payments", mine: "My payments", refresh: "Refresh payments", sync: "Check payment status",
  returnNote: "Check payment status before retrying. Returning from Stripe does not confirm or cancel a payment.",
  resume: "Resume checkout", cancel: "Cancel checkout", confirmCancel: "Confirm cancellation",
  refund: "Full refund", confirmRefund: "Confirm refund", refunded: "Refunds", frozen: "Frozen",
  refundNote: "A full refund blocks this ticket. Check the event, reference and amount before continuing.",
  empty: "No payments yet.", failure: "Could not confirm payment status. Refresh payments before retrying.",
  states: {
    CREATING: "Preparing checkout", OPEN: "Awaiting payment", PROCESSING: "Processing",
    EXPIRED: "Expired", CANCELLED: "Cancelled", PAID: "Paid", REFUND_PENDING: "Refund pending",
    REFUNDED: "Refunded", DISPUTED: "Disputed", LOST: "Dispute lost", REVIEW: "Needs review"
  } satisfies Record<Checkout["status"], string>
};

const labels: Record<string, typeof en> = {
  "en-US": en,
  "zh-TW": {
    events: "活動", create: "建立收費活動", price: "票價", test: "測試付款",
    intro: "每位球迷限取一張。收費活動使用 Stripe 測試模式。",
    rule: "每位球迷限取一張，不可轉讓。請在活動開始前超過 35 分鐘啟動結帳。測試不會實際扣款。",
    cutoff: "請選擇距離現在超過 35 分鐘的開始時間。", badPrice: "票價須介乎 1.00 至 99,999.99，最多兩位小數。",
    enter: "登記抽籤", won: "恭喜中籤！請到「我的門票」付款。", checkout: "前往 Stripe 結帳",
    unavailable: "暫時無法結帳，請到「我的門票」查看付款紀錄。",
    search: "搜尋交易編號、活動或付款狀態", more: "顯示更多",
    dashboard: "付款管理", mine: "我的付款", refresh: "更新付款紀錄", sync: "查詢付款狀態",
    returnNote: "請先查詢付款狀態再重試。從 Stripe 返回並不代表已付款或已取消付款。",
    resume: "繼續結帳", cancel: "取消結帳", confirmCancel: "確認取消",
    refund: "全額退款", confirmRefund: "確認退款", refunded: "退款總額", frozen: "已凍結",
    refundNote: "全額退款後門票將停用。請先核對活動、交易編號及金額。",
    empty: "暫無付款紀錄。", failure: "未能確認付款狀態，請先更新付款紀錄再重試。",
    states: {
      CREATING: "正在準備結帳", OPEN: "待付款", PROCESSING: "處理中", EXPIRED: "已過期",
      CANCELLED: "已取消", PAID: "已付款", REFUND_PENDING: "退款處理中", REFUNDED: "已退款",
      DISPUTED: "爭議中", LOST: "爭議敗訴", REVIEW: "待審核"
    }
  },
  "fr-FR": {
    events: "Événements", create: "Créer un événement payant", price: "Prix du billet", test: "Paiements de test",
    intro: "Un billet par personne. Les paiements utilisent Stripe en mode test.",
    rule: "Un billet non transférable par personne. Commencez le paiement plus de 35 minutes avant le début. Aucun débit réel.",
    cutoff: "Choisissez une heure de début dans plus de 35 minutes.", badPrice: "Prix de 1,00 à 99 999,99 avec deux décimales au maximum.",
    enter: "Participer au tirage", won: "Vous avez gagné. Payez dans Mes billets.", checkout: "Continuer sur Stripe",
    unavailable: "Paiement indisponible. Consultez vos paiements dans Mes billets.",
    search: "Rechercher par référence, événement ou statut", more: "Afficher plus",
    dashboard: "Paiements", mine: "Mes paiements", refresh: "Actualiser les paiements", sync: "Vérifier le paiement",
    returnNote: "Vérifiez le paiement avant de réessayer. Le retour depuis Stripe ne confirme ni ne supprime le paiement.",
    resume: "Reprendre le paiement", cancel: "Annuler le paiement", confirmCancel: "Confirmer l’annulation",
    refund: "Remboursement intégral", confirmRefund: "Confirmer le remboursement", refunded: "Remboursements", frozen: "Bloqué",
    refundNote: "Le remboursement intégral bloque le billet. Vérifiez l’événement, la référence et le montant.",
    empty: "Aucun paiement.", failure: "Paiement non confirmé. Actualisez les paiements avant de réessayer.",
    states: {
      CREATING: "Préparation", OPEN: "En attente de paiement", PROCESSING: "En cours", EXPIRED: "Expiré",
      CANCELLED: "Annulé", PAID: "Payé", REFUND_PENDING: "Remboursement en cours", REFUNDED: "Remboursé",
      DISPUTED: "Contesté", LOST: "Litige perdu", REVIEW: "À vérifier"
    }
  },
  "de-DE": {
    events: "Veranstaltungen", create: "Kostenpflichtiges Event erstellen", price: "Ticketpreis", test: "Testzahlungen",
    intro: "Ein Ticket pro Fan. Zahlungen laufen über Stripe im Testmodus.",
    rule: "Ein Ticket pro Fan, nicht übertragbar. Zahlung mehr als 35 Minuten vor Beginn starten. Keine echte Abbuchung.",
    cutoff: "Der Beginn muss mehr als 35 Minuten in der Zukunft liegen.", badPrice: "Preis von 1,00 bis 99.999,99 mit maximal zwei Nachkommastellen eingeben.",
    enter: "An der Verlosung teilnehmen", won: "Gewonnen! Bezahle unter Meine Tickets.", checkout: "Weiter zu Stripe",
    unavailable: "Zahlung nicht verfügbar. Prüfe die Zahlungen unter Meine Tickets.",
    search: "Nach Referenz, Veranstaltung oder Status suchen", more: "Mehr anzeigen",
    dashboard: "Zahlungen", mine: "Meine Zahlungen", refresh: "Zahlungen aktualisieren", sync: "Zahlungsstatus prüfen",
    returnNote: "Status vor erneutem Versuch prüfen. Die Rückkehr von Stripe bestätigt oder storniert keine Zahlung.",
    resume: "Zahlung fortsetzen", cancel: "Zahlung abbrechen", confirmCancel: "Abbruch bestätigen",
    refund: "Vollständig erstatten", confirmRefund: "Erstattung bestätigen", refunded: "Erstattungen", frozen: "Gesperrt",
    refundNote: "Eine vollständige Erstattung sperrt das Ticket. Bitte Event, Referenz und Betrag prüfen.",
    empty: "Noch keine Zahlungen.", failure: "Zahlungsstatus unbekannt. Vor erneutem Versuch Zahlungen aktualisieren.",
    states: {
      CREATING: "In Vorbereitung", OPEN: "Zahlung offen", PROCESSING: "In Bearbeitung", EXPIRED: "Abgelaufen",
      CANCELLED: "Storniert", PAID: "Bezahlt", REFUND_PENDING: "Erstattung ausstehend", REFUNDED: "Erstattet",
      DISPUTED: "Angefochten", LOST: "Streitfall verloren", REVIEW: "Prüfung erforderlich"
    }
  },
  "ja-JP": {
    events: "イベント", create: "有料イベントを作成", price: "チケット価格", test: "テスト決済",
    intro: "お一人様1枚。決済には Stripe のテストモードを使用します。",
    rule: "お一人様1枚、譲渡不可。開始まで35分を超える余裕を持って決済を開始してください。実際の請求はありません。",
    cutoff: "35分より後の開始日時を選んでください。", badPrice: "1.00〜99,999.99 の範囲で小数点以下2桁以内で入力してください。",
    enter: "抽選に申し込む", won: "当選しました。マイチケットでお支払いください。", checkout: "Stripe に進む",
    unavailable: "現在決済できません。マイチケットで決済状況をご確認ください。",
    search: "番号、イベント、ステータスで検索", more: "さらに表示",
    dashboard: "決済管理", mine: "決済履歴", refresh: "決済履歴を更新", sync: "決済状況を確認",
    returnNote: "Stripe から戻っても支払いやキャンセルは確定しません。再試行の前に決済状況を確認してください。",
    resume: "決済を再開", cancel: "決済をキャンセル", confirmCancel: "キャンセルを確定",
    refund: "全額返金", confirmRefund: "返金を確定", refunded: "返金額", frozen: "凍結中",
    refundNote: "全額返金するとチケットが使えなくなります。イベント、番号、金額をご確認ください。",
    empty: "決済はまだありません。", failure: "決済状況を確認できません。決済履歴を更新してから再試行してください。",
    states: {
      CREATING: "決済準備中", OPEN: "決済待ち", PROCESSING: "処理中", EXPIRED: "期限切れ",
      CANCELLED: "キャンセル済み", PAID: "支払済み", REFUND_PENDING: "返金待ち", REFUNDED: "返金済み",
      DISPUTED: "異議申立中", LOST: "異議申立敗訴", REVIEW: "要確認"
    }
  }
};

export const paymentCopy = (t: UiStrings) => labels[t.intlLocale] ?? en;
