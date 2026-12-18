'use client'
/**
 * 経営方針の自動の提案（承認待ち）— 経営方針の画面の欄（院長のみ）
 *
 * 2026-12-18 院長「解決策の候補をだして実働できる段階まで自動で行い最終承認の確認だけは私に連絡」。DECISIONS.md
 * 毎週月曜の朝に自動で作られる候補（LINE にも届く）と、「今すぐ候補を作る」で作った候補を出し、ここでも承認・見送りができる。
 * API は /api/marketing/keiei/strategy/actions、決まりは lib/marketing/strategy-actions.ts
 */
import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { ChevronRight } from 'lucide-react'
import { metricDef } from '@/lib/marketing/pdca'
import { DECISION_TEXT, KIND_LABEL, metricLabel, REQUEST_DAYS, STATUS_LABEL, type StrategyBatch, type StrategyProposal } from '@/lib/marketing/strategy-actions'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'

interface ActionsData {
  batches: StrategyBatch[]
  running: number | null
}

/** 提案の一覧を読む（読めなければ null） */
async function fetchActions(): Promise<ActionsData | null> {
  try {
    const r = await fetch('/api/marketing/keiei/strategy/actions', { cache: 'no-store' })
    const d = (await r.json().catch(() => null)) as { ok?: boolean; batches?: StrategyBatch[]; running?: number } | null
    if (!r.ok || !d?.ok) return null
    return { batches: d.batches ?? [], running: typeof d.running === 'number' ? d.running : null }
  } catch {
    return null
  }
}

