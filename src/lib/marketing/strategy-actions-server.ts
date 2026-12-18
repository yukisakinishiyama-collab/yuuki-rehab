/**
 * 経営方針（90日計画）の自動の提案と、院長の承認での実行（サーバー専用）
 *
 * 2026-12-18 院長「解決策の候補をだして実働できる段階まで自動で行い最終承認の確認だけは私に連絡」。DECISIONS.md
 * - 毎週（月曜の朝 9〜12時の最初の定期実行。jobs/run）：課題を選び（strategy-actions.ts の pickIssues）、
 *   すぐ始められる形（施策の計画・振り返りの下書き・1日目）に整えて、院長の LINE へ承認のお願いを1通
 *   （公式LINE の通数が少ないときは、owner-notify がメールへ回す。ボタンは画面で）。止めるときは STRATEGY_ACTIONS=off
 * - 画面（経営方針）の「今すぐ候補を作る」でも作れる（LINE へは送らない。画面で承認する）
 * - 院長が LINE のボタン（Webhook。院長の LINE からのときだけ）か画面で承認したものだけ実行する
 * 整え方：方針の「やること」は決まった下書き（src/data/keiei-strategy-plans.ts）、数字の手当ては AI（無い・失敗のときはひな形）、
 * 振り返りは AI（無い・失敗のときは数字から）。AI に渡すのは院全体の集計の数字と方針だけ（患者さんのお名前などは渡さない）。
 * 保存は KV の keiei:strategy-actions（お願いの記録 10件まで・課題の印と出した日）。患者さんへは何も送らない。
 */
import { randomBytes } from 'node:crypto'
import { kvGet, kvSet } from './kv-store-server'
import { notifyOwner, ownerCard, type OwnerMessage } from './owner-notify'
import { getStrategyProgress, saveStrategyProgress } from './keiei-strategy-server'
import { getNoahStore } from './noah-server'
import { monthPoints } from './noah-analysis'
import { APP_ORIGIN } from './line-links'
import { addDays, check, earliestNeeded, measure, pdcaReminder, ruleReview, type CheckResult, type PdcaItem } from './pdca'
import { aiAvailable, consultPlan, consultReview, listItems, loadData, newPdcaItem, saveItems, templateBase, withCompliance } from './pdca-server'
import { STRATEGY, STRATEGY_PHASES } from '@/data/keiei-strategy'
import { CONTENT_FOCUS_TASK, CONTENT_FOCUS_THEMES, TASK_PLANS } from '@/data/keiei-strategy-plans'
import {
  EMPTY_STORE,
  batchExpired,
  jstDateOf,
  pickIssues,
  proposalLines,
  requestText,
  resultText,
  runningItems,
  shiftPlan,
  statusLine,
  strategyPostback,
  parseStrategyPostback,
  weeklyDue,
  type Issue,
  type StrategyActionsStore,
  type StrategyBatch,
  type StrategyProposal,
} from './strategy-actions'

const KEY = 'keiei:strategy-actions'
const BATCH_KEEP = 10
const AI_TIMEOUT_MS = 40_000
const STRATEGY_URL = `${APP_ORIGIN}/marketing/sales/strategy#proposals`

export async function getActionsStore(): Promise<StrategyActionsStore> {
  const v = await kvGet<StrategyActionsStore>(KEY).catch(() => null)
  if (!v || typeof v !== 'object') return { ...EMPTY_STORE, batches: [], proposed: {} }
  return { batches: Array.isArray(v.batches) ? v.batches : [], proposed: v.proposed && typeof v.proposed === 'object' ? v.proposed : {}, lastWeeklyOn: v.lastWeeklyOn }
}

async function saveActionsStore(store: StrategyActionsStore): Promise<void> {
  await kvSet(KEY, { ...store, batches: store.batches.slice(0, BATCH_KEEP) })
}

/** 期限が切れたお願いの「承認待ち」を「期限切れ」にする（読むとき・新しいお願いを作るとき） */
export function settleExpired(store: StrategyActionsStore, now: Date): boolean {
  let changed = false
  for (const b of store.batches) {
    if (!batchExpired(b, now)) continue
    for (const p of b.proposals) {
      if (p.status === 'pending') {
        p.status = 'expired'
        changed = true
      }
    }
  }
  return changed
}

