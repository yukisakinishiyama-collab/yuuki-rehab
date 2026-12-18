/**
 * 経営方針の自動の提案（候補 → 実働できる形 → 院長の承認 → 実行）（院長のみ）
 *
 * GET  … { batches }（新しい順・5件まで。期限が切れた「承認待ち」は「期限切れ」にして返す）
 * POST … { op: 'build' }                                  今すぐ候補を作る（LINE へは送らない。画面で承認する）
 *        { op: 'approve' | 'decline', batchId, target }    承認・見送り（target は何番目（0から）か 'all'）
 * 2026-12-18 院長「解決策の候補をだして実働できる段階まで自動で行い最終承認の確認だけは私に連絡」。DECISIONS.md
 * 決まりは lib/marketing/strategy-actions.ts、サーバーは lib/marketing/strategy-actions-server.ts
 */
import { NextRequest, NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/marketing/auth'
import { buildBatch, decideProposals, getActionsStore, runningCount, settleExpired } from '@/lib/marketing/strategy-actions-server'

export const dynamic = 'force-dynamic'
export const maxDuration = 120

export async function GET(request: NextRequest) {
  const denied = requireAdmin(request)
  if (denied) return denied
  const store = await getActionsStore()
  settleExpired(store, new Date())
  return NextResponse.json({ ok: true, batches: store.batches.slice(0, 5), running: await runningCount() })
}

export async function POST(request: NextRequest) {
  const denied = requireAdmin(request)
  if (denied) return denied
  const body = (await request.json().catch(() => null)) as { op?: unknown; batchId?: unknown; target?: unknown } | null
  if (!body || typeof body.op !== 'string') return NextResponse.json({ ok: false, error: '内容の形が正しくありません' }, { status: 400 })
  if (body.op === 'build') {
    const r = await buildBatch('page')
    return NextResponse.json({ ok: true, batch: r.batch, reason: r.reason })
  }
  if (body.op === 'approve' || body.op === 'decline') {
    const target = body.target === 'all' ? 'all' : typeof body.target === 'number' && Number.isInteger(body.target) && body.target >= 0 && body.target < 20 ? body.target : null
    if (typeof body.batchId !== 'string' || !/^[A-Za-z0-9_-]{8,40}$/.test(body.batchId) || target === null) {
      return NextResponse.json({ ok: false, error: 'どの候補かが分かりません' }, { status: 400 })
    }
    const r = await decideProposals(body.batchId, body.op === 'approve' ? 'ok' : 'no', target)
    if (!r.ok) return NextResponse.json({ ok: false, error: r.error }, { status: 409 })
    return NextResponse.json({ ok: true, acted: r.acted })
  }
  return NextResponse.json({ ok: false, error: 'できない操作です' }, { status: 400 })
}
