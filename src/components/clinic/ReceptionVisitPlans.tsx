'use client'
// ──────────────────────────────────────────────
// 受付の画面の「来院予定（日にち）」（2026-12-08 院長「受付でも来院予定（日にち）を入れられるように」）
//
// 院内アプリの「来院予定（日にち）」（VisitPlansPanel）と同じ一覧を、受付の画面（/uketsuke）で使えるようにしたもの。
// ちがうのは記録の置き場所の読み方だけ：
// - 院内アプリ … 端末の pt_visit_plans（カルテと同じ入れ物を /api/sync でそろえる）
// - 受付     … 端末には何も置かない。サーバーの /api/reception/visit-plans が来院予定だけを返す・重ねる
//                 （カルテの中身・どのカルテの方か は受付に来ない。lib/reception/visit-plans-server.ts）
// そのため、受付は「カルテから選ぶ」ができない（お名前を入れる）。LINE のお知らせ・予約表の「時間未定」の欄・
// 院内アプリの一覧には、院内アプリから入れたときと同じように出る。
// ここに、カルテの記録を読む部品（patient-store・sync-service・VisitPlansPanel など）を入れないこと（tools/test-reception.mjs）
// 決まり（並べ方・文字の長さ・印）は lib/visit-plans.ts を使う
// ──────────────────────────────────────────────
import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react'
import { CalendarCheck, CalendarDays, Check, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { Panel } from './Panel'
import {
  MAX_PLAN_NAME_CHARS, MAX_PLAN_NOTE_CHARS, PAST_UNMARKED_DAYS, VISIT_PLAN_STATUS_LABEL, addDaysYmd,
  groupVisitPlans, jstToday, planDateLabel, planLineBadge,
  type VisitPlanLineResult, type VisitPlanStatus,
} from '@/lib/visit-plans'
import type { ReceptionAction, ReceptionPlan } from '@/lib/reception/visit-plans'

const API = '/api/reception/visit-plans'
/** 見ているあいだ、ほかの端末（院内アプリ）で入れた分を取り込む間隔 */
const POLL_MS = 30_000
/** 入れた・日にちを変えたあと、LINE のお知らせの印が付くころに読み直す */
const LINE_BADGE_DELAY_MS = 5_000

const fieldClass = 'h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-800 placeholder:text-slate-500 focus:border-teal-600 focus:outline-none focus:ring-2 focus:ring-teal-600/30'

const STATUS_TONE: Record<VisitPlanStatus, string> = {
  planned: 'bg-teal-50 text-teal-800 ring-teal-200',
  visited: 'bg-slate-100 text-slate-700 ring-slate-200',
  no_show: 'bg-amber-50 text-amber-900 ring-amber-200',
}

const LINE_TONE: Record<VisitPlanLineResult, string> = {
  sent: 'bg-green-50 text-green-800 ring-green-200',
  test: 'bg-slate-50 text-slate-600 ring-slate-200',
  off: 'bg-slate-50 text-slate-600 ring-slate-200',
  not_linked: 'bg-white text-slate-500 ring-slate-200',
  error: 'bg-amber-50 text-amber-900 ring-amber-200',
}

export type SendResult = { ok: true; plan?: ReceptionPlan } | { ok: false; error: string }

export interface ReceptionPlansStore {
  plans: ReceptionPlan[]
  /** loading … まだ1回も読めていない／ready … 読めた／error … 読めなかった（plans は前に読めた分のまま） */
  state: 'loading' | 'ready' | 'error'
  error: string
  /** 操作を送る（入れる・状態・日にち・取り消す）。できたら一覧も新しくなる */
  send: (action: ReceptionAction) => Promise<SendResult>
  reload: () => void
}

type ApiReply = { ok?: boolean; plans?: ReceptionPlan[]; plan?: ReceptionPlan; error?: string }

/**
 * 受付の来院予定の読み書き（サーバーの来院予定だけの通り道）。
 * watching … 見ているあいだ true（30秒ごとに取り込む。画面が隠れているあいだは止める）
 */
export function useReceptionPlans(watching: boolean): ReceptionPlansStore {
  const [plans, setPlans] = useState<ReceptionPlan[]>([])
  const [state, setState] = useState<ReceptionPlansStore['state']>('loading')
  const [error, setError] = useState('')
  // あとから送った通信の返事だけを使う（遅れて届いた古い返事で、新しい一覧を戻さないように）
  const seqRef = useRef(0)

  const apply = useCallback((seq: number, data: ApiReply | null, ok: boolean) => {
    if (seq < seqRef.current) return
    if (ok && data?.ok && Array.isArray(data.plans)) {
      setPlans(data.plans)
      setState('ready')
      setError('')
    } else {
      setState((s) => (s === 'ready' ? 'ready' : 'error'))
      setError(data?.error || '来院予定を読めませんでした。通信の状態を確かめてください。')
    }
  }, [])

  const reload = useCallback(() => {
    const seq = ++seqRef.current
    fetch(API, { cache: 'no-store' })
      .then(async (res) => apply(seq, (await res.json().catch(() => null)) as ApiReply | null, res.ok))
      .catch(() => apply(seq, null, false))
  }, [apply])

  const send = useCallback(async (action: ReceptionAction): Promise<SendResult> => {
    const seq = ++seqRef.current
    try {
      const res = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(action) })
      const data = (await res.json().catch(() => null)) as ApiReply | null
      if (!res.ok || !data?.ok) return { ok: false, error: data?.error || '保存できませんでした。もう一度お試しください。' }
      apply(seq, data, true)
      // LINE のお知らせの印は、返事のあとで付く
      if (action.action === 'add' || action.action === 'move') window.setTimeout(reload, LINE_BADGE_DELAY_MS)
      return { ok: true, plan: data.plan }
    } catch {
      return { ok: false, error: '通信できませんでした。通信の状態を確かめて、もう一度お試しください。' }
    }
  }, [apply, reload])

  // はじめに1回読む
  useEffect(() => {
    reload()
  }, [reload])

  // 見ているあいだは、ほかの端末の分を取り込む（画面に戻ってきたときも）
  useEffect(() => {
    if (!watching) return
    const tick = () => {
      if (!document.hidden) reload()
    }
    const timer = window.setInterval(tick, POLL_MS)
    document.addEventListener('visibilitychange', tick)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', tick)
    }
  }, [watching, reload])

  return { plans, state, error, send, reload }
}