const withTimeout = <T>(p: Promise<T>, ms: number, fallback: () => T): Promise<T> =>
  Promise.race([p.catch(() => fallback()), new Promise<T>((resolve) => setTimeout(() => resolve(fallback()), ms))])

// ── 整える ───────────────────────────────────────────

interface Context {
  today: string
  items: PdcaItem[]
  checks: Record<string, CheckResult>
  base: Awaited<ReturnType<typeof templateBase>>['base']
}

async function prepare(issue: Issue, ctx: Context): Promise<StrategyProposal> {
  const common = { key: issue.key, kind: issue.kind, why: issue.why, status: 'pending' as const }

  if (issue.kind === 'start') {
    return { ...common, title: `90日計画を ${issue.startDate} から始める`, startDate: issue.startDate, ai: false }
  }

  if (issue.kind === 'review') {
    const item = ctx.items.find((i) => i.id === issue.itemId)!
    const c = ctx.checks[item.id]
    const r = await withTimeout(consultReview(item, c), AI_TIMEOUT_MS, () => ({ ...ruleReview(item, c), fallback: 'AI の返事が遅いため、数字から下書きしました' }))
    return {
      ...common,
      title: `施策「${item.title}」を振り返る`,
      review: { itemId: item.id, itemTitle: item.title, decision: r.decision, learned: r.learned, next: r.next, actual: c?.projected, baseline: c?.baseline ?? null },
      strategyTask: item.strategyTask,
      ai: r.ai,
      ...(r.fallback ? { note: r.fallback } : {}),
    }
  }

  const start = issue.planStart ?? ctx.today
  if (issue.kind === 'task') {
    const task = STRATEGY_PHASES.flatMap((p) => p.tasks).find((t) => t.id === issue.taskId)!
    const d = withCompliance(TASK_PLANS[task.id](ctx.base))
    return {
      ...common,
      title: d.title,
      strategyTask: task.id,
      plan: { title: d.title, purpose: d.purpose, hypothesis: d.hypothesis, metric: d.metric, target: d.target, start, end: addDays(start, d.days - 1), actions: d.actions, cautions: d.cautions },
      ai: false,
    }
  }

  // 数字の手当て：AI が使えるときは院の数字に合わせて作る。使えないときはひな形
  const concern =
    issue.kpi === 'sales'
      ? `${issue.why} 経営方針（${STRATEGY.title}）に沿って、通院の途中で間があいた方に続けて通っていただくことを中心に、30日でできる施策を1つ。値引きや強いおすすめはしない。`
      : `${issue.why} 経営方針（${STRATEGY.title}。重点は大人のスポーツ・術後・歩行の支援）に沿って、新しい方に院を知っていただき予約につなげる施策を1つ。広告の決まりを守る。`
  const templateId = issue.kpi === 'sales' ? 'comeback' : 'newcomers'
  const r = await withTimeout(consultPlan(aiAvailable() ? { concern } : { concern, templateId }), AI_TIMEOUT_MS, () => null)
  const fallback = r ?? (await consultPlan({ concern, templateId }))
  const d = fallback.draft
  return {
    ...common,
    title: d.title,
    plan: { title: d.title, purpose: d.purpose, hypothesis: d.hypothesis, metric: d.metric, target: d.target, start, end: addDays(start, d.days - 1), actions: d.actions, cautions: d.cautions },
    ai: fallback.ai,
    ...(fallback.fallback ? { note: fallback.fallback } : r ? {} : { note: 'AI の返事が遅いため、ひな形で作りました' }),
  }
}

