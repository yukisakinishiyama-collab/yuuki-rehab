/**
 * 経営方針（90日計画）を、自動で「候補 → 実働できる形 → 院長の承認 → 実行」へ進める決まり（純粋な関数）
 *
 * 2026-12-18 院長「アプリの経営政策から実働できるように自動化の流れを作成してください」
 * 「解決策の候補をだして実働できる段階まで自動で行い最終承認の確認だけは私に連絡」。DECISIONS.md
 *
 * 流れ（サーバーは strategy-actions-server.ts）
 * 1. 見つける：方針の段階（何日目・まだのこと・遅れ）、終わった施策の振り返り、数字（今月の売上のペース・初めての方の予約）から課題を選ぶ（pickIssues）
 * 2. 整える：課題ごとに、すぐ始められる施策（PDCA の計画）か振り返りの下書きを作る（AI が使えるときは AI、無ければ決まった下書き）
 * 3. 承認：院長の LINE へ「承認のお願い」を1通（全部承認／1つずつ選ぶ／見送る）。画面（経営方針）からも承認できる
 * 4. 実行：承認されたものだけ、施策として始める（数字は PDCA が自動で集計）・振り返りを保存する・1日目を決める
 *    振り返りを承認した施策が経営方針の「やること」につながっていれば、その「やること」を済みにする（やめる、のときは済みにしない）
 * 患者さんへは何も送らない。承認が無ければ何も変えない。
 */
import { STRATEGY, STRATEGY_PHASES, type StrategyTask } from '@/data/keiei-strategy'
import { addDays, daysBetween, effectiveStatus, metricDef, type CheckResult, type Decision, type MetricKey, type PdcaItem, type TemplateBase } from './pdca'
import { PLAN_DAYS, strategyDay, summarizeProgress, type StrategyProgress } from './keiei-strategy'

/** 1回のお願いに入れる候補の数（LINE の1通で読める量） */
export const PROPOSALS_MAX = 3
/** 同時に進める施策の数の上限（これ以上は新しい施策を出さず、振り返りだけ出す） */
export const RUNNING_MAX = 4
/** お願いの期限（日） */
export const REQUEST_DAYS = 7
/** 見送った・期限が切れた候補を、もう一度出すまでの日数 */
export const REPROPOSE_DAYS = 21
/** 振り返りの候補は、見送っても早めにもう一度出す */
export const REPROPOSE_REVIEW_DAYS = 7
/** 毎週のお願い：月曜の朝（日本時間。FROM〜TO 時の間の最初の定期実行で） */
export const WEEKLY_WEEKDAY = 1
export const WEEKLY_FROM_HOUR = 9
export const WEEKLY_TO_HOUR = 12
/** 売上のペースが目標のこの割合を下回ったら候補にする */
export const SALES_PACE_RATE = 0.9
/** 初めての方の予約が、前の30日のこの割合を下回ったら候補にする */
export const NEWCOMER_DROP_RATE = 0.8

export type ProposalKind = 'start' | 'task' | 'kpi' | 'review'
export type ProposalStatus = 'pending' | 'approved' | 'declined' | 'expired' | 'done' | 'failed'

export const KIND_LABEL: Record<ProposalKind, string> = {
  start: '1日目を決める',
  task: '方針のやること',
  kpi: '数字の手当て',
  review: '振り返り',
}

export const STATUS_LABEL: Record<ProposalStatus, string> = {
  pending: '承認待ち',
  approved: '承認ずみ（実行中）',
  declined: '見送り',
  expired: '期限切れ',
  done: '実行しました',
  failed: '実行できませんでした',
}

export const DECISION_TEXT: Record<Decision, string> = {
  continue: '続ける',
  adjust: '直して続ける',
  stop: 'やめる',
}

/** 承認されたら、そのまま施策として始める計画 */
export interface ProposalPlan {
  title: string
  purpose: string
  hypothesis: string
  metric: MetricKey
  target: number
  /** 'YYYY-MM-DD'（承認がこの日より後なら、承認の日から同じ日数で始める） */
  start: string
  end: string
  actions: string[]
  cautions: string[]
}