/** 1人分の行（名前・メモ・状態・ボタン） */
export function ReceptionPlanRow({ plan, today, store, showDate = false, onDone }: {
  plan: ReceptionPlan
  today: string
  store: ReceptionPlansStore
  showDate?: boolean
  /** 操作が終わったあと（小さな画面を閉じる など） */
  onDone?: () => void
}) {
  const [moving, setMoving] = useState(false)
  const [moveTo, setMoveTo] = useState(plan.date)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')

  async function run(action: ReceptionAction) {
    setBusy(true)
    setProblem('')
    const r = await store.send(action)
    setBusy(false)
    if (!r.ok) {
      setProblem(r.error)
      return
    }
    setMoving(false)
    onDone?.()
  }

  function move() {
    if (!moveTo || moveTo === plan.date) {
      setMoving(false)
      return
    }
    void run({ action: 'move', id: plan.id, date: moveTo })
  }

  function remove() {
    if (!window.confirm(`${planDateLabel(plan.date, today)} の ${plan.name} さんの来院予定を取り消しますか？`)) return
    void run({ action: 'remove', id: plan.id })
  }

  const line = planLineBadge(plan)

  return (
    <li className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2 py-2.5 first:pt-0 last:pb-0">
      <div className="min-w-0">
        <p className="flex flex-wrap items-baseline gap-x-2 text-sm">
          {showDate && <span className="text-xs font-semibold text-slate-600">{planDateLabel(plan.date, today)}</span>}
          <span className="font-bold text-slate-900 break-keep wrap-anywhere">{plan.name}</span>
          <span className={cn('inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold ring-1', STATUS_TONE[plan.status])}>
            {VISIT_PLAN_STATUS_LABEL[plan.status]}
          </span>
          {line && (
            <span className={cn('inline-flex items-center rounded-full px-2 py-0.5 text-xs font-semibold ring-1', LINE_TONE[line.result])}>
              {line.label}
            </span>
          )}
        </p>
        {plan.note && <p className="mt-0.5 text-sm text-slate-700">{plan.note}</p>}
        {moving && (
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <label className="sr-only" htmlFor={`move-${plan.id}`}>新しい日にち</label>
            <input id={`move-${plan.id}`} type="date" value={moveTo} min={addDaysYmd(today, -PAST_UNMARKED_DAYS)} onChange={e => setMoveTo(e.target.value)}
              className={cn(fieldClass, 'w-44')} />
            <Button type="button" size="sm" onClick={move} disabled={busy}>この日にする</Button>
            <Button type="button" size="sm" variant="ghost" onClick={() => { setMoving(false); setMoveTo(plan.date) }}>やめる</Button>
          </div>
        )}
        {problem && <p role="alert" className="mt-1 text-sm text-red-700">{problem}</p>}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {plan.status === 'planned' ? (
          <>
            <Button type="button" size="sm" disabled={busy} onClick={() => run({ action: 'status', id: plan.id, status: 'visited' })} className="max-lg:min-h-10">
              <Check className="mr-1 h-4 w-4" aria-hidden />来院した
            </Button>
            <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => run({ action: 'status', id: plan.id, status: 'no_show' })} className="max-lg:min-h-10">来なかった</Button>
          </>
        ) : (
          <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => run({ action: 'status', id: plan.id, status: 'planned' })} className="max-lg:min-h-10">予定に戻す</Button>
        )}
        {!moving && (
          <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={() => setMoving(true)} className="max-lg:min-h-10">日にちを変える</Button>
        )}
        <Button type="button" size="sm" variant="ghost" disabled={busy} onClick={remove} className="text-red-700 hover:text-red-800 max-lg:min-h-10">取り消す</Button>
      </div>
    </li>
  )
}