/** 候補を選んで整え、お願いとして保存する（LINE へは送らない） */
export async function buildBatch(source: StrategyBatch['source'], now = new Date()): Promise<{ batch: StrategyBatch | null; reason?: string }> {
  const today = jstDateOf(now)
  // 施策の一覧と、それぞれの数字（期間＋前の同じ日数）・院のいまの数字（30日）・今月の売上
  const [progress, items, { base, data }, noah] = await Promise.all([
    getStrategyProgress(),
    listItems(),
    templateBase(today),
    getNoahStore().catch(() => null),
  ])
  const from = earliestNeeded(items)
  const full = from && from < addDays(today, -60) ? await loadData(from, today) : data
  const checks: Record<string, CheckResult> = {}
  for (const it of items) checks[it.id] = check(it, full, today)
  const m = noah?.months.find((x) => x.month === today.slice(0, 7))
  const monthSales = m ? { sales: monthPoints(m).reduce((s, p) => s + p.sales, 0), asOf: m.asOf } : null
  const prev = measure({ metric: 'newBookings', manual: [] }, addDays(today, -60), addDays(today, -31), data)

  const store = await getActionsStore()
  settleExpired(store, now)
  const issues = pickIssues({
    today,
    progress,
    items,
    checks,
    base,
    monthSales,
    newBookingsPrev30: prev.note ? null : prev.value,
    proposed: store.proposed,
  })
  if (issues.length === 0) {
    await saveActionsStore(store)
    return { batch: null, reason: 'いま承認をお願いする候補はありません' }
  }
  const ctx: Context = { today, items, checks, base }
  const proposals = await Promise.all(issues.map((i) => prepare(i, ctx)))
  // 前の「承認待ち」は、新しいお願いに置きかわる
  for (const b of store.batches) for (const p of b.proposals) if (p.status === 'pending') p.status = 'expired'
  const batch: StrategyBatch = { id: randomBytes(9).toString('base64url'), createdAt: now.toISOString(), source, status: statusLine(progress, today), proposals }
  for (const p of proposals) store.proposed[p.key] = today
  store.batches = [batch, ...store.batches]
  await saveActionsStore(store)
  return { batch }
}

// ── 院長へのお願い ──────────────────────────────────────

function requestMessages(batch: StrategyBatch, extra: string[]): OwnerMessage[] {
  const n = batch.proposals.filter((p) => p.status === 'pending').length
  return [
    requestText(batch, extra),
    ownerCard(`経営方針：今週の提案 ${n}件`, `上の ${n}件を承認しますか？ 承認したものだけ実行します。`, [
      { label: '全部承認する', postback: strategyPostback('ok', batch.id, 'all'), primary: true },
      { label: '1つずつ選ぶ', postback: strategyPostback('pick', batch.id, 'all') },
      { label: 'くわしく見る（アプリ）', uri: STRATEGY_URL },
      { label: '今回は見送る', postback: strategyPostback('no', batch.id, 'all') },
    ]),
  ]
}

/** 毎週（月曜の朝）：候補を作って院長の LINE へ。候補が無ければ送らない */
export async function sendWeeklyStrategyProposals(now = new Date()): Promise<{ sent: boolean; count?: number; reason?: string }> {
  if (process.env.STRATEGY_ACTIONS === 'off') return { sent: false, reason: '止めています' }
  const store = await getActionsStore()
  if (!weeklyDue(now, store.lastWeeklyOn)) return { sent: false, reason: '出す時間ではない・今週は出しました' }
  // 先に「今週は出した」にする（定期実行が重なっても、同じお願いを重ねて送らない）
  await saveActionsStore({ ...store, lastWeeklyOn: jstDateOf(now) })
  const { batch, reason } = await buildBatch('weekly', now)
  if (!batch) return { sent: false, reason }
  const items = await listItems().catch(() => [])
  const extra = pdcaReminder(items, jstDateOf(now)).filter((l) => !l.startsWith('振り返りの時期'))
  const r = await notifyOwner(requestMessages(batch, extra))
  const latest = await getActionsStore()
  const saved = latest.batches.find((b) => b.id === batch.id)
  if (saved) {
    saved.notified = { delivered: r.delivered, ...(r.reason ? { reason: r.reason } : {}) }
    await saveActionsStore(latest)
  }
  return r.delivered ? { sent: true, count: batch.proposals.length } : { sent: false, count: batch.proposals.length, reason: r.reason }
}

// ── 実行 ─────────────────────────────────────────────

/** 振り返りで完了にした施策が、経営方針の「やること」につながっていれば、そのやることを済みにする（やめる、のときは除く） */
export async function markTaskDoneFromItem(item: Pick<PdcaItem, 'strategyTask' | 'review' | 'status'>, today = jstDateOf(new Date())): Promise<boolean> {
  if (!item.strategyTask || item.status !== 'done' || !item.review || item.review.decision === 'stop') return false
  const progress = await getStrategyProgress()
  if (progress.done[item.strategyTask]) return false
  if (!STRATEGY_PHASES.some((p) => p.tasks.some((t) => t.id === item.strategyTask))) return false
  await saveStrategyProgress({ ...progress, done: { ...progress.done, [item.strategyTask]: today } })
  return true
}

