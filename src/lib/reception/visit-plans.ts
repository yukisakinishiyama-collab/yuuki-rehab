/**
 * 受付の画面の来院予定（日にちだけ）：受付に渡す形と、入れる前の確かめ（端末・サーバーの両方から使う純粋な関数）
 * （2026-12-08 院長「受付でも来院予定（日にち）を入れられるように」）
 *
 * 来院予定の記録（pt_visit_plans）は、カルテと同じ入れ物（/api/sync のクラウドの控え）にある。
 * 受付にはその入れ物を渡さない（カルテ全部が入っているため）。かわりにサーバーが来院予定だけを取り出して、
 * 下の「受付に渡す形」にして返す（/api/reception/visit-plans・lib/reception/visit-plans-server.ts）。
 * - 受付に渡すもの … 予定の ID・日にち・お名前・メモ・状態・LINE のお知らせの印
 * - 受付に渡さないもの … どのカルテの方か（patientId）・ふりがな・入れた人。カルテの中身は一切読まない
 * 決まり（何日前まで・文字の長さ・並べ方）は、院内アプリの来院予定と同じ lib/visit-plans.ts
 */
import {
  MAX_PLAN_NAME_CHARS, MAX_PLAN_NOTE_CHARS, PAST_UNMARKED_DAYS, addDaysYmd,
  type VisitPlan, type VisitPlanStatus,
} from '@/lib/visit-plans'

/** 受付に渡す来院予定（カルテとの結びつき・ふりがな・入れた人は入れない） */
export type ReceptionPlan = Pick<VisitPlan, 'id' | 'date' | 'name' | 'note' | 'status' | 'createdAt' | 'updatedAt' | 'lineOff' | 'line'>

/** 何日先まで入れられるか（打ちまちがいで何年も先に入らないように） */
export const RECEPTION_MAX_AHEAD_DAYS = 366
/** 受付が入れた予定の「入れた人」 */
export const RECEPTION_CREATED_BY = '受付'

const YMD_RE = /^\d{4}-\d{2}-\d{2}$/
const ID_RE = /^[A-Za-z0-9_-]{6,40}$/
const STATUSES: VisitPlanStatus[] = ['planned', 'visited', 'no_show']

export function toReceptionPlan(plan: VisitPlan): ReceptionPlan {
  return {
    id: plan.id,
    date: plan.date,
    name: plan.name,
    ...(plan.note ? { note: plan.note } : {}),
    status: plan.status,
    createdAt: plan.createdAt,
    updatedAt: plan.updatedAt,
    ...(plan.lineOff ? { lineOff: true } : {}),
    ...(plan.line ? { line: plan.line } : {}),
  }
}

/** 記録として読めるものだけ（形のおかしいものは、受付の一覧に出さない・書きかえない） */
export function isPlanRecord(value: unknown): value is VisitPlan {
  if (!value || typeof value !== 'object') return false
  const p = value as Partial<VisitPlan>
  return typeof p.id === 'string' && ID_RE.test(p.id) && typeof p.date === 'string' && YMD_RE.test(p.date) &&
    typeof p.name === 'string' && p.name.trim() !== '' && STATUSES.includes(p.status as VisitPlanStatus)
}

/** 受付の一覧に出す範囲：記録がまだの過去の分（PAST_UNMARKED_DAYS 日前まで）から先。古いものは渡さない */
export function receptionWindow(plans: VisitPlan[], today: string): ReceptionPlan[] {
  const from = addDaysYmd(today, -PAST_UNMARKED_DAYS)
  return plans.filter((p) => isPlanRecord(p) && p.date >= from).map(toReceptionPlan)
}

/** 外から来た文字を1行にする（改行・制御文字を除く・長さを切る） */
export function cleanPlanText(value: unknown, max: number): string {
  return String(typeof value === 'string' ? value : '')
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max)
}

const nameKey = (name: string) => name.normalize('NFKC').replace(/[\s　]/g, '')

/** 同じ日に、同じお名前の予定がもうあるか（受付はお名前だけで入れるので、カルテから選んだ予定とも比べる）。あればその予定 */
export function receptionDuplicate(plans: VisitPlan[], input: { date: string; name: string }): VisitPlan | undefined {
  const key = nameKey(input.name)
  return plans.find((p) => p.date === input.date && nameKey(String(p.name ?? '')) === key)
}

/** 日にちの確かめ。問題があれば画面に出す文、無ければ null */
export function receptionDateProblem(date: string, today: string): string | null {
  if (!YMD_RE.test(date) || Number.isNaN(Date.parse(`${date}T00:00:00Z`))) return '日にちを選んでください'
  if (date < addDaysYmd(today, -PAST_UNMARKED_DAYS)) return `${PAST_UNMARKED_DAYS}日より前の日にちは入れられません`
  if (date > addDaysYmd(today, RECEPTION_MAX_AHEAD_DAYS)) return '1年より先の日にちは入れられません'
  return null
}

/** 受付の画面から届く操作 */
export type ReceptionAction =
  | { action: 'add'; date: string; name: string; note: string; lineOff: boolean }
  | { action: 'status'; id: string; status: VisitPlanStatus }
  | { action: 'move'; id: string; date: string }
  | { action: 'remove'; id: string }

/** 届いた操作の形を確かめる（おかしなものは null）。文字は1行にして長さを切る。日にちが入れられる範囲かは、あとで確かめる */
export function parseReceptionAction(body: unknown): ReceptionAction | null {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null
  const b = body as Record<string, unknown>
  const id = typeof b.id === 'string' && ID_RE.test(b.id) ? b.id : ''
  const date = typeof b.date === 'string' && YMD_RE.test(b.date) ? b.date : ''
  if (b.action === 'add') {
    const name = cleanPlanText(b.name, MAX_PLAN_NAME_CHARS)
    if (!date || !name) return null
    return { action: 'add', date, name, note: cleanPlanText(b.note, MAX_PLAN_NOTE_CHARS), lineOff: b.lineOff === true }
  }
  if (b.action === 'status') {
    return id && STATUSES.includes(b.status as VisitPlanStatus) ? { action: 'status', id, status: b.status as VisitPlanStatus } : null
  }
  if (b.action === 'move') return id && date ? { action: 'move', id, date } : null
  if (b.action === 'remove') return id ? { action: 'remove', id } : null
  return null
}