/**
 * 来院予定を入れる欄（日にち・お名前・メモ）。受付はお名前を入れる（カルテからは選ばない）。
 * initialDate … はじめに選んでおく日にち／onAdded … 入れたあと（小さな画面を閉じる など）
 */
export function ReceptionPlanAddForm({ store, initialDate, onAdded, autoFocus = false }: {
  store: ReceptionPlansStore
  initialDate?: string
  onAdded?: (plan?: ReceptionPlan) => void
  autoFocus?: boolean
}) {
  const today = jstToday()
  const uid = useId()
  const [date, setDate] = useState(initialDate || today)
  const [name, setName] = useState('')
  const [note, setNote] = useState('')
  const [lineOn, setLineOn] = useState(true)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null)

  async function add(e: FormEvent) {
    e.preventDefault()
    if (!date) {
      setMessage({ tone: 'error', text: '日にちを選んでください' })
      return
    }
    if (!name.trim()) {
      setMessage({ tone: 'error', text: 'お名前を入れてください' })
      return
    }
    setBusy(true)
    setMessage(null)
    const r = await store.send({ action: 'add', date, name, note, lineOff: !lineOn })
    setBusy(false)
    if (!r.ok) {
      setMessage({ tone: 'error', text: r.error })
      return
    }
    setName('')
    setNote('')
    // 「LINE でお知らせする」は、1人ごとに初め（チェックあり）に戻す（外したまま、次の方にも送らないことが無いように）
    setLineOn(true)
    setMessage({ tone: 'ok', text: `${planDateLabel(r.plan?.date ?? date, today)} に ${r.plan?.name ?? name.trim()} さんを入れました` })
    onAdded?.(r.plan)
  }

  const quick = [
    { label: '今日', value: today },
    { label: '明日', value: addDaysYmd(today, 1) },
    { label: 'あさって', value: addDaysYmd(today, 2) },
  ]

  return (
    <form onSubmit={add} className="space-y-3">
      <div>
        <p className="mb-1 text-sm font-medium text-slate-700">日にち</p>
        <div className="flex flex-wrap items-center gap-2">
          {quick.map(q => (
            <button key={q.label} type="button" onClick={() => setDate(q.value)} aria-pressed={date === q.value}
              className={cn('min-h-10 rounded-lg px-3 text-sm font-bold ring-1 transition-colors',
                date === q.value ? 'bg-teal-700 text-white ring-teal-700' : 'bg-white text-slate-700 ring-slate-300 hover:bg-slate-50')}>
              {q.label}
            </button>
          ))}
          <label className="sr-only" htmlFor={`${uid}-date`}>日にちを選ぶ</label>
          <input id={`${uid}-date`} type="date" value={date} min={addDaysYmd(today, -PAST_UNMARKED_DAYS)} onChange={e => setDate(e.target.value)}
            className={cn(fieldClass, 'w-44')} />
          {date && <span className="text-sm font-semibold text-teal-800">{planDateLabel(date, today)}</span>}
        </div>
      </div>

      <div>
        <label htmlFor={`${uid}-name`} className="mb-1 block text-sm font-medium text-slate-700">患者さんのお名前</label>
        <input id={`${uid}-name`} value={name} onChange={e => setName(e.target.value)} maxLength={MAX_PLAN_NAME_CHARS}
          autoComplete="off" autoFocus={autoFocus} placeholder="例：山田 太郎" className={fieldClass} />
        <p className="mt-1 text-xs text-slate-500">ご家族などで同じお名前の方がいるときは、メモに書いておいてください。</p>
      </div>

      <div>
        <label htmlFor={`${uid}-note`} className="mb-1 block text-sm font-medium text-slate-700">メモ（任意）</label>
        <input id={`${uid}-note`} value={note} onChange={e => setNote(e.target.value)} maxLength={MAX_PLAN_NOTE_CHARS}
          placeholder="例：夕方ごろ・部活のあと・テーピングだけ" className={fieldClass} />
        <p className="mt-1 text-xs text-slate-500">メモは院内だけで見ます（患者さんには送りません）。</p>
      </div>

      <label className="flex min-h-10 items-start gap-2 text-sm text-slate-700">
        <input type="checkbox" checked={lineOn} onChange={e => setLineOn(e.target.checked)} className="mt-1 h-4 w-4 shrink-0" />
        <span>
          LINE でお知らせする（公式LINE と連携している方だけ。入れたときの「ご来院の予定を承りました」と、前日のお知らせ）
          {!lineOn && <span className="block text-xs text-slate-500">チェックを外すと、この予定は LINE でお知らせしません（入れたとき・前日とも）。</span>}
        </span>
      </label>

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={busy} className="h-11 rounded-lg font-bold">{busy ? '入れています…' : '来院予定に入れる'}</Button>
        {message && (
          <p role={message.tone === 'error' ? 'alert' : 'status'} className={cn('text-sm', message.tone === 'error' ? 'text-red-700' : 'text-teal-800')}>
            {message.text}
          </p>
        )}
      </div>
    </form>
  )
}