async function execute(p: StrategyProposal, now: Date): Promise<void> {
  const today = jstDateOf(now)
  try {
    if (p.kind === 'start' && p.startDate) {
      const progress = await getStrategyProgress()
      if (progress.startDate) {
        p.status = 'done'
        p.note = `1日目はすでに ${progress.startDate} に決まっています（変えていません）`
        return
      }
      await saveStrategyProgress({ ...progress, startDate: p.startDate })
      p.status = 'done'
      p.note = `${p.startDate} を1日目にしました`
      return
    }
    const review = p.review
    if (review) {
      const items = await listItems()
      const index = items.findIndex((i) => i.id === review.itemId)
      if (index === -1) {
        p.status = 'failed'
        p.note = '施策が見つかりません（消された可能性があります）'
        return
      }
      if (items[index].status === 'done' || items[index].review) {
        p.status = 'done'
        p.note = 'すでに振り返ってあります（変えていません）'
        return
      }
      const next: PdcaItem = {
        ...items[index],
        status: 'done',
        updatedAt: now.toISOString(),
        review: { decision: review.decision, learned: review.learned, next: review.next, at: now.toISOString(), actual: review.actual, baseline: review.baseline ?? null },
      }
      items[index] = next
      await saveItems(items)
      const marked = await markTaskDoneFromItem(next, today)
      p.status = 'done'
      p.note = `振り返りを残して完了にしました${marked ? '（経営方針のやることも済みにしました）' : ''}`
      return
    }
    if (p.plan) {
      const items = await listItems()
      if (p.strategyTask && items.some((i) => i.strategyTask === p.strategyTask && i.status !== 'done')) {
        p.status = 'done'
        p.note = '同じやることの施策が、すでに進んでいます（新しくは作っていません）'
        return
      }
      const { start, end } = shiftPlan(p.plan, today)
      const item = newPdcaItem(
        {
          title: p.plan.title.slice(0, 60),
          purpose: p.plan.purpose,
          hypothesis: p.plan.hypothesis,
          metric: p.plan.metric,
          target: p.plan.target,
          start,
          end,
          actions: p.plan.actions,
          origin: { concern: `経営方針の自動の提案：${p.why}`.slice(0, 600), ai: p.ai },
          strategyTask: p.strategyTask,
        },
        now,
      )
      await saveItems([item, ...items])
      p.status = 'done'
      p.resultId = item.id
      p.note = `施策として始めました（${start}〜${end}。PDCA で数字を自動で集計します）`
      return
    }
    p.status = 'failed'
    p.note = '中身が正しくありません'
  } catch (error) {
    p.status = 'failed'
    p.note = `実行できませんでした（${error instanceof Error ? error.message.slice(0, 80) : '不明'}）`
  }
}

export type DecideResult = { ok: true; acted: StrategyProposal[] } | { ok: false; error: string }

/** 承認（ok）・見送り（no）。target は何番目（0から）か all。承認待ちのものだけ動かす */
export async function decideProposals(batchId: string, action: 'ok' | 'no', target: number | 'all', now = new Date()): Promise<DecideResult> {
  const store = await getActionsStore()
  settleExpired(store, now)
  const batch = store.batches.find((b) => b.id === batchId)
  if (!batch) return { ok: false, error: 'このお願いは見つかりません。アプリの「経営方針」から、もう一度候補を作ってください。' }
  if (batchExpired(batch, now)) {
    await saveActionsStore(store)
    return { ok: false, error: `このお願いは期限が切れています（何も変えていません）。アプリの「経営方針」から、もう一度候補を作れます。` }
  }
  const targets = batch.proposals.filter((p, i) => p.status === 'pending' && (target === 'all' || i === target))
  if (targets.length === 0) {
    const other = batch.proposals.some((p) => p.status === 'pending')
    return { ok: false, error: target === 'all' || !other ? 'このお願いは、すべて対応済みです。' : 'この候補は、もう対応済みです。' }
  }
  const decidedAt = now.toISOString()
  // 先に「承認ずみ・見送り」にして保存する（LINE のボタンが重ねて届いても、同じものを2回実行しない）
  for (const p of targets) {
    p.status = action === 'ok' ? 'approved' : 'declined'
    p.decidedAt = decidedAt
  }
  await saveActionsStore(store)
  if (action === 'ok') {
    for (const p of targets) await execute(p, now)
    const latest = await getActionsStore()
    const saved = latest.batches.find((b) => b.id === batchId)
    if (saved) {
      for (const p of targets) {
        const i = saved.proposals.findIndex((x) => x.key === p.key)
        if (i !== -1) saved.proposals[i] = p
      }
      await saveActionsStore(latest)
    }
  }
  return { ok: true, acted: targets }
}

