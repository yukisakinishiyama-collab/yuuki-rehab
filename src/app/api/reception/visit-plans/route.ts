/**
 * 受付の画面の来院予定（日にちだけ）：来院予定だけを読む・書く通り道
 * （2026-12-08 院長「受付でも来院予定（日にち）を入れられるように」）
 *
 * 受付のパスワードで通れる（src/proxy.ts の RECEPTION_PATHS の /api/reception）。院長・スタッフでも使える。
 * /api/sync（カルテ全部の控え）のかわりに、来院予定だけを返す・重ねる。カルテの中身・どのカルテの方か・LINE の宛先は返さない。
 * - GET  : { ok, today, plans }                       … 記録がまだの過去14日の分から先の来院予定
 * - POST : { action: 'add', date, name, note?, lineOff? } … 入れる（お名前だけ。同じ日に同じお名前があれば入れない）
 *          { action: 'status', id, status }              … 来院した／来なかった／予定に戻す
 *          { action: 'move', id, date }                  … 日にちを変える
 *          { action: 'remove', id }                      … 取り消す
 *          → { ok, today, plans, plan? }（できないときは { ok:false, error } と 4xx/5xx）
 * 入れたとき・日にちを変えたときの LINE（「ご来院の予定を承りました」）は、返事を返したあとで、院内アプリと同じ決まりで送る。
 * 決まりは lib/reception/visit-plans.ts、読み書きは lib/reception/visit-plans-server.ts。`npx tsx tools/test-reception-plans.mjs`
 */
import { after, NextResponse, type NextRequest } from 'next/server'
import { authEnabled, ROLE_HEADER } from '@/lib/marketing/auth'
import { parseReceptionAction } from '@/lib/reception/visit-plans'
import { applyReceptionAction, listReceptionPlans, notifyReceptionPlanLine, type ReceptionResult } from '@/lib/reception/visit-plans-server'

export const dynamic = 'force-dynamic'
export const maxDuration = 30

const NO_STORE = { 'Cache-Control': 'no-store' }
const ROLES = new Set(['admin', 'staff', 'reception'])

/** proxy が役割を付けて通した人だけ（パスワードを使っていない手元の開発では、だれでも） */
function signedIn(request: NextRequest): boolean {
  return !authEnabled() || ROLES.has(request.headers.get(ROLE_HEADER) ?? '')
}

const denied = () => NextResponse.json({ ok: false, error: 'ログインが必要です' }, { status: 401, headers: NO_STORE })

/** 受付に返すのは、一覧と、いま変えた予定だけ（サーバーの中だけで使う記録＝どのカルテの方か は返さない） */
function reply(result: ReceptionResult) {
  if (!result.ok) return NextResponse.json({ ok: false, error: result.error }, { status: result.status, headers: NO_STORE })
  return NextResponse.json(
    { ok: true, today: result.today, plans: result.plans, ...(result.plan ? { plan: result.plan } : {}) },
    { headers: NO_STORE },
  )
}

export async function GET(request: NextRequest) {
  if (!signedIn(request)) return denied()
  return reply(await listReceptionPlans())
}

export async function POST(request: NextRequest) {
  if (!signedIn(request)) return denied()
  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ ok: false, error: '内容を読み取れませんでした' }, { status: 400, headers: NO_STORE })
  }
  const action = parseReceptionAction(body)
  if (!action) return NextResponse.json({ ok: false, error: 'お名前と日にちを確かめてください' }, { status: 400, headers: NO_STORE })

  const result = await applyReceptionAction(action)
  // 入れたとき・日にちを変えたとき：LINE 連携の方へお知らせ（返事は待たせない。結果は予定の記録の印に残る）
  if (result.ok && result.changed && (action.action === 'add' || action.action === 'move')) {
    const plan = result.changed
    after(async () => {
      const line = await notifyReceptionPlanLine(plan)
      console.log('[reception] 来院予定の LINE:', line ?? '送らない')
    })
  }
  return reply(result)
}