/** 受付の画面の「来院予定（日にち）」：入れる・これからの予定・記録がまだの過去の分 */
export default function ReceptionVisitPlans({ store }: { store: ReceptionPlansStore }) {
  const today = jstToday()
  const grouped = useMemo(() => groupVisitPlans(store.plans, today), [store.plans, today])

  return (
    <div className="space-y-4">
      {store.state === 'error' && (
        <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2">
          <p className="text-sm font-bold text-amber-900">{store.error}</p>
          <Button type="button" size="sm" onClick={store.reload}>もう一度読む</Button>
        </div>
      )}

      <Panel title="来院予定を入れる（日にちだけ）" icon={CalendarDays}>
        <p className="mb-3 text-sm text-slate-600">
          時間を決めずに「◯日に行きます」と聞いた方を書いておく一覧です。予約表の空きは減りません。公式LINE と連携している方には、入れたときと前日に LINE でお知らせします。予約表の「時間未定」の欄にも、同じ予定が出ます。
        </p>
        <ReceptionPlanAddForm store={store} />
      </Panel>

      <Panel title="これからの来院予定" icon={CalendarCheck} meta={grouped.upcoming.length ? `${grouped.upcoming.reduce((n, d) => n + d.plans.length, 0)}人` : undefined}>
        {store.state === 'loading' ? (
          <p className="text-sm text-slate-600">来院予定を読んでいます…</p>
        ) : grouped.upcoming.length === 0 ? (
          <p className="text-sm text-slate-600">これからの来院予定はありません。</p>
        ) : (
          <div className="space-y-4">
            {grouped.upcoming.map(day => (
              <section key={day.date}>
                <h3 className={cn('mb-1.5 text-sm font-bold', day.date === today ? 'text-teal-800' : 'text-slate-800')}>
                  {day.label}<span className="ml-2 font-normal text-slate-500">{day.plans.length}人</span>
                </h3>
                <ul className="divide-y divide-slate-100 rounded-lg border border-slate-200 px-3 py-2.5">
                  {day.plans.map(p => <ReceptionPlanRow key={p.id} plan={p} today={today} store={store} />)}
                </ul>
              </section>
            ))}
          </div>
        )}
        {grouped.later > 0 && <p className="mt-3 text-xs text-slate-500">ほかに、2か月より先の予定が {grouped.later} 件あります。</p>}
      </Panel>

      {grouped.unmarked.length > 0 && (
        <Panel title="来院したかの記録がまだの予定" meta={`過去${PAST_UNMARKED_DAYS}日`} attention>
          <ul className="divide-y divide-slate-100">
            {grouped.unmarked.map(p => <ReceptionPlanRow key={p.id} plan={p} today={today} store={store} showDate />)}
          </ul>
        </Panel>
      )}
    </div>
  )
}

