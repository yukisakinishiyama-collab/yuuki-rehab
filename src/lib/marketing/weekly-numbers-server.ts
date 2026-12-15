/**
 * 毎週月曜の朝、院長の LINE へ「今週の集客の数字」（jobs/run から。サーバー専用）
 * 送るのは院長の LINE だけ・数字だけ。止めるときは WEEKLY_NUMBERS=off
 * 2026-12-15：公式LINE の数（友だち・ブロック・通数・前日のお知らせ・ご来院が空いた方へのご連絡）を足し、
 * 送れなかった日は1時間あけて送り直す（12/14 は通数切れで届かず、その週は送り直さなかった）
 */
import { kvGet, kvSet } from './kv-store-server'
import { jstParts } from './autopilot-planner'
import { notifyOwner } from './owner-notify'
import { APP_ORIGIN } from './line-links'
import { weeklyNumbersDue, weeklyNumbersRetryDue, weeklyNumbersText, type WeeklyLine, type WeeklyNumbersTry } from './weekly-numbers'
import { sumRemindStats } from '@/lib/line-delivery'

const SENT_KEY = 'mkt:weekly-numbers:last'
const TRY_KEY = 'mkt:weekly-numbers:try'

const addDays = (ymd: string, d: number) => {
  const t = new Date(`${ymd}T00:00:00Z`)
  t.setUTCDate(t.getUTCDate() + d)
  return t.toISOString().slice(0, 10)
}

/** 公式LINE の数（読めないものは null。数だけ） */
async function weeklyLine(now: Date, today: string): Promise<WeeklyLine> {
  const [{ fetchFollowerInsight }, { getLineBudget }, { getRemindStat }, { getFollowupLog }] = await Promise.all([
    import('./line-touch-server'),
    import('./line-budget-server'),
    import('./line-reservation-server'),
    import('./followup-line-server'),
  ])
  // 前日のお知らせ：この7日に送った分（予約の日＝送った日の次の日。今日〜6日前の予約の日）
  const remindDates = Array.from({ length: 7 }, (_, i) => addDays(today, -i))
  const weekAgo = new Date(now.getTime() - 7 * 86_400_000)
  const [friendsNow, friendsBefore, budget, stats, log] = await Promise.all([
    fetchFollowerInsight(now).catch(() => null),
    fetchFollowerInsight(weekAgo).catch(() => null),
    getLineBudget(now).catch(() => null),
    Promise.all(remindDates.map((d) => getRemindStat(d).catch(() => null))),
    getFollowupLog().catch(() => null),
  ])
  const since = now.getTime() - 7 * 86_400_000
  const recent = (log?.recent ?? []).filter((r) => r.ok && Date.parse(r.at) >= since)
  const remind = sumRemindStats(stats)
  return {
    friends: friendsNow ? { followers: friendsNow.followers, blocks: friendsNow.blocks, before: friendsBefore ? { followers: friendsBefore.followers, blocks: friendsBefore.blocks } : null } : null,
    budget,
    remind: remind.days > 0 ? remind : null,
    followup: log ? { line: recent.filter((r) => r.via !== 'chat').length, chat: recent.filter((r) => r.via === 'chat').length } : null,
  }
}

export async function sendWeeklyNumbers(now = new Date()): Promise<{ sent: boolean; reason?: string; retry?: boolean }> {
  if (process.env.WEEKLY_NUMBERS === 'off') return { sent: false, reason: '止めています' }
  const jst = jstParts(now)
  const [last, tried] = await Promise.all([kvGet<string>(SENT_KEY).catch(() => null), kvGet<WeeklyNumbersTry>(TRY_KEY).catch(() => null)])
  const first = weeklyNumbersDue(jst, last)
  const retry = !first && weeklyNumbersRetryDue(jst, tried, now.getTime())
  if (!first && !retry) return { sent: false, reason: '送る時ではない・今週は送りました' }
  // 先に「今週は送った」「いま送っている」にする（定期実行が重なっても重ねて送らない）
  const tries = (retry && tried ? tried.tries : 0) + 1
  await kvSet(SENT_KEY, jst.date)
  await kvSet(TRY_KEY, { date: jst.date, tries, at: now.toISOString(), delivered: false } satisfies WeeklyNumbersTry)
  const [{ getSearchConsole }, { getGbpPerformance }, { fetchHubStatsFast }] = await Promise.all([
    import('./gsc-server'),
    import('./gbp-performance-server'),
    import('./booking-stats-fast'),
  ])
  const [gsc, gbp, stats, line] = await Promise.all([
    getSearchConsole().catch(() => null),
    getGbpPerformance().catch(() => null),
    fetchHubStatsFast(15).catch(() => null),
    weeklyLine(now, jst.date).catch(() => null),
  ])
  const text = weeklyNumbersText({ today: jst.date, gsc, gbp, rows: stats?.bookings ?? null, line })
  const r = await notifyOwner([`${text}\n${APP_ORIGIN}/marketing/analytics`])
  await kvSet(TRY_KEY, { date: jst.date, tries, at: now.toISOString(), delivered: r.delivered } satisfies WeeklyNumbersTry).catch(() => undefined)
  return r.delivered ? { sent: true, retry } : { sent: false, reason: r.reason, retry }
}