/** 1つずつ選ぶ：1候補に1枚のカード（横に並ぶ） */
function pickCarousel(batch: StrategyBatch): OwnerMessage {
  const pending = batch.proposals.map((p, i) => ({ p, i })).filter(({ p }) => p.status === 'pending')
  return {
    type: 'flex',
    altText: '承認する候補を選んでください',
    contents: {
      type: 'carousel',
      contents: pending.slice(0, 10).map(({ p, i }) => ({
        type: 'bubble',
        size: 'kilo',
        body: { type: 'box', layout: 'vertical', contents: [{ type: 'text', text: proposalLines(p, i + 1).join('\n').slice(0, 1200), wrap: true, size: 'sm' }] },
        footer: {
          type: 'box',
          layout: 'vertical',
          spacing: 'sm',
          contents: [
            { type: 'button', style: 'primary', color: '#0f766e', height: 'sm', action: { type: 'postback', label: '承認する', data: strategyPostback('ok', batch.id, i), displayText: `${i + 1}を承認する` } },
            { type: 'button', style: 'secondary', height: 'sm', action: { type: 'postback', label: '見送る', data: strategyPostback('no', batch.id, i), displayText: `${i + 1}は見送る` } },
          ],
        },
      })),
    },
  }
}

/** 院長が LINE のボタンを押した（Webhook が、院長の LINE からのときだけ呼ぶ）。返事を返す（返信は通数に数えない） */
export async function handleStrategyPostback(data: string, now = new Date()): Promise<OwnerMessage[]> {
  const parsed = parseStrategyPostback(data)
  if (!parsed) return ['このボタンは使えません。']
  if (parsed.action === 'pick') {
    const store = await getActionsStore()
    const batch = store.batches.find((b) => b.id === parsed.id)
    if (!batch) return ['このお願いは見つかりません。']
    if (batchExpired(batch, now)) return ['このお願いは期限が切れています（何も変えていません）。']
    if (!batch.proposals.some((p) => p.status === 'pending')) return ['このお願いは、すべて対応済みです。']
    return ['承認する候補の「承認する」を押してください。押したものだけ実行します。', pickCarousel(batch)]
  }
  const r = await decideProposals(parsed.id, parsed.action, parsed.target, now)
  if (!r.ok) return [r.error]
  const store = await getActionsStore()
  const left = store.batches.find((b) => b.id === parsed.id)?.proposals.filter((p) => p.status === 'pending').length ?? 0
  return [resultText(r.acted) + (left > 0 && parsed.target !== 'all' ? `\n\n（あと ${left}件は、まだ選んでいません）` : '')]
}

// ── 自動の投稿の題材（大人・中高年の方に向けた発信） ──────────────────

/** 「大人・中高年の方に向けた発信」の施策がその週に進んでいれば、毎週の Instagram の下書きで先に選ぶ題材（無ければ空） */
export async function strategyFocusThemes(weekStart: string): Promise<string[]> {
  const items = await listItems().catch(() => [] as PdcaItem[])
  const weekEnd = addDays(weekStart, 6)
  const on = items.some((i) => i.strategyTask === CONTENT_FOCUS_TASK && i.status === 'doing' && i.start <= weekEnd && i.end >= weekStart)
  return on ? [...CONTENT_FOCUS_THEMES] : []
}

/** 画面用：進行中の施策の数（新しい候補を出せるか） */
export async function runningCount(now = new Date()): Promise<number> {
  const items = await listItems().catch(() => [] as PdcaItem[])
  return runningItems(items, jstDateOf(now)).length
}
