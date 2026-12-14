/**
 * ネットでの「日時の変更・キャンセル」の締め切り（2026-12-14 院長の依頼。DECISIONS.md）
 *
 * 院長「直前キャンセルを防ぐためにネット上でのキャンセル、変更が一定期間以内はできないように
 *       マーケティングの観点から期間を設定してください」
 *
 * 決まり：**ご予約日の2日前まで**。前日と当日は、ネット（お知らせのリンク・予約ページ）では
 * 変更もキャンセルもできず、お電話で承る。
 *
 * 2日前にした理由（はじめの案「前日18時」は、院長の指摘で取り下げた）：
 * - 「慌ててキャンセル」を起こさない … 前日のお知らせ（予約システムが前日の朝8時に送る）より前に締め切る。
 *   お知らせに期限を書くと「今のうちに」とキャンセルを誘うので、お知らせには期限もリンクも入れない。
 *   期限は、予約を取ったとき（確定のお知らせ・予約ページ）に、決まりとして一度だけ伝える
 * - 穴埋めの時間 … ネットでのキャンセルは遅くとも2日前の夜までに出る＝前日まる1日を、空いた枠を埋めるのに使える
 * - 3日前より長くすると、2日先までを取った方が初めから変更できず、予約の入りやすさを落とし、電話が増える
 *
 * 締め切るのは予約システム（GAS v3.31〜 の patientReservationState_）。ここは、お知らせの文面を同じ決まりに
 * そろえるためのもの（締め切り前＝リンクと「いつまで」を書く／締め切り後＝リンクを出さず、お電話を案内する）。
 * **予約システムの締め切り（設定シートの changeCloseDays）と同じ値にする。どちらかを変えたら両方を直す。**
 * 日にちは日本時間で数える（動かしているサーバー・端末の時間帯によらない）。
 * `npx tsx tools/test-change-rule.mjs`
 */

/**
 * ネットで変更・キャンセルできる最後の日が、予約日の何日前か。
 * 2＝2日前まで（前日と当日はできない）／1＝前日まで（当日はできない）／0＝当日もできる（時間の前まで）
 */
export const CHANGE_CLOSE_DAYS: number = 2

const DAY_MS = 24 * 60 * 60 * 1000
const JST_MS = 9 * 60 * 60 * 1000
const YMD = /^(\d{4})-(\d{2})-(\d{2})$/

/** 'YYYY-MM-DD' を、その日の 0:00（UTC として数えた値）に。暦に無い日・形が違うものは null */
function dayStart(date?: string): number | null {
  const m = YMD.exec(String(date ?? ''))
  if (!m) return null
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  // 2026-02-31 のような、暦に無い日は受けつけない
  return new Date(ms).toISOString().slice(0, 10) === m[0] ? ms : null
}

/** 日本時間の今日 'YYYY-MM-DD' */
export function jstToday(now: Date = new Date()): string {
  return new Date(now.getTime() + JST_MS).toISOString().slice(0, 10)
}

/** ネットで変更・キャンセルできる最後の日 'YYYY-MM-DD'（予約日の2日前）。予約日の形が違えば '' */
export function changeLastDay(date?: string): string {
  const start = dayStart(date)
  return start === null ? '' : new Date(start - CHANGE_CLOSE_DAYS * DAY_MS).toISOString().slice(0, 10)
}

/**
 * いま、ネットで変更・キャンセルできる予約か（今日が、最後の日までか）。
 * 予約日が読めないときは false（リンクを出さず、お電話を案内する側へ）
 */
export function onlineChangeOpen(date?: string, now: Date = new Date()): boolean {
  const last = changeLastDay(date)
  return last !== '' && jstToday(now) <= last
}

/**
 * 最後の日の言い方。今日なら「本日」、ほかは「12月14日（月）」（うしろに「まで」を付けて使う）。
 * 予約日の形が違えば ''
 */
export function changeLastDayLabel(date?: string, now: Date = new Date()): string {
  const day = changeLastDay(date)
  if (!day) return ''
  if (day === jstToday(now)) return '本日'
  const [, month, dayOfMonth] = day.split('-').map(Number)
  const youbi = ['日', '月', '火', '水', '木', '金', '土'][new Date(`${day}T00:00:00Z`).getUTCDay()]
  return `${month}月${dayOfMonth}日（${youbi}）`
}

/** 締め切ったあとの期間の言い方（「前日と当日」）。文面で「◯◯は、お電話で」と使う */
export function changeClosedPeriodLabel(): string {
  if (CHANGE_CLOSE_DAYS <= 0) return ''
  if (CHANGE_CLOSE_DAYS === 1) return '当日'
  if (CHANGE_CLOSE_DAYS === 2) return '前日と当日'
  return `${CHANGE_CLOSE_DAYS - 1}日前から当日まで`
}

/** 決まりを一言で（画面・記録用）。「ご予約日の2日前まで」 */
export function changeRuleLabel(): string {
  if (CHANGE_CLOSE_DAYS <= 0) return 'ご予約の時間の前まで'
  return CHANGE_CLOSE_DAYS === 1 ? 'ご予約日の前日まで' : `ご予約日の${CHANGE_CLOSE_DAYS}日前まで`
}
