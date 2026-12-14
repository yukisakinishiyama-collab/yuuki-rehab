/**
 * 患者さんのLINEへ送る、予約の文面（画面の見本とサーバーの送信で共通）
 *
 * - 院内アプリの「LINEで予約日時を送る」と、LINE連携の方への自動のお知らせ（予約の確定・前日のお知らせ）で使う
 * - 「予約が確定しました」は、LINEで予約した方へ予約システムから届くもの（reservation-notify の patient-confirm）と同じ文面。
 *   reservation-notify にも同じ文面があるので、文面を変えるときは両方を直す
 * - 前日のお知らせは reservation-notify の patient-remind もこれを使う
 * - changeUrl（日時の変更・キャンセルを入力なしで開けるリンク。サーバーが lib/reservation-change-link.ts で作る）を
 *   渡すと、変更・キャンセルの案内がリンクつきになる。渡さなければ、今までどおり「このトークまたはお電話」
 *   （2026-11-16 院長の依頼：患者さんが予約ページで変更しようとして、電話番号の下4桁が通らなかった）
 * - ネットでの変更・キャンセルは、ご予約日の2日前まで（lib/reservation-change-rule.ts。2026-12-14 院長の依頼＝
 *   当日・直前のキャンセルと変更を減らす）。締め切り前のお知らせは、リンクに「いつまで」を書く。
 *   締め切りを過ぎた予約（前日・当日）のお知らせには、リンクを入れず、お電話を案内する
 *   （予約システムも v3.31〜 同じ日でリンクを閉じる）。前日のお知らせは、いつも締め切りのあとに届く
 *   ＝期限もリンクも書かない（期限を書くと「今のうちに」とキャンセルを誘うため。院長の指摘）
 */
import { DEFAULT_CLINIC_PROFILE, RESERVE_URL } from '@/lib/marketing/clinic'
import { CONSENT_KEYWORDS } from '@/lib/marketing/consent'
import { changeClosedPeriodLabel, changeLastDayLabel, onlineChangeOpen } from '@/lib/reservation-change-rule'

/** 外から来た文字を本文へ入れる前に、改行・制御文字を取り、長さをそろえる（文面のなりすまし防止） */
export function safeName(value?: string): string {
  return String(value ?? '')
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40)
}

/** 'yyyy-MM-dd' → 「M月D日（曜）」。形式が違えばそのまま返す */
export function formatDateJa(dateString?: string): string {
  if (!dateString || !/^\d{4}-\d{2}-\d{2}$/.test(dateString)) return dateString ?? ''
  const [year, month, day] = dateString.split('-').map(Number)
  const youbi = ['日', '月', '火', '水', '木', '金', '土'][new Date(year, month - 1, day).getDay()]
  return `${month}月${day}日（${youbi}）`
}

/** 予約番号として載せてよい形（英数字だけ）なら返す。違えば '' */
export function safeReservationNo(value?: string): string {
  const v = String(value ?? '')
  return /^[A-Za-z0-9]{1,12}$/.test(v) ? v : ''
}

/** 変更用のリンクとして載せてよいもの（予約ページの ?rsv=…&rk=… だけ）なら返す。違えば '' */
export function safeChangeUrl(value?: string): string {
  const v = String(value ?? '')
  return v.startsWith(`${RESERVE_URL}?rsv=`) && /^[A-Za-z0-9:/._?=&-]{1,300}$/.test(v) ? v : ''
}

/**
 * 変更・キャンセルの案内。
 * - 締め切りの前で、リンクがある … 「◯月◯日（曜）まで、こちらから」＋リンク＋「前日と当日は、お電話」
 * - 締め切りの前で、リンクが無い … 今までどおり「このトークまたはお電話」に、いつまでかを足す
 * - 締め切りを過ぎた（前日・当日） … リンクを入れず、お電話だけ
 */
function changeGuide(input: { changeUrl?: string; date?: string }, phone: string, closing: string, now: Date, again = false): string[] {
  if (!onlineChangeOpen(input.date, now)) return [`${again ? 'これからの' : ''}変更・キャンセルは、お電話（${phone}）でお願いします。`]
  const until = `${changeLastDayLabel(input.date, now)}まで`
  const url = safeChangeUrl(input.changeUrl)
  if (!url) return [`変更・キャンセルは、${until}に、このトークまたは`, `お電話（${phone}）へ${closing}`]
  return [
    again ? `もう一度変更・キャンセルするときは、${until}、こちらから` : `日時の変更・キャンセルは、${until}、こちらから（入力はいりません）`,
    url,
    `${changeClosedPeriodLabel()}は、お電話（${phone}）でお願いします。`,
  ]
}

