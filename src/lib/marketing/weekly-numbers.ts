/**
 * 毎週月曜の朝、院長の LINE へ「集客の数字」を1通（純粋な関数。サーバー・テストで同じ）
 *
 * 2026-11-30 週次点検で決めた：院長の依頼「常に集客に動いてください」（2026-11-12）の点検が、
 * 3週続けて院内アプリのパスワードで止まり、数字を読めなかった。院長が毎週の数字を LINE で見られるように、
 * 院長の LINE だけへ、数字だけを送る（患者さんのお名前などは入らない。患者さんへは何も送らない）。
 *
 * - ホームページの検索（Search Console）・Google マップ（ビジネスプロフィール）は、直近28日とその前の28日（数字は2〜3日遅れ）
 * - 予約（予約システムの受付）は、きのうまでの7日とその前の7日（流入元ごと）
 * - 公式LINE（2026-12-15。院長「公式lineが稼働しだしましたので集客及び継続率をあげる政策を」）は、友だち・ブロック（LINE の集計。7日前と）、
 *   今月の通数、この7日の前日のお知らせ（届いた・送れなかった）、ご来院が空いた方へのご連絡（LINE・チャット）。数だけ
 * - 送れなかった週は、同じ日のうちに1時間あけて、あと3回まで送り直す（weeklyNumbersRetryDue）
 */
import type { GscReport } from './gsc'
import type { GbpPerformance } from './gbp-performance'
import type { BookingStatRow } from './booking-stats'
import { sourceLabel } from './booking-stats-labels'

export const WEEKLY_NUMBERS_WEEKDAY = 1 // 月曜
export const WEEKLY_NUMBERS_HOUR = 9