export interface ProposalReview {
  itemId: string
  itemTitle: string
  decision: Decision
  learned: string
  next: string
  actual?: number
  baseline?: number | null
}

export interface StrategyProposal {
  /** 同じ課題を重ねて出さないための印（start / task:<やることの id> / kpi:sales / kpi:newcomers / review:<施策の id>） */
  key: string
  kind: ProposalKind
  /** 何をするか（短く） */
  title: string
  /** なぜ（見た数字・段階） */
  why: string
  plan?: ProposalPlan
  review?: ProposalReview
  /** kind が start のとき：1日目 */
  startDate?: string
  /** つながっている経営方針の「やること」 */
  strategyTask?: string
  /** AI が作ったか（false は決まった下書き） */
  ai: boolean
  status: ProposalStatus
  note?: string
  /** 実行で作った施策の id */
  resultId?: string
  decidedAt?: string
}

export interface StrategyBatch {
  id: string
  createdAt: string
  /** weekly＝毎週の自動／page＝画面の「今すぐ候補を作る」 */
  source: 'weekly' | 'page'
  /** そのときの方針の状況（1行） */
  status: string
  proposals: StrategyProposal[]
  notified?: { delivered: boolean; reason?: string }
}

/** 保存の形（KV の keiei:strategy-actions） */
export interface StrategyActionsStore {
  batches: StrategyBatch[]
  /** 課題の印 → 最後に出した日（見送り・期限切れのあと、しばらく出さないため） */
  proposed: Record<string, string>
  lastWeeklyOn?: string
}

export const EMPTY_STORE: StrategyActionsStore = { batches: [], proposed: {} }

// ── 日付 ─────────────────────────────────────────────

export const jstDateOf = (at: Date): string => new Date(at.getTime() + 9 * 3_600_000).toISOString().slice(0, 10)
const jstHourOf = (at: Date): number => new Date(at.getTime() + 9 * 3_600_000).getUTCHours()
const jstWeekdayOf = (at: Date): number => new Date(at.getTime() + 9 * 3_600_000).getUTCDay()

/** 毎週のお願いを出す時間か（その日にまだ出していないとき） */
export function weeklyDue(now: Date, lastWeeklyOn: string | undefined): boolean {
  if (jstWeekdayOf(now) !== WEEKLY_WEEKDAY) return false
  const h = jstHourOf(now)
  if (h < WEEKLY_FROM_HOUR || h >= WEEKLY_TO_HOUR) return false
  return lastWeeklyOn !== jstDateOf(now)
}

/** 次の月曜（今日が月曜なら今日） */
export function nextMonday(today: string): string {
  const wd = new Date(`${today}T00:00:00Z`).getUTCDay()
  return addDays(today, (8 - wd) % 7)
}

export function batchExpired(batch: Pick<StrategyBatch, 'createdAt'>, now: Date): boolean {
  return now.getTime() - Date.parse(batch.createdAt) > REQUEST_DAYS * 86_400_000
}

// ── 課題を選ぶ ─────────────────────────────────────────

export interface Issue {
  key: string
  kind: ProposalKind
  why: string
  taskId?: string
  itemId?: string
  /** kind が start のとき */
  startDate?: string
  /** kind が kpi のとき：どの数字か */
  kpi?: 'sales' | 'newcomers'
  /** 施策を始める日（task・kpi） */
  planStart?: string
}

export interface IssueInput {
  today: string
  progress: StrategyProgress
  items: PdcaItem[]
  checks: Record<string, CheckResult>
  base: TemplateBase
  /** 今月の売上（NOAH の金額分析の総額）。無ければ null */
  monthSales: { sales: number; asOf: string } | null
  /** 初めての方の予約：前の30日（31〜60日前） */
  newBookingsPrev30: number | null
  /** 課題の印 → 最後に出した日 */
  proposed: Record<string, string>
}

