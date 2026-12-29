import type { LocaleKey } from "./i18n";

const en = {
  title: "Free events", create: "Create free event", refresh: "Refresh events",
  intro: "One free ticket per fan. Registration and claims close when the event starts.",
  name: "Event name", venue: "Venue", city: "City", start: "Start at venue", zone: "Venue time zone",
  capacity: "Capacity", allocation: "Allocation", direct: "Direct entry", lottery: "Lottery",
  cancel: "Cancel", save: "Save draft", draft: "Draft", publish: "Publish event", published: "Published",
  review: "Review the draft before publishing. Fans cannot see it yet.",
  visit: "View event", staff: "Invite staff to a published event in the gate staff section below.",
  entries: "Entries", allocated: "Allocated", closed: "Claims closed",
  draw: "Draw lottery", drawn: "Draw complete", confirm: "Confirm draw",
  drawWarning: "Drawing closes registration immediately. Winners must claim their tickets before the event starts.",
  badInput: "Enter an event name, venue and city.",
  badTime: "Choose a future time and a valid venue time zone. Avoid skipped or repeated hours during clock changes.",
  loadError: "Could not load events. Refresh the list to try again.",
  updateError: "Could not confirm the change. Refresh events before trying again."
};

export const freeEventLabels: Record<LocaleKey, typeof en> = {
  en,
  "zh-TW": {
    title: "免費活動", create: "建立免費活動", refresh: "重新整理活動",
    intro: "每人限領一張免費門票。活動開始時停止登記及領票。",
    name: "活動名稱", venue: "場館", city: "城市", start: "開始時間（場館當地）", zone: "場館時區",
    capacity: "名額", allocation: "派票方式", direct: "直接取票", lottery: "抽籤",
    cancel: "取消", save: "儲存草稿", draft: "草稿", publish: "發佈活動", published: "已發佈",
    review: "發佈前請核對草稿內容。球迷目前看不到這場活動。",
    visit: "查看活動", staff: "發佈活動後，可在下方的驗票員區邀請工作人員。",
    entries: "登記人數", allocated: "已分配", closed: "已截止領票",
    draw: "進行抽籤", drawn: "已完成抽籤", confirm: "確認抽籤",
    drawWarning: "抽籤會立即截止登記。中籤者須在活動開始前領票。",
    badInput: "請填寫活動名稱、場館及城市。",
    badTime: "請選擇未來的時間及有效的場館時區，並避開夏令時間轉換時跳過或重複的時段。",
    loadError: "未能載入活動，請重新整理活動清單。",
    updateError: "未能確認變更，請先重新整理活動清單再試。"
  },
  fr: {
    title: "Événements gratuits", create: "Créer un événement gratuit", refresh: "Actualiser les événements",
    intro: "Un billet gratuit par personne. Les inscriptions et le retrait des billets prennent fin au début de l’événement.",
    name: "Nom de l’événement", venue: "Lieu", city: "Ville", start: "Début en heure locale", zone: "Fuseau horaire du lieu",
    capacity: "Capacité", allocation: "Attribution", direct: "Accès direct", lottery: "Tirage au sort",
    cancel: "Annuler", save: "Enregistrer le brouillon", draft: "Brouillon", publish: "Publier l’événement", published: "Publié",
    review: "Vérifiez le brouillon avant publication. Le public ne peut pas encore le voir.",
    visit: "Voir l’événement", staff: "Après publication, invitez les agents d’accueil dans la rubrique ci-dessous.",
    entries: "Inscriptions", allocated: "Billets attribués", closed: "Retrait terminé",
    draw: "Lancer le tirage", drawn: "Tirage terminé", confirm: "Confirmer le tirage",
    drawWarning: "Le tirage clôt les inscriptions immédiatement. Les gagnants doivent retirer leurs billets avant le début.",
    badInput: "Saisissez le nom de l’événement, le lieu et la ville.",
    badTime: "Choisissez une heure future et un fuseau valide. Évitez les heures supprimées ou répétées au changement d’heure.",
    loadError: "Impossible de charger les événements. Actualisez la liste.",
    updateError: "La modification n’a pas pu être confirmée. Actualisez la liste avant de réessayer."
  },
  de: {
    title: "Kostenlose Veranstaltungen", create: "Kostenlose Veranstaltung erstellen", refresh: "Veranstaltungen aktualisieren",
    intro: "Ein kostenloses Ticket pro Person. Anmeldung und Abholung enden bei Veranstaltungsbeginn.",
    name: "Veranstaltungsname", venue: "Veranstaltungsort", city: "Stadt", start: "Beginn in Ortszeit", zone: "Zeitzone des Veranstaltungsorts",
    capacity: "Kapazität", allocation: "Vergabe", direct: "Direktvergabe", lottery: "Verlosung",
    cancel: "Abbrechen", save: "Entwurf speichern", draft: "Entwurf", publish: "Veröffentlichen", published: "Veröffentlicht",
    review: "Prüfen Sie den Entwurf vor der Veröffentlichung. Er ist noch nicht öffentlich sichtbar.",
    visit: "Veranstaltung ansehen", staff: "Laden Sie nach der Veröffentlichung unten das Einlasspersonal ein.",
    entries: "Anmeldungen", allocated: "Vergeben", closed: "Abholung beendet",
    draw: "Verlosung starten", drawn: "Verlosung beendet", confirm: "Verlosung bestätigen",
    drawWarning: "Die Verlosung schließt die Anmeldung sofort. Gewinner müssen ihre Tickets vor Beginn abholen.",
    badInput: "Geben Sie den Veranstaltungsnamen, den Ort und die Stadt ein.",
    badTime: "Wählen Sie eine zukünftige Uhrzeit und eine gültige Zeitzone. Vermeiden Sie übersprungene oder doppelte Stunden bei der Zeitumstellung.",
    loadError: "Veranstaltungen konnten nicht geladen werden. Aktualisieren Sie die Liste.",
    updateError: "Änderung nicht bestätigt. Aktualisieren Sie die Liste vor einem erneuten Versuch."
  },
  ja: {
    title: "無料イベント", create: "無料イベントを作成", refresh: "イベントを更新",
    intro: "無料チケットはお一人様1枚です。イベント開始時に申込と受け取りを締め切ります。",
    name: "イベント名", venue: "会場", city: "都市", start: "開演日時（会場の現地時間）", zone: "会場のタイムゾーン",
    capacity: "定員", allocation: "配布方法", direct: "先着順", lottery: "抽選",
    cancel: "キャンセル", save: "下書きを保存", draft: "下書き", publish: "イベントを公開", published: "公開済み",
    review: "公開前に下書きを確認してください。まだ一般には表示されません。",
    visit: "イベントを見る", staff: "公開後、下の入場スタッフ欄からスタッフを招待できます。",
    entries: "申込数", allocated: "割当済み", closed: "受取終了",
    draw: "抽選する", drawn: "抽選完了", confirm: "抽選を確定",
    drawWarning: "抽選と同時に申込を締め切ります。当選者はイベント開始前にチケットを受け取る必要があります。",
    badInput: "イベント名、会場、都市を入力してください。",
    badTime: "有効なタイムゾーンと未来の日時を指定してください。夏時間の切り替えで存在しない時刻や重複する時刻は選べません。",
    loadError: "イベントを読み込めません。リストを更新してください。",
    updateError: "変更を確認できません。リストを更新してから再度お試しください。"
  }
};