export type ReceptionPlanDialogState = { mode: 'add'; date: string } | { mode: 'plan'; id: string }

/** 予約表の「時間未定」の欄から開く小さな画面（入れる／来院した・来なかった・日にちを変える・取り消す） */
export function ReceptionPlanDialog({ state, store, onClose }: { state: ReceptionPlanDialogState; store: ReceptionPlansStore; onClose: () => void }) {
  const today = jstToday()

  // Esc で閉じる
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onClose])

  const plan = state.mode === 'plan' ? store.plans.find(p => p.id === state.id) : undefined
  const title =
    state.mode === 'add'
      ? `${planDateLabel(state.date, today)} に、時間を決めない来院予定を入れる`
      : plan
        ? `${planDateLabel(plan.date, today)} の来院予定（時間未定）`
        : '来院予定（時間未定）'

  return (
    <div className="fixed inset-0 z-[70] flex items-end justify-center bg-slate-900/50 sm:items-center sm:p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={title}
        className="max-h-[90dvh] w-full overflow-y-auto rounded-t-2xl bg-white p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-xl sm:max-w-xl sm:rounded-2xl sm:pb-5"
        onClick={e => e.stopPropagation()}
      >
        <div className="mb-3 flex items-start justify-between gap-3">
          <h2 className="text-base font-black text-slate-900">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            className="inline-flex min-h-10 shrink-0 items-center gap-1 rounded-lg px-2 text-sm font-bold text-slate-600 hover:bg-slate-100"
          >
            <X className="h-4 w-4" aria-hidden />
            閉じる
          </button>
        </div>
        {state.mode === 'add' ? (
          <>
            <p className="mb-3 text-sm text-slate-600">予約表の空きは減りません。公式LINE と連携している方には、LINE でお知らせします。</p>
            <ReceptionPlanAddForm store={store} initialDate={state.date} autoFocus onAdded={onClose} />
          </>
        ) : plan ? (
          <ul>
            <ReceptionPlanRow plan={plan} today={today} store={store} onDone={onClose} />
          </ul>
        ) : (
          <p className="text-sm text-slate-600">この来院予定は、もう取り消されています。</p>
        )}
      </div>
    </div>
  )
}
