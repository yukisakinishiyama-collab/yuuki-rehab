/**
 * 公式LINE の通数のやりくり（サーバー専用）
 *
 * 2026-11-30 院長「期間が空いた方へのlineが送れませんでした」＝その月の通数を使い切っていた。DECISIONS.md。
 * LINE から今月の上限と送った数を取り（line-quota-server.ts）、少しのあいだ覚えておく（毎回は聞かない）。
 * - canSendLine(kind)：急ぎでないもの（ご様子うかがい・院長あてのお知らせ）は、残りが少なくなったら送らない
 * - takeLineQuotaWarning()：8割をこえた月に1回だけ、院長へ知らせる文を返す（送るのは呼んだ側）
 * 決まりは lib/line-budget.ts
 */
import { kvGet, kvSet } from './kv-store-server'
import { fetchLineQuota } from './line-quota-server'
import {
  LINE_RESERVE_FOR_ESSENTIAL,
  lineBudgetDecision,
  lineQuotaMonth,
  lineQuotaOverWarn,
  lineQuotaWarnText,
  type LineBudget,
  type LineBudgetDecision,
  type LineSendKind,
} from '@/lib/line-budget'

const CACHE_KEY = 'keiei:line-budget'
const WARNED_KEY = 'keiei:line-quota-warned'
/** LINE に聞き直すまでの時間（ミリ秒）。送るたびに聞かない */
const CACHE_MS = 5 * 60_000

interface Cached extends LineBudget {
  at: string
}

/** 今月の上限と送った数（少しのあいだ覚えておく）。取れなければ null を入れて返す */
export async function getLineBudget(now = new Date()): Promise<LineBudget> {
  const cached = await kvGet<Cached>(CACHE_KEY).catch(() => null)
  if (cached && now.getTime() - Date.parse(cached.at) < CACHE_MS) return { limit: cached.limit, used: cached.used }
  const quota = await fetchLineQuota()
  const budget: LineBudget = { limit: quota.limit, used: quota.used }
  await kvSet(CACHE_KEY, { ...budget, at: now.toISOString() } satisfies Cached).catch(() => undefined)
  return budget
}

/** 送ったあと、覚えている数を1つ増やす（次に聞き直すまでのあいだ、残りがずれないように） */
export async function noteLineSent(count = 1): Promise<void> {
  const cached = await kvGet<Cached>(CACHE_KEY).catch(() => null)
  if (!cached || cached.used === null) return
  await kvSet(CACHE_KEY, { ...cached, used: cached.used + count } satisfies Cached).catch(() => undefined)
}

/** いま、この種類を送ってよいか */
export async function canSendLine(kind: LineSendKind, now = new Date()): Promise<LineBudgetDecision> {
  try {
    return lineBudgetDecision(await getLineBudget(now), kind)
  } catch {
    // 数を取れないだけのときは止めない
    return { allow: true, remaining: null }
  }
}

/**
 * 8割をこえていて、今月まだ知らせていなければ、知らせる文を返す（同時に「知らせた」印を残す）。
 * 送るのは呼んだ側（jobs/run）。
 */
export async function takeLineQuotaWarning(now = new Date()): Promise<string | null> {
  const budget = await getLineBudget(now)
  if (!lineQuotaOverWarn(budget)) return null
  const month = lineQuotaMonth(now)
  const warned = await kvGet<{ month?: string }>(WARNED_KEY).catch(() => null)
  if (warned?.month === month) return null
  await kvSet(WARNED_KEY, { month }).catch(() => undefined)
  return lineQuotaWarnText(budget, LINE_RESERVE_FOR_ESSENTIAL)
}
