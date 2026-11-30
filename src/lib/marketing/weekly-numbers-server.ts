/**
 * 毎週月曜の朝、院長の LINE へ「今週の集客の数字」（jobs/run から。サーバー専用）
 * 送るのは院長の LINE だけ・数字だけ。止めるときは WEEKLY_NUMBERS=off
 */
import { kvGet, kvSet } from './kv-store-server'
import { jstParts } from './autopilot-planner'
import { notifyOwner } from './owner-notify'
import { APP_ORIGIN } from './line-links'
import { weeklyNumbersDue, weeklyNumbersText } from './weekly-numbers'

const SENT_KEY = 'mkt:weekly-numbers:last'

export async function sendWeeklyNumbers(now = new Date()): Promise<{ sent: boolean; reason?: string }> {
  if (process.env.WEEKLY_NUMBERS === 'off') return { sent: false, reason: '止めています' }
  const jst = jstParts(now)
  const last = await kvGet<string>(SENT_KEY).catch(() => null)
  if (!weeklyNumbersDue(jst, last)) return { sent: false, reason: '送る時ではない・今週は送りました' }
  // 先に「今週は送った」にする（15分ごとの定期実行で重ねて送らない）
  await kvSet(SENT_KEY, jst.date)
  const [{ getSearchConsole }, { getGbpPerformance }, { fetchHubStatsFast }] = await Promise.all([
    import('./gsc-server'),
    import('./gbp-performance-server'),
    import('./booking-stats-fast'),
  ])
  const [gsc, gbp, stats] = await Promise.all([
    getSearchConsole().catch(() => null),
    getGbpPerformance().catch(() => null),
    fetchHubStatsFast(15).catch(() => null),
  ])
  const text = weeklyNumbersText({ today: jst.date, gsc, gbp, rows: stats?.bookings ?? null })
  const r = await notifyOwner([`${text}\n${APP_ORIGIN}/marketing/analytics`])
  return r.delivered ? { sent: true } : { sent: false, reason: r.reason }
}