const md = (d: string) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`
const when = (iso: string) => {
  const t = new Date(new Date(iso).getTime() + 9 * 3_600_000)
  return `${t.getUTCMonth() + 1}/${t.getUTCDate()} ${String(t.getUTCHours()).padStart(2, '0')}:${String(t.getUTCMinutes()).padStart(2, '0')}`
}

function ProposalCard({ p, index, busy, onDecide }: { p: StrategyProposal; index: number; busy: boolean; onDecide: (action: 'approve' | 'decline', target: number) => void }) {
  const pending = p.status === 'pending'
  return (
    <li className={cn('rounded-lg border p-3', pending ? 'border-teal-700 bg-teal-50/40' : 'border-slate-200 bg-slate-50')}>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="rounded-full bg-slate-100 px-2 py-0.5 text-xs font-bold text-slate-800 ring-1 ring-slate-300">{KIND_LABEL[p.kind]}</span>
        <span className="font-bold text-slate-900">{p.title}</span>
        <span className={cn('rounded-full px-2 py-0.5 text-xs font-bold', p.status === 'done' ? 'bg-teal-100 text-teal-900' : p.status === 'failed' ? 'bg-amber-100 text-amber-900' : pending ? 'bg-white text-teal-900 ring-1 ring-teal-700' : 'bg-slate-200 text-slate-700')}>
          {STATUS_LABEL[p.status]}
        </span>
      </p>
      <p className="mt-1 text-slate-700">なぜ：{p.why}</p>

      {p.plan && (
        <div className="mt-2 rounded-lg bg-white p-2.5 ring-1 ring-slate-200">
          <p className="text-xs font-bold text-slate-500">承認すると始める施策（PDCA）</p>
          <p className="mt-1">
            <span className="font-bold">ねらい</span>：{p.plan.purpose}
          </p>
          {p.plan.hypothesis && (
            <p>
              <span className="font-bold">仮説</span>：{p.plan.hypothesis}
            </p>
          )}
          <p>
            <span className="font-bold">目標</span>：{metricLabel(p.plan.metric)} {p.plan.target.toLocaleString('ja-JP')}
            {metricDef(p.plan.metric).unit}（{md(p.plan.start)}〜{md(p.plan.end)}。数字は自動で集計）
          </p>
          <p className="mt-1 font-bold">やること</p>
          <ol className="list-decimal space-y-0.5 pl-5">
            {p.plan.actions.map((a) => (
              <li key={a}>{a}</li>
            ))}
          </ol>
          {p.plan.cautions.length > 0 && (
            <ul className="mt-1 space-y-0.5 text-xs text-amber-900">
              {p.plan.cautions.map((c) => (
                <li key={c}>注意：{c}</li>
              ))}
            </ul>
          )}
        </div>
      )}
      {p.review && (
        <div className="mt-2 rounded-lg bg-white p-2.5 ring-1 ring-slate-200">
          <p className="text-xs font-bold text-slate-500">承認すると残す振り返り（施策「{p.review.itemTitle}」を完了にします）</p>
          <p className="mt-1">
            <span className="font-bold">判断</span>：{DECISION_TEXT[p.review.decision]}
          </p>
          <p>
            <span className="font-bold">学んだこと</span>：{p.review.learned}
          </p>
          <p>
            <span className="font-bold">次にやること</span>：{p.review.next}
          </p>
        </div>
      )}
      {p.startDate && <p className="mt-2">承認すると、{p.startDate} を90日計画の1日目にします。</p>}

      <p className="mt-1 text-xs text-slate-500">
        {p.ai ? 'AI が院の数字に合わせて作った案です。' : p.kind === 'task' ? '経営方針の決まった下書きです。' : '数字から作った案です。'}
        {p.note ? ` ${p.note}` : ''}
        {p.decidedAt ? `（${when(p.decidedAt)}）` : ''}
      </p>

      {pending && (
        <div className="mt-2 flex flex-wrap gap-2">
          <Button type="button" className="font-bold" disabled={busy} onClick={() => onDecide('approve', index)}>
            承認して実行する
          </Button>
          <Button type="button" variant="outline" disabled={busy} onClick={() => onDecide('decline', index)}>
            見送る
          </Button>
        </div>
      )}
      {p.status === 'done' && (p.resultId || p.review) && (
        <Link href="/marketing/sales/pdca" className="mt-1 inline-flex min-h-10 items-center text-xs font-bold text-teal-800 hover:underline">
          PDCA（施策）で見る
          <ChevronRight className="h-3.5 w-3.5" aria-hidden />
        </Link>
      )}
    </li>
  )
}

export default function StrategyProposals({ onProgressChange }: { onProgressChange?: () => void }) {
  const [batches, setBatches] = useState<StrategyBatch[] | null>(null)
  const [running, setRunning] = useState<number | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')

  const apply = useCallback((d: ActionsData | null) => {
    if (!d) {
      setBatches((b) => b ?? [])
      setError('自動の提案を読めませんでした')
      return
    }
    setBatches(d.batches)
    setRunning(d.running)
  }, [])
  const load = useCallback(async () => apply(await fetchActions()), [apply])

  useEffect(() => {
    // 画面を開いたときに読む（表示を変えるのは読み終わってから）
    let alive = true
    fetchActions().then((d) => alive && apply(d))
    return () => {
      alive = false
    }
  }, [apply])

  async function post(body: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const r = await fetch('/api/marketing/keiei/strategy/actions', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      const d = (await r.json().catch(() => null)) as Record<string, unknown> | null
      if (!r.ok || !d?.ok) throw new Error(typeof d?.error === 'string' ? d.error : `HTTP ${r.status}`)
      return d
    } catch (e) {
      setError(e instanceof Error ? e.message : '通信に失敗しました')
      return null
    } finally {
      setBusy(false)
    }
  }

  async function build() {
    const d = await post({ op: 'build' })
    if (d) setMessage(d.batch ? '候補を作りました。中身を確かめて、承認するものを選んでください。' : String(d.reason ?? 'いま承認をお願いする候補はありません'))
    await load()
  }

  async function decide(batchId: string, action: 'approve' | 'decline', target: number | 'all') {
    const d = await post({ op: action, batchId, target })
    if (d) {
      const acted = (d.acted as StrategyProposal[] | undefined) ?? []
      setMessage(action === 'approve' ? `実行しました（${acted.filter((p) => p.status === 'done').length}件${acted.some((p) => p.status === 'failed') ? '・できなかったものがあります' : ''}）` : `見送りました（${acted.length}件）`)
      onProgressChange?.()
    }
    await load()
  }

  const latest = batches?.[0] ?? null
  const pendingCount = latest ? latest.proposals.filter((p) => p.status === 'pending').length : 0
  const older = (batches ?? []).slice(1)

  return (
    <section id="proposals" className="scroll-mt-20 rounded-xl border-2 border-teal-700 bg-white p-4" aria-label="自動の提案">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h2 className="font-bold text-slate-900">自動の提案（承認待ち {pendingCount}件）</h2>
          <p className="mt-0.5 text-xs text-slate-600">
            毎週月曜の朝、方針の段階と数字から候補を選び、すぐ始められる施策の形に整えて、院長の LINE へ承認のお願いを送ります。承認したものだけ実行します（施策は PDCA に入り、数字は自動で集計）。患者さんへは何も送りません。お願いは{REQUEST_DAYS}日で期限が切れます。
          </p>
        </div>
        <Button type="button" variant="outline" disabled={busy} onClick={() => void build()}>
          {busy ? '作っています…' : '今すぐ候補を作る'}
        </Button>
      </div>

      {error && (
        <p role="alert" className="mt-2 rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900 ring-1 ring-amber-200">
          {error}
        </p>
      )}
      {message && (
        <p role="status" className="mt-2 rounded-lg bg-teal-50 px-3 py-2 text-sm text-teal-900 ring-1 ring-teal-200">
          {message}
        </p>
      )}

      <div className="mt-3 text-sm text-slate-800">
        {batches === null ? (
          <p className="text-slate-500">読み込み中…</p>
        ) : !latest ? (
          <p className="text-slate-600">まだ候補はありません。次の月曜の朝に自動で作ります（「今すぐ候補を作る」でも作れます）。</p>
        ) : (
          <>
            <p className="text-xs text-slate-500">
              {when(latest.createdAt)}に{latest.source === 'weekly' ? '自動で' : '画面から'}作った候補・{latest.status}
              {latest.notified ? `・LINE：${latest.notified.delivered ? '送りました' : `送れませんでした（${latest.notified.reason ?? '理由不明'}）`}` : ''}
              {running !== null ? `・進行中の施策 ${running}件` : ''}
            </p>
            <ul className="mt-2 space-y-2">
              {latest.proposals.map((p, i) => (
                <ProposalCard key={p.key} p={p} index={i} busy={busy} onDecide={(action, target) => void decide(latest.id, action, target)} />
              ))}
            </ul>
            {pendingCount > 1 && (
              <div className="mt-2 flex flex-wrap gap-2">
                <Button type="button" className="font-bold" disabled={busy} onClick={() => void decide(latest.id, 'approve', 'all')}>
                  全部承認して実行する
                </Button>
                <Button type="button" variant="outline" disabled={busy} onClick={() => void decide(latest.id, 'decline', 'all')}>
                  今回は全部見送る
                </Button>
              </div>
            )}
          </>
        )}
        {older.length > 0 && (
          <details className="mt-3">
            <summary className="min-h-10 cursor-pointer text-xs font-bold text-slate-600">これまでの提案（{older.length}回）</summary>
            <ul className="mt-1 space-y-1 text-xs text-slate-700">
              {older.map((b) => (
                <li key={b.id}>
                  {when(b.createdAt)}：{b.proposals.map((p) => `${p.title}（${STATUS_LABEL[p.status]}）`).join('／')}
                </li>
              ))}
            </ul>
          </details>
        )}
      </div>
    </section>
  )
}