/** 「ご予約ありがとうございます。以下の内容で確定しました」の文面 */
export function patientConfirmText(
  input: { name?: string; date?: string; time?: string; reservationNo?: string; changeUrl?: string },
  now: Date = new Date(),
): string {
  const name = safeName(input.name)
  const reservationNo = safeReservationNo(input.reservationNo)
  const when = `${formatDateJa(input.date)} ${String(input.time ?? '').slice(0, 5)}`.trim()
  return [
    `${name} 様`,
    '',
    'ゆうき整骨院です。ご予約ありがとうございます。',
    '以下の内容で確定しました。',
    '',
    `📅 日時：${when}〜`,
    reservationNo ? `🎫 予約番号：${reservationNo}` : undefined,
    '',
    ...changeGuide(input, DEFAULT_CLINIC_PROFILE.phone, 'お気軽にどうぞ。', now),
    '当日はお気をつけてお越しください😊',
  ]
    .filter((x): x is string => x !== undefined)
    .join('\n')
}

/** 「ご予約の日時を変更しました」の文面（患者さんが予約ページで日時を変えたとき） */
export function patientChangeText(
  input: {
    name?: string
    date?: string
    time?: string
    prevDate?: string
    prevTime?: string
    reservationNo?: string
    changeUrl?: string
  },
  now: Date = new Date(),
): string {
  const name = safeName(input.name)
  const reservationNo = safeReservationNo(input.reservationNo)
  const when = `${formatDateJa(input.date)} ${String(input.time ?? '').slice(0, 5)}`.trim()
  const before = input.prevDate ? `${formatDateJa(input.prevDate)} ${String(input.prevTime ?? '').slice(0, 5)}`.trim() : ''
  return [
    name ? `${name} 様` : undefined,
    name ? '' : undefined,
    'ゆうき整骨院です。ご予約の日時を変更しました。',
    '',
    `📅 新しい日時：${when}〜`,
    before ? `（変更前：${before}〜）` : undefined,
    reservationNo ? `🎫 予約番号：${reservationNo}` : undefined,
    '',
    ...changeGuide(input, DEFAULT_CLINIC_PROFILE.phone, 'どうぞ。', now, true),
    '当日はお気をつけてお越しください😊',
  ]
    .filter((x): x is string => x !== undefined)
    .join('\n')
}

/** 日本時間の明日 'YYYY-MM-DD' */
export function jstTomorrow(now = new Date()): string {
  return new Date(now.getTime() + (9 + 24) * 60 * 60 * 1000).toISOString().slice(0, 10)
}

/**
 * 前日のお知らせ（日時・場所・連絡の方法。施術の指示は入れない）。
 * 2026-12-14 院長の依頼（お知らせからのキャンセルを減らす）で、次の形にした：
 * - 「このお時間は、◯◯ 様のためにお取りしています」を入れる（枠を取ってあることを伝える。来院を強くすすめる言葉は入れない）
 * - 前日のお知らせは、ネットでの変更・キャンセルの締め切り（2日前まで）のあとに届く＝リンクも期限も書かず、
 *   「ご都合が悪くなったときは、お電話で」だけ（「キャンセル」の言葉と期限は、キャンセルを誘うので出さない）
 * - 締め切りの前に送る分（2日以上先の予約のお知らせ。ふだんは無い）だけ、確定のお知らせと同じ案内（リンクと「いつまで」）
 */
export function patientRemindText(input: { name?: string; date?: string; time?: string; reservationNo?: string; changeUrl?: string }, now = new Date()): string {
  const name = safeName(input.name)
  const reservationNo = safeReservationNo(input.reservationNo)
  const when = `${formatDateJa(input.date)} ${String(input.time ?? '').slice(0, 5)}`.trim()
  const tomorrow = input.date === jstTomorrow(now)
  const phone = DEFAULT_CLINIC_PROFILE.phone
  const guide = onlineChangeOpen(input.date, now)
    ? changeGuide(input, phone, 'どうぞ。', now)
    : [`ご都合が悪くなったときは、お電話（${phone}）でご連絡ください。`]
  return [
    name ? `${name} 様` : undefined,
    name ? '' : undefined,
    `ゆうき整骨院です。${tomorrow ? '明日の' : ''}ご予約のお知らせです。`,
    '',
    `📅 日時：${when}〜`,
    reservationNo ? `🎫 予約番号：${reservationNo}` : undefined,
    `📍 場所：${DEFAULT_CLINIC_PROFILE.address}（${DEFAULT_CLINIC_PROFILE.parking}）`,
    '',
    name ? `このお時間は、${name} 様のためにお取りしています。` : 'このお時間は、ご予約の方のためにお取りしています。',
    ...guide,
    '',
    `※このお知らせが不要な方は「${CONSENT_KEYWORDS.stopReservation}」と送ってください。`,
  ]
    .filter((x): x is string => x !== undefined)
    .join('\n')
}
