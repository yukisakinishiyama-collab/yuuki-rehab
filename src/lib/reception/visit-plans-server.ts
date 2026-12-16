/**
 * 受付の画面の来院予定（日にちだけ）：来院予定だけを、クラウドの控えから読む・書く（サーバー専用）
 * （2026-12-08 院長「受付でも来院予定（日にち）を入れられるように」）
 *
 * 来院予定（pt_visit_plans）は、カルテと同じ入れ物（sync:clinic。端末は /api/sync でそろえる）にある。
 * 受付にはその入れ物を渡さず、ここが来院予定だけを取り出して読む・重ねる。
 * - 読む：来院予定の記録だけ。カルテ（pt_patients など）は読まない（保存先からも読み出さない）。受付に返すのは lib/reception/visit-plans.ts の形
 *   （どのカルテの方か・ふりがな・入れた人は返さない）
 * - 書く：端末からの同期と同じ重ね方（lib/sync-store-server.ts の applySyncOps。1件ずつ足す・置きかえる・消す）。
 *   重ねたあとは版が進むので、院内アプリを開いている端末は15秒〜1分で取り込む（予約表の「時間未定」の欄にも出る）
 * - 重ねたあと、入ったかを確かめる。端末からの保存と同じときに重なって消えていたら、やり直す（予約からのカルテの自動登録と同じ）
 * - LINE のお知らせ（「ご来院の予定を承りました」）は、院内アプリから入れたときと同じ決まり
 *   （lib/marketing/visit-plan-line-server.ts の confirmVisitPlan。お名前だけの予定＝同じお名前のカルテが1つのときだけ。
 *   だれのカルテか・LINE の宛先は、受付には返さない。返すのは「送信済み」などの印だけ）
 */
import { nanoid } from 'nanoid'
import { asIdArray, type KeyOp } from '@/lib/sync-merge'
import { applySyncOps, readSyncValues } from '@/lib/sync-store-server'
import { confirmVisitPlan } from '@/lib/marketing/visit-plan-line-server'
import { jstToday, newVisitPlan, planDateLabel, planLineResult, type VisitPlan, type VisitPlanLineResult } from '@/lib/visit-plans'
import {
  RECEPTION_CREATED_BY, isPlanRecord, receptionDateProblem, receptionDuplicate, receptionWindow, toReceptionPlan,
  type ReceptionAction, type ReceptionPlan,
} from './visit-plans'

const PLANS_KEY = 'pt_visit_plans'
/** 重ねたあと、入ったかを確かめるまで待つ時間（やり直すたびに長くする） */
const SETTLE_MS = [300, 900, 2000]

export type ReceptionResult =
  | { ok: true; today: string; plans: ReceptionPlan[]; plan?: ReceptionPlan; changed?: VisitPlan }
  | { ok: false; status: number; error: string }

type Loaded = { ok: true; plans: VisitPlan[]; exists: boolean } | { ok: false; error: string }

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/**
 * クラウドの控えの来院予定（カルテは読まない）。
 * 保存先からも、来院予定の値だけを読み出す。受付の画面は30秒ごとに確かめに来るので、版が同じあいだは版だけを読む
 * （lib/sync-store-server.ts の readSyncValues。2026-12-16：前は30秒ごとにカルテ全部を保存先から読み出していた）
 */
async function loadPlans(): Promise<Loaded> {
  let read: { exists: boolean; values: Partial<Record<typeof PLANS_KEY, string>> }
  try {
    read = await readSyncValues([PLANS_KEY])
  } catch {
    return { ok: false, error: 'いまは来院予定を読めません。少し待って、もう一度お試しください。' }
  }
  if (!read.exists) return { ok: true, plans: [], exists: false }
  const raw = read.values[PLANS_KEY]
  if (raw == null) return { ok: true, plans: [], exists: true }
  const list = asIdArray(raw)
  if (!list) return { ok: false, error: '来院予定の記録を読めませんでした。院長にお知らせください。' }
  return { ok: true, plans: list as unknown as VisitPlan[], exists: true }
}

/** 受付の一覧（記録がまだの過去の分から先） */
export async function listReceptionPlans(now: Date = new Date()): Promise<ReceptionResult> {
  const today = jstToday(now)
  const loaded = await loadPlans()
  if (!loaded.ok) return { ok: false, status: 503, error: loaded.error }
  return { ok: true, today, plans: receptionWindow(loaded.plans, today) }
}

type Step =
  | { kind: 'write'; op: KeyOp; done: (plans: VisitPlan[]) => boolean }
  /** 書くものが無い（もうその形になっている） */
  | { kind: 'noop' }
  | { kind: 'problem'; status: number; error: string }

/**
 * 来院予定に変更を重ねて、入ったかを確かめる。
 * build … いまの来院予定を見て、重ねる変更（か、できない理由）を作る。やり直すたびに、そのときの中身で作り直す
 */