function addDays(ymd: string, n: number): string {
  const d = new Date(`${ymd}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

const md = (ymd: string) => `${Number(ymd.slice(5, 7))}/${Number(ymd.slice(8, 10))}`

/** 増減の書き方（前が無ければ数だけ） */
export function change(now: number, before: number | null | undefined): string {
  if (before === null || before === undefined) return `${now}`
  const d = now - before
  return `${now}（前 ${before}・${d > 0 ? `+${d}` : d === 0 ? '±0' : d}）`
}

export interface BookingWeek {
  start: string
  end: string
  total: number
  /** ネットから（院で登録＝staff 以外） */
  online: number
  first: number
  cancelled: number
  bySource: Array<{ source: string; label: string; count: number }>
}

/** きのうまでの7日（受付日で数える） */
export function bookingWeek(rows: BookingStatRow[], today: string, weeksAgo = 0): BookingWeek {
  const end = addDays(today, -1 - 7 * weeksAgo)
  const start = addDays(end, -6)
  const inRange = rows.filter((r) => r.received >= start && r.received <= end)
  const counts = new Map<string, number>()
  for (const r of inRange) counts.set(r.source || 'direct', (counts.get(r.source || 'direct') ?? 0) + 1)
  return {
    start,
    end,
    total: inRange.length,
    online: inRange.filter((r) => (r.source || 'direct') !== 'staff').length,
    first: inRange.filter((r) => r.visitType.startsWith('初')).length,
    cancelled: inRange.filter((r) => r.status === 'キャンセル').length,
    bySource: [...counts.entries()].map(([source, count]) => ({ source, label: sourceLabel(source), count })).sort((a, b) => b.count - a.count),
  }
}

/** 公式LINE の数（数だけ。お名前・宛先は入らない） */
export interface WeeklyLine {
  /** 友だち・ブロック（LINE の集計。前の日までの数）と、その7日前 */
  friends?: { followers: number; blocks: number; before?: { followers: number; blocks: number } | null } | null
  /** 今月の上限と送った数 */
  budget?: { limit: number | null; used: number | null } | null
  /** この7日の前日のお知らせ（院内アプリから LINE 連携の方へ） */
  remind?: { linked: number; delivered: number; failed: number; quota: number; days: number } | null
  /** この7日の「ご来院が空いた方へのご連絡」（LINE で送った人数・チャットで送った人数） */
  followup?: { line: number; chat: number } | null
}

const n = (x: number) => x.toLocaleString('ja-JP')

/** 7日前との増減（前が無ければ数だけ） */
function vsWeekAgo(now: number, before: number | null | undefined): string {
  if (before === null || before === undefined) return n(now)
  const d = now - before
  return `${n(now)}（7日前 ${n(before)}・${d > 0 ? `+${d}` : d === 0 ? '±0' : d}）`
}

/** 「■ 公式LINE」の行（読めたものだけ） */
export function weeklyLineLines(line: WeeklyLine | null | undefined): string[] {
  const out: string[] = []
  if (line?.friends) {
    const f = line.friends
    out.push(`・友だち ${vsWeekAgo(f.followers, f.before?.followers)}／ブロック ${vsWeekAgo(f.blocks, f.before?.blocks)}`)
  }
  if (line?.budget && line.budget.limit !== null && line.budget.used !== null) {
    out.push(`・今月の通数 ${n(line.budget.used)} / ${n(line.budget.limit)}通（残り ${n(Math.max(0, line.budget.limit - line.budget.used))}）`)
  }
  if (line?.remind && line.remind.days > 0) {
    const r = line.remind
    out.push(`・前日のお知らせ（この7日・LINE 連携の方）：届いた ${r.delivered}件${r.failed ? `／送れなかった ${r.failed}件${r.quota ? `（うち通数切れ ${r.quota}件）` : ''}` : ''}`)
  }
  if (line?.followup) out.push(`・ご来院が空いた方へのご連絡（この7日）：LINE ${line.followup.line}人・チャット ${line.followup.chat}人`)
  return out
}

/** 先に読むところ（数字から1つだけ。断定しすぎない） */
export function weeklyHint(input: { gsc?: GscReport | null; gbp?: GbpPerformance | null; week?: BookingWeek | null; prevWeek?: BookingWeek | null; line?: WeeklyLine | null }): string {
  const { gsc, gbp, week, prevWeek, line } = input
  // 公式LINE：送れなかったお知らせ・ブロックの増え方（患者さんとの約束に関わるので先に）
  if (line?.remind && line.remind.failed > 0) return '前日のお知らせで、LINE で送れなかった分があります。「今日」の画面の「前日のお知らせが届かない方」の上に理由が出ます（通数・設定を確かめてください）。'
  const f = line?.friends
  if (f?.before && f.blocks - f.before.blocks >= 3) return 'この7日で公式LINE のブロックが増えています。集客 → 自動化設定の「公式LINE のブロックの状況」で、直前に届いていたお知らせを確かめてください。'
  if (week && prevWeek && week.online < prevWeek.online && prevWeek.online >= 3) return 'ネットからの予約が前の週より少なめです。予約の画面の進み具合（集客の効果）で、どの段で止まっているかを見てください。'
  const calls = gbp?.current?.totals.CALL_CLICKS
  const callsPrev = gbp?.previous?.totals.CALL_CLICKS
  if (calls !== undefined && callsPrev !== undefined && calls < callsPrev) return 'Google マップからの電話が前の28日より少なめです。口コミの返信と、Google の投稿が出ているかを確かめてください。'
  const imp = gsc?.current?.totals.impressions
  const impPrev = gsc?.previous?.totals.impressions
  if (imp !== undefined && impPrev !== undefined && imp > impPrev) return 'ホームページの検索の表示が増えています。表示の多い言葉（集客の効果）に合うページの中身を厚くすると、クリックにつながりやすくなります。'
  return '大きな変化はありません。今の投稿と予約の流れを続けてください。'
}

export function weeklyNumbersText(input: { today: string; gsc?: GscReport | null; gbp?: GbpPerformance | null; rows?: BookingStatRow[] | null; line?: WeeklyLine | null }): string {
  const { today, gsc, gbp, rows, line } = input
  const lines: string[] = [`【今週の集客の数字】${md(today)}（月）`]

  if (rows) {
    const w = bookingWeek(rows, today)
    const p = bookingWeek(rows, today, 1)
    lines.push('', `■ 予約（${md(w.start)}〜${md(w.end)}・受付）`)
    lines.push(`・ネットから ${change(w.online, p.online)}／院で登録 ${w.total - w.online}`)
    lines.push(`・初めての方 ${change(w.first, p.first)}${w.cancelled ? `／うちキャンセル ${w.cancelled}` : ''}`)
    const top = w.bySource.filter((s) => s.source !== 'staff').slice(0, 4)
    if (top.length) lines.push(`・入口：${top.map((s) => `${s.label} ${s.count}`).join('・')}`)
  } else {
    lines.push('', '■ 予約：予約システムから数字を取れませんでした')
  }

  if (gbp?.connected && gbp.current) {
    const c = gbp.current.totals
    const pv = gbp.previous?.totals
    lines.push('', `■ Google マップ（${md(gbp.current.start)}〜${md(gbp.current.end)}・28日）`)
    lines.push(`・電話 ${change(c.CALL_CLICKS, pv?.CALL_CLICKS)}`)
    lines.push(`・ルート ${change(c.BUSINESS_DIRECTION_REQUESTS, pv?.BUSINESS_DIRECTION_REQUESTS)}`)
    lines.push(`・ホームページへ ${change(c.WEBSITE_CLICKS, pv?.WEBSITE_CLICKS)}`)
  } else {
    lines.push('', `■ Google マップ：読めませんでした${gbp?.error ? `（${gbp.error.slice(0, 40)}）` : ''}`)
  }

  if (gsc?.connected && gsc.current) {
    const c = gsc.current.totals
    const pv = gsc.previous?.totals
    lines.push('', `■ ホームページの検索（${md(gsc.current.start)}〜${md(gsc.current.end)}・28日）`)
    lines.push(`・表示 ${change(c.impressions, pv?.impressions)}・クリック ${change(c.clicks, pv?.clicks)}`)
    const q = (gsc.queries ?? []).slice(0, 3).map((x) => x.key).filter(Boolean)
    if (q.length) lines.push(`・よく出た言葉：${q.join('／')}`)
  } else {
    lines.push('', `■ ホームページの検索：読めませんでした${gsc?.error ? `（${gsc.error.slice(0, 40)}）` : ''}`)
  }

  const lineLines = weeklyLineLines(line)
  if (lineLines.length) lines.push('', '■ 公式LINE', ...lineLines)
  else lines.push('', '■ 公式LINE：読めませんでした')

  const w = rows ? bookingWeek(rows, today) : null
  const p = rows ? bookingWeek(rows, today, 1) : null
  lines.push('', `→ ${weeklyHint({ gsc, gbp, week: w, prevWeek: p, line })}`)
  lines.push('', 'くわしくは：経営 → 集客の効果')
  return lines.join('\n')
}

/** 送る時か（月曜 9時以降・今週まだ） */
export function weeklyNumbersDue(jst: { date: string; weekday: number; hour: number }, lastSentOn: string | null | undefined): boolean {
  if (jst.weekday !== WEEKLY_NUMBERS_WEEKDAY || jst.hour < WEEKLY_NUMBERS_HOUR) return false
  return lastSentOn !== jst.date
}

/** 送れなかった週の送り直し（同じ日のうちに、1時間あけて、合わせて4回まで） */
export const WEEKLY_NUMBERS_MAX_TRIES = 4
export const WEEKLY_NUMBERS_RETRY_MS = 60 * 60_000

export interface WeeklyNumbersTry {
  /** 送ろうとした日（YYYY-MM-DD・日本時間） */
  date: string
  tries: number
  /** 最後に送ろうとした時刻（ISO） */
  at: string
  delivered: boolean
}

/** 送り直す時か（2026-12-14 は、通数切れで届かず、その週は送り直さなかった） */
export function weeklyNumbersRetryDue(jst: { date: string }, state: WeeklyNumbersTry | null | undefined, nowMs: number): boolean {
  if (!state || state.date !== jst.date || state.delivered) return false
  if (state.tries >= WEEKLY_NUMBERS_MAX_TRIES) return false
  const at = Date.parse(state.at)
  return Number.isFinite(at) && nowMs - at >= WEEKLY_NUMBERS_RETRY_MS
}