const yen = (n: number) => `${Math.round(n).toLocaleString('ja-JP')}円`

/** 指標の呼び名（手で数える指標は「口コミの数など」と出さず、やったことに記録する数と分かるように） */
export function metricLabel(metric: MetricKey): string {
  return metric === 'manual' ? '手で数える数（「やったこと」に記録）' : metricDef(metric).label
}

const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`

/** 進行中の施策（今日が期間の中で、まだ終えていない） */
export function runningItems(items: PdcaItem[], today: string): PdcaItem[] {
  return items.filter((i) => i.status === 'doing' && today >= i.start && today <= i.end)
}

function cooledDown(key: string, proposed: Record<string, string>, today: string, days: number): boolean {
  const last = proposed[key]
  if (!last) return true
  return daysBetween(last, today) - 1 >= days
}

/** 月の日数 */
function daysInMonth(ym: string): number {
  const [y, m] = ym.split('-').map(Number)
  return new Date(Date.UTC(y, m, 0)).getUTCDate()
}

/** 今月の売上のペース（月末まで同じペースなら）。数えた日が少ないときは null */
export function salesPace(monthSales: IssueInput['monthSales']): { pace: number; day: number } | null {
  if (!monthSales || !/^\d{4}-\d{2}-\d{2}$/.test(monthSales.asOf)) return null
  const day = Number(monthSales.asOf.slice(8, 10))
  if (day < 7) return null
  return { pace: Math.round((monthSales.sales / day) * daysInMonth(monthSales.asOf.slice(0, 7))), day }
}

/**
 * 課題を選ぶ（多くて PROPOSALS_MAX 件。並びは 1日目 → 振り返り → 遅れているやること → いまの段階のやること → 数字）
 * - 同じやることにつながる施策が進んでいる・終わって済みにしたものは出さない
 * - 見送った・期限が切れたものは REPROPOSE_DAYS（振り返りは REPROPOSE_REVIEW_DAYS）日あける
 * - 進行中の施策が RUNNING_MAX 以上なら、新しい施策は出さない（振り返りだけ）
 */
export function pickIssues(input: IssueInput): Issue[] {
  const { today, progress, items, proposed } = input
  const issues: Issue[] = []
  const linkedOpen = (taskId: string) => items.some((i) => i.strategyTask === taskId && i.status !== 'done')
  const linkedDone = (taskId: string) => items.some((i) => i.strategyTask === taskId && i.status === 'done' && i.review?.decision !== 'stop')

  // 1日目がまだ
  if (!progress.startDate) {
    if (cooledDown('start', proposed, today, REPROPOSE_DAYS)) {
      const start = nextMonday(today)
      issues.push({ key: 'start', kind: 'start', startDate: start, why: `90日計画の1日目がまだ決まっていません。${md(start)}（月）を1日目にすると、毎週の候補が段階に合わせて出ます。` })
    }
  }

  // 振り返り（期間が終わったのに、まだ振り返っていない施策）
  for (const it of items) {
    if (it.status === 'done' || it.review) continue
    if (effectiveStatus(it, today) !== 'review') continue
    const key = `review:${it.id}`
    if (!cooledDown(key, proposed, today, REPROPOSE_REVIEW_DAYS)) continue
    const c = input.checks[it.id]
    const def = metricDef(it.metric)
    const numbers = c && !c.noData ? `${metricLabel(it.metric)}は ${Math.round(c.actual).toLocaleString('ja-JP')}${def.unit}（目標 ${it.target.toLocaleString('ja-JP')}${def.unit}の${Math.round(c.progress * 100)}%）` : `${metricLabel(it.metric)}はまだそろっていません`
    issues.push({ key, kind: 'review', itemId: it.id, why: `施策「${it.title}」の期間（〜${md(it.end)}）が終わりました。${numbers}。` })
  }

  const running = runningItems(items, today).length
  let room = Math.max(0, RUNNING_MAX - running)

  // 方針のやること
  const day = strategyDay(progress.startDate, today)
  if (progress.startDate && day !== null && day <= PLAN_DAYS) {
    const summary = summarizeProgress(progress, today)
    const overdue = new Set(summary.overdue.map((t) => t.id))
    // 始める前の週（1日目まで7日以内）は、最初の段階のやることを1日目から始める形で出す
    const before = day <= 0
    if (!before || day > -7) {
      const phase = before ? STRATEGY_PHASES[0] : summary.phase
      const candidates: Array<{ task: StrategyTask; overdue: boolean }> = [
        ...STRATEGY_PHASES.flatMap((ph) => ph.tasks).filter((t) => overdue.has(t.id)).map((task) => ({ task, overdue: true })),
        ...(phase?.tasks ?? []).filter((t) => !overdue.has(t.id)).map((task) => ({ task, overdue: false })),
      ]
      for (const { task, overdue: late } of candidates) {
        if (room <= 0) break
        if (progress.done[task.id] || linkedOpen(task.id) || linkedDone(task.id)) continue
        const key = `task:${task.id}`
        if (!cooledDown(key, proposed, today, REPROPOSE_DAYS)) continue
        const ph = STRATEGY_PHASES.find((p) => p.tasks.some((t) => t.id === task.id))!
        const when = before ? `${md(progress.startDate)}から始まる「${ph.title}」のやることです` : late ? `「${ph.title}」の日（〜${ph.to}日目）が過ぎて、まだです（いま${day}日目）` : `いまの段階「${ph.title}」のやることです（いま${day}日目）`
        issues.push({ key, kind: 'task', taskId: task.id, planStart: before ? progress.startDate : today, why: `経営方針の「${task.text}」。${when}。` })
        room -= 1
      }
    }
  }

  // 数字（同じ数字の施策が進んでいれば出さない）
  const runningMetrics = new Set(runningItems(items, today).map((i) => i.metric))
  const pace = salesPace(input.monthSales)
  const goal = STRATEGY.goal.monthlySales
  if (room > 0 && pace && pace.pace < goal * SALES_PACE_RATE && !runningMetrics.has('visits') && !runningMetrics.has('sales')) {
    const key = 'kpi:sales'
    if (cooledDown(key, proposed, today, REPROPOSE_DAYS)) {
      issues.push({
        key,
        kind: 'kpi',
        kpi: 'sales',
        planStart: today,
        why: `今月の売上は ${md(input.monthSales!.asOf)}までで ${yen(input.monthSales!.sales)}。このペースだと月 ${yen(pace.pace)}で、経営方針の目標 ${yen(goal)} の ${Math.round((pace.pace / goal) * 100)}% です。`,
      })
      room -= 1
    }
  }
  const prev = input.newBookingsPrev30
  const cur = input.base.newBookings30
  if (room > 0 && prev !== null && prev >= 4 && cur < prev * NEWCOMER_DROP_RATE && !runningMetrics.has('newBookings')) {
    const key = 'kpi:newcomers'
    if (cooledDown(key, proposed, today, REPROPOSE_DAYS)) {
      issues.push({
        key,
        kind: 'kpi',
        kpi: 'newcomers',
        planStart: today,
        why: `初めての方の予約が、この30日で ${cur}件（その前の30日は ${prev}件。${Math.round((1 - cur / prev) * 100)}% 減）。`,
      })
      room -= 1
    }
  }

  return issues.slice(0, PROPOSALS_MAX)
}

/** 計画の期間（承認が始める日より後なら、承認の日から同じ日数で） */
export function shiftPlan(plan: Pick<ProposalPlan, 'start' | 'end'>, today: string): { start: string; end: string } {
  if (today <= plan.start) return { start: plan.start, end: plan.end }
  const len = daysBetween(plan.start, plan.end)
  return { start: today, end: addDays(today, Math.max(1, len) - 1) }
}

// ── 院長へのお願い（LINE） ─────────────────────────────────

/** ボタンの中身（sp:<動き>:<お願いの ID>:<何番目 | all>） */
export type ProposalAction = 'ok' | 'no' | 'pick'
export const STRATEGY_POSTBACK_PREFIX = 'sp:'

export function strategyPostback(action: ProposalAction, id: string, target: number | 'all'): string {
  return `${STRATEGY_POSTBACK_PREFIX}${action}:${id}:${target}`
}

export function parseStrategyPostback(data: string): { action: ProposalAction; id: string; target: number | 'all' } | null {
  const m = /^sp:(ok|no|pick):([A-Za-z0-9_-]{8,40}):(all|\d{1,2})$/.exec(String(data ?? ''))
  if (!m) return null
  return { action: m[1] as ProposalAction, id: m[2], target: m[3] === 'all' ? 'all' : Number(m[3]) }
}

/** 方針の状況（1行） */
export function statusLine(progress: StrategyProgress, today: string): string {
  const s = summarizeProgress(progress, today)
  if (s.day === null) return '90日計画：1日目がまだ決まっていません'
  if (s.day < 1) return `90日計画：${md(progress.startDate!)}から始まります`
  if (s.finished) return `90日計画：終わりました（済んだこと ${s.done}/${s.total}）`
  return `90日計画：${s.day}日目（${s.phase?.title ?? ''}）・済んだこと ${s.done}/${s.total}${s.overdue.length ? `・遅れ ${s.overdue.length}件` : ''}`
}

/** 1つの候補の要約（LINE・画面の見出し用。2〜3行） */
export function proposalLines(p: StrategyProposal, n: number): string[] {
  const head = `${n}. 【${KIND_LABEL[p.kind]}】${p.title}`
  const lines = [head, `　なぜ：${p.why}`]
  if (p.plan) {
    const def = metricDef(p.plan.metric)
    lines.push(`　承認すると：${md(p.plan.start)}〜${md(p.plan.end)}の施策として始めます（目標 ${metricLabel(p.plan.metric)} ${p.plan.target.toLocaleString('ja-JP')}${def.unit}・やること${p.plan.actions.length}つ）`)
  } else if (p.review) {
    lines.push(`　承認すると：「${DECISION_TEXT[p.review.decision]}」で振り返りを残します。次：${p.review.next}`)
  } else if (p.startDate) {
    lines.push(`　承認すると：${md(p.startDate)}を1日目にします`)
  }
  return lines
}

/** 院長の LINE へ送る「承認のお願い」の文 */
export function requestText(batch: StrategyBatch, extra: string[] = []): string {
  const pending = batch.proposals.map((p, i) => ({ p, i })).filter(({ p }) => p.status === 'pending')
  return [
    '🧭 経営方針：今週の提案（承認のお願い）',
    batch.status,
    '',
    ...pending.flatMap(({ p, i }) => [...proposalLines(p, i + 1), '']),
    ...(extra.length ? ['【施策の気になること】', ...extra.map((l) => `・${l}`), ''] : []),
    '承認したものだけ実行します（施策は PDCA に入り、数字は自動で集計します）。押さなければ何も変えません。患者さんへは何も送りません。',
    `（このお願いは${REQUEST_DAYS}日で期限が切れます。くわしくはアプリの「経営方針」）`,
  ].join('\n')
}

/** 承認・見送りのあとの、院長への返事 */
export function resultText(done: StrategyProposal[]): string {
  const lines: string[] = []
  for (const p of done) {
    if (p.status === 'done') lines.push(`✅ ${p.title}：${p.note ?? '実行しました'}`)
    else if (p.status === 'declined') lines.push(`見送りました：${p.title}`)
    else if (p.status === 'failed') lines.push(`⚠️ ${p.title}：${p.note ?? '実行できませんでした'}`)
  }
  return lines.length ? lines.join('\n') : 'このお願いは、すべて対応済みです。'
}