async function commit(
  id: string,
  build: (plans: VisitPlan[]) => Step,
  opts: { now: Date; settleMs?: number[] },
): Promise<ReceptionResult> {
  const today = jstToday(opts.now)
  const settle = opts.settleMs ?? SETTLE_MS
  for (let attempt = 0; attempt < settle.length; attempt += 1) {
    const loaded = await loadPlans()
    if (!loaded.ok) return { ok: false, status: 503, error: loaded.error }
    // クラウドの控えがまだ無い院（同期を使っていない）では書かない。ここで控えを作ると、
    // 初めて同期する端末のカルテを、この1件だけの控えで置きかえてしまうため
    if (!loaded.exists) {
      return { ok: false, status: 503, error: 'クラウドの控えがまだありません。院内アプリでカルテを一度開いてから、お試しください。' }
    }
    const step = build(loaded.plans)
    if (step.kind === 'problem') return { ok: false, status: step.status, error: step.error }
    const finish = (plans: VisitPlan[]): ReceptionResult => {
      const changed = plans.find((p) => p.id === id)
      return { ok: true, today, plans: receptionWindow(plans, today), ...(changed ? { plan: toReceptionPlan(changed), changed } : {}) }
    }
    if (step.kind === 'noop') return finish(loaded.plans)
    try {
      await applySyncOps([step.op])
    } catch {
      return { ok: false, status: 503, error: '保存できませんでした。少し待って、もう一度お試しください。' }
    }
    // 同じときに端末からの保存が重なると、あとから書いた方で消えることがある。少し待って、入ったかを確かめる
    await sleep(settle[attempt])
    const after = await loadPlans()
    if (after.ok && step.done(after.plans)) return finish(after.plans)
  }
  return { ok: false, status: 503, error: '保存できたかを確かめられませんでした。一覧を確かめて、もう一度お試しください。' }
}

const upsert = (plan: VisitPlan): KeyOp => ({ key: PLANS_KEY, type: 'merge', upserts: [plan as unknown as Record<string, unknown>], deletes: [] })
const gone: Step = { kind: 'problem', status: 404, error: 'この来院予定は、もう取り消されています。' }

/**
 * 受付の画面からの操作（入れる・来院した／来なかった／予定に戻す・日にちを変える・取り消す）。
 * 返す changed は、LINE のお知らせに使うサーバーの中だけの記録（受付には返さない。返すのは plans・plan）
 */
export async function applyReceptionAction(
  action: ReceptionAction,
  opts: { now?: Date; settleMs?: number[]; id?: string } = {},
): Promise<ReceptionResult> {
  const now = opts.now ?? new Date()
  const today = jstToday(now)
  const nowIso = now.toISOString()
  const run = (id: string, build: (plans: VisitPlan[]) => Step) => commit(id, build, { now, settleMs: opts.settleMs })

  if (action.action === 'add') {
    const problem = receptionDateProblem(action.date, today)
    if (problem) return { ok: false, status: 400, error: problem }
    const id = opts.id ?? nanoid()
    return run(id, (plans) => {
      // やり直しの途中で、さっき足した予定が入っていた
      if (plans.some((p) => p.id === id)) return { kind: 'noop' }
      const same = receptionDuplicate(plans, action)
      if (same) return { kind: 'problem', status: 409, error: `${planDateLabel(action.date, today)} には、${same.name} さんの来院予定がもう入っています` }
      const plan = newVisitPlan({ date: action.date, name: action.name, note: action.note, lineOff: action.lineOff }, id, nowIso, RECEPTION_CREATED_BY)
      return { kind: 'write', op: upsert(plan), done: (list) => list.some((p) => p.id === id) }
    })
  }

  if (action.action === 'status') {
    return run(action.id, (plans) => {
      const current = plans.find((p) => p.id === action.id)
      if (!current || !isPlanRecord(current)) return gone
      if (current.status === action.status) return { kind: 'noop' }
      return {
        kind: 'write',
        op: upsert({ ...current, status: action.status, updatedAt: nowIso }),
        done: (list) => list.find((p) => p.id === action.id)?.status === action.status,
      }
    })
  }

  if (action.action === 'move') {
    const problem = receptionDateProblem(action.date, today)
    if (problem) return { ok: false, status: 400, error: problem }
    return run(action.id, (plans) => {
      const current = plans.find((p) => p.id === action.id)
      if (!current || !isPlanRecord(current)) return gone
      if (current.date === action.date) return { kind: 'noop' }
      return {
        kind: 'write',
        // 日にちを変えたら「予定」に戻す（院内アプリと同じ）
        op: upsert({ ...current, date: action.date, status: 'planned', updatedAt: nowIso }),
        done: (list) => list.find((p) => p.id === action.id)?.date === action.date,
      }
    })
  }

  return run(action.id, (plans) => {
    if (!plans.some((p) => p.id === action.id)) return { kind: 'noop' }
    return {
      kind: 'write',
      op: { key: PLANS_KEY, type: 'merge', upserts: [], deletes: [action.id] },
      done: (list) => !list.some((p) => p.id === action.id),
    }
  })
}

/**
 * LINE 連携の方へ「ご来院の予定を承りました」を頼み、結果を予定の記録に残す（入れたとき・日にちを変えたとき）。
 * 院内アプリの画面（VisitPlansPanel の notifyPlanLine）と同じ決まり：
 * 「LINE でお知らせする」を外した予定・「予定」でないもの・過ぎた日には頼まない。同じ予定・同じ日にちには1通。
 * 返事を待たせないように、受付への返事を返したあとで呼ぶ（api/reception/visit-plans の after）
 */
export async function notifyReceptionPlanLine(plan: VisitPlan, now: Date = new Date()): Promise<VisitPlanLineResult | null> {
  if (plan.lineOff || plan.status !== 'planned' || plan.date < jstToday(now)) return null
  let result: VisitPlanLineResult | null
  try {
    result = planLineResult(await confirmVisitPlan({ id: plan.id, date: plan.date, patientId: plan.patientId, name: plan.name }, { now }))
  } catch {
    result = 'error'
  }
  if (!result) return null
  try {
    // いまの記録に重ねる（頼んでいる間に取り消した・日にちを変えたときは、残さない）
    const loaded = await loadPlans()
    const latest = loaded.ok ? loaded.plans.find((p) => p.id === plan.id) : undefined
    if (!latest || latest.date !== plan.date) return result
    const at = now.toISOString()
    await applySyncOps([upsert({ ...latest, line: { date: plan.date, at, result }, updatedAt: at })])
  } catch {
    // 印を残せなくても、お知らせそのものは済んでいる
  }
  return result
}
