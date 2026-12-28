'use client'
// ──────────────────────────────────────────────
// 受付の画面（/uketsuke）：予約システムの予約管理画面と、来院予定（日にち）
// （2026-12-08 院長「受付を新たに雇用するので、予約管理画面のみでカルテや他のサイトにはアクセスできないように」
//  「受付でも来院予定（日にち）を入れられるように」）
//
// 受付のパスワード（MARKETING_RECEPTION_PASSWORD）で開けるのは、この画面だけ（src/proxy.ts）。
// 院内アプリの枠（メニュー・カルテの同期・録音）は使わない。カルテの記録（端末の pt_*・/api/sync）を読む部品を
// ここに入れないこと：受付に通している API は /api/yoyaku/admin-url と /api/reception/** だけなので、入れても動かない。
// - 予約表（時間）… 予約システムの予約管理画面（予約表・空き・登録・キャンセル）
// - 来院予定（日にち）… 来院予定だけを読む・書く通り道（/api/reception/visit-plans）を使う一覧（ReceptionVisitPlans）。
//   予約表の「時間未定」の欄にも同じ予定を出す（合図の形は lib/yoyaku-lane.ts。院内アプリの「予約」と同じ）
// 院内アプリの「予約」にあって、この画面に無いもの：日報・お名前を押してカルテを開く・来院予定をカルテから選ぶ
// 予約管理画面のログイン（管理チケット。12時間）の読み直しは、院内アプリの「予約」と同じ決まり（lib/yoyaku-ticket.ts）。
// ──────────────────────────────────────────────
import { useCallback, useEffect, useRef, useState } from 'react'
import { preconnect } from 'react-dom'
import { CalendarCheck, CalendarClock, ExternalLink, Loader2, RefreshCw } from 'lucide-react'
import { buttonVariants } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { RESERVE_URL } from '@/lib/marketing/clinic'
import { jstToday } from '@/lib/visit-plans'
import { KARTE_HELLO_ACK, lanePlansMessage, parseLaneRequest } from '@/lib/yoyaku-lane'
import { ADMIN_CHECK_INTERVAL_MS, adminFrameAge, adminFrameNotice, shouldAutoRefresh, sleptMs, type AdminFrameAge } from '@/lib/yoyaku-ticket'
import {
  frameVisibleMessage, isReservationOrigin,
  LOAD_HISTORY_KEY, loadingText, parseLoadHistory, rememberLoadMs, typicalLoadSeconds,
} from '@/lib/yoyaku-preload'
import DeviceGate from './DeviceGate'
import ReceptionVisitPlans, { ReceptionPlanDialog, useReceptionPlans, type ReceptionPlanDialogState } from './ReceptionVisitPlans'

type View = 'slots' | 'plans'

const ROLE_LABEL: Record<string, string> = { admin: '院長', staff: 'スタッフ', reception: '受付', local: '開発（パスワードなし）' }

/** 新しい署名つきのURL（＝新しい管理チケット）をもらう。取れなければ null */
async function fetchAdminUrl(): Promise<{ url: string; signed: boolean } | null> {
  try {
    const res = await fetch('/api/yoyaku/admin-url', { cache: 'no-store' })
    if (!res.ok) return null
    const d = (await res.json()) as { ok?: boolean; url?: string; signed?: boolean }
    return d.ok && d.url ? { url: d.url, signed: d.signed !== false } : null
  } catch {
    return null
  }
}

function readLoadHistory(): number[] {
  try {
    return parseLoadHistory(localStorage.getItem(LOAD_HISTORY_KEY))
  } catch {
    return []
  }
}

export default function ReceptionYoyaku() {
  // 予約システムの入口へ、先に通り道をつないでおく
  preconnect('https://script.google.com')
  // 予約表（時間）と来院予定（日にち）の、どちらを見ているか。予約の画面（iframe）が見えているのは予約表のときだけ
  const [view, setView] = useState<View>('slots')
  const frameShownRef = useRef(true)
  const [adminUrl, setAdminUrl] = useState('')
  const adminUrlRef = useRef('')
  // 「読み直す」を押した回数（行き先が同じでも iframe を作り直すため）
  const [reloads, setReloads] = useState(0)
  // 予約の画面を開くURLが取れなかった（通信が切れた など）
  const [failed, setFailed] = useState(false)
  // 予約の画面が開き終わったか（iframe の読みこみ、または予約画面からの合図）。読み直すたびに false に戻す
  const [ready, setReady] = useState(false)
  const startedAtRef = useRef(0)
  const [elapsed, setElapsed] = useState(0)
  const [typical, setTypical] = useState<number | null>(null)
  // 署名つきのURLを読みこんだ時刻（管理チケットの期限を数える。署名なし＝パスワードで入るときは 0）
  const loadedAtRef = useRef(0)
  const [age, setAge] = useState<AdminFrameAge>('fresh')
  const [refreshing, setRefreshing] = useState(false)
  // 予約の画面の中（予約システムのページ）。合図が届いたときに控え、見えているかを知らせる
  const frameWindowRef = useRef<{ win: Window; origin: string } | null>(null)
  const [toast, setToast] = useState('')
  // 来院予定（日にちだけ）。来院予定だけの通り道から読む（この画面を開いているあいだ、30秒ごとに取り込む）
  const store = useReceptionPlans(true)
  const plansRef = useRef(store.plans)
  // 予約表の「時間未定」の欄：予約の画面がいま見ている日と、欄から開く小さな画面（入れる／来院予定）
  const laneDateRef = useRef('')
  const [planDialog, setPlanDialog] = useState<ReceptionPlanDialogState | null>(null)
  // どの役割のパスワードで入っているか（受付の端末に、院長・スタッフのログインが残っていないかに気づけるように）
  const [who, setWho] = useState<{ role: string; ip?: string; ipLimited?: boolean } | null>(null)

  // 予約の画面へ「いま見えているか」を知らせる（見えていないあいだは、予約システムが20秒ごとの読み直しを止める）
  const postFrameVisible = useCallback(() => {
    const target = frameWindowRef.current
    if (!target) return
    try {
      target.win.postMessage(frameVisibleMessage(frameShownRef.current && !document.hidden), { targetOrigin: target.origin })
    } catch {
      // 送れなくても、予約の画面は今までどおり動く
    }
  }, [])

  // 予約の画面の「時間未定」の欄へ、いま見ている日の来院予定を渡す（お名前・メモ・状態だけ）
  const postLanePlans = useCallback(() => {
    const target = frameWindowRef.current
    const date = laneDateRef.current
    if (!target || !date) return
    try {
      target.win.postMessage(lanePlansMessage(date, plansRef.current), { targetOrigin: target.origin })
    } catch {
      // 送れなくても、予約の画面は今までどおり動く（欄が「読み込み中」のままになるだけ）
    }
  }, [])

  // 来院予定が変わったら（この画面で入れた・院内アプリで入れた分を取り込んだ）、欄へ渡し直す
  useEffect(() => {
    plansRef.current = store.plans
    postLanePlans()
  }, [store.plans, postLanePlans])

  // 予約表と来院予定を切りかえたとき：予約の画面へ、見えているかを知らせる
  useEffect(() => {
    frameShownRef.current = view === 'slots'
    postFrameVisible()
  }, [view, postFrameVisible])

  // もらったURLで予約の画面を開く（行き先が変わると iframe を作り直す＝新しい管理チケットで読み直される）。
  // 取れなかったとき：まだ何も開いていなければ「開けませんでした」を出す。開いていれば、今の画面をそのままにする。
  // force … 「読み直す」を押したとき（行き先が同じでも作り直す）
  const applyAdminUrl = useCallback((d: { url: string; signed: boolean } | null, force = false) => {
    if (!d) {
      if (!adminUrlRef.current) setFailed(true)
      else if (force) setToast('読み直せませんでした。通信の状態を確かめて、もう一度押してください。')
      return
    }
    setFailed(false)
    loadedAtRef.current = d.signed ? Date.now() : 0
    if (force || adminUrlRef.current !== d.url) {
      adminUrlRef.current = d.url
      setReady(false)
      setElapsed(0)
      setAdminUrl(d.url)
      if (force) setReloads((n) => n + 1)
    }
    setAge('fresh')
  }, [])

  // 最初の読みこみ
  useEffect(() => {
    let alive = true
    void fetchAdminUrl().then((d) => {
      if (!alive) return
      setTypical(typicalLoadSeconds(readLoadHistory()))
      applyAdminUrl(d)
    })
    fetch('/api/reception/whoami', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : null))
      .then((d: { ok?: boolean; role?: string; ip?: string; ipLimited?: boolean } | null) => {
        if (alive && d?.ok && d.role) setWho({ role: d.role, ip: d.ip, ipLimited: d.ipLimited })
      })
      .catch(() => {
        // 出せなくても、画面は使える
      })
    return () => {
      alive = false
    }
  }, [applyAdminUrl])

  // 「読み直す」ボタン
  const refreshFrame = useCallback(() => {
    setRefreshing(true)
    void fetchAdminUrl().then((d) => {
      applyAdminUrl(d, true)
      setRefreshing(false)
    })
  }, [applyAdminUrl])

  // 管理チケットの期限の見はり（院内アプリの「予約」と同じ決まり）：
  // - 予約表を見ていないとき（来院予定を見ている・画面が隠れている）・5分以上離れて戻ってきたときは、だまって読み直す
  // - 見ている最中は読み直さず、案内と「読み直す」ボタンを出す（入力の途中で画面が消えないように）
  // - 端末が眠っていた（夜のあいだ など）ときは、目を覚ましたら離れていたのと同じに読み直す（sleptMs）
  useEffect(() => {
    let hiddenAt = document.hidden ? Date.now() : 0
    let lastCheckAt = Date.now()
    // 読み直すことにしたら true（切れたチケットの画面には「見えています」を送らない＝古い画面に読みこみを始めさせない）
    const check = (awayMs: number): boolean => {
      const now = Date.now()
      const away = Math.max(awayMs, sleptMs(lastCheckAt, now))
      lastCheckAt = now
      const next = adminFrameAge(loadedAtRef.current, now)
      if (shouldAutoRefresh({ age: next, frameVisible: frameShownRef.current && !document.hidden, awayMs: away })) {
        void fetchAdminUrl().then((d) => applyAdminUrl(d))
        return true
      }
      setAge(next)
      return false
    }
    const onVisibility = () => {
      if (document.hidden) {
        postFrameVisible()
        hiddenAt = Date.now()
        return
      }
      const away = hiddenAt ? Date.now() - hiddenAt : 0
      hiddenAt = 0
      if (!check(away)) postFrameVisible()
    }
    const onWake = () => {
      check(0)
    }
    const timer = window.setInterval(onWake, ADMIN_CHECK_INTERVAL_MS)
    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('focus', onWake)
    window.addEventListener('pageshow', onWake)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('focus', onWake)
      window.removeEventListener('pageshow', onWake)
    }
  }, [applyAdminUrl, postFrameVisible])

  // iframe ができた（＝予約システムを開きはじめた）時刻を残す。行き先が変わると iframe を作り直すので、そのたびに数えなおす
  const startTimer = useCallback((el: HTMLIFrameElement | null) => {
    if (el) startedAtRef.current = Date.now()
  }, [])

  // 開き終わったら、かかった時間を残す（次に待つときの目安）
  const markReady = useCallback(() => {
    const started = startedAtRef.current
    startedAtRef.current = 0
    setElapsed(0)
    setReady(true)
    if (!started) return
    try {
      const next = rememberLoadMs(readLoadHistory(), Date.now() - started)
      localStorage.setItem(LOAD_HISTORY_KEY, JSON.stringify(next))
      setTypical(typicalLoadSeconds(next))
    } catch {
      // 残せなくても表示には関係ない
    }
  }, [])

  // 予約表を見ていて、まだ開いている途中のときだけ、1秒ごとに待ち時間の表示を動かす
  const waiting = view === 'slots' && Boolean(adminUrl) && !ready
  useEffect(() => {
    if (!waiting) return
    const id = window.setInterval(() => {
      if (startedAtRef.current) setElapsed(Date.now() - startedAtRef.current)
    }, 1000)
    return () => window.clearInterval(id)
  }, [waiting])

  // 予約の画面からの合図（受け取るのは予約システムのページからだけ）
  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (!isReservationOrigin(event.origin)) return
      const data = event.data as { type?: unknown } | null
      if (!data || typeof data.type !== 'string') return
      if (data.type === 'yuuki:karte-hello') {
        // 「院内アプリの中にいます」と返す。visitPlans … 「時間未定」の欄を出せる
        const source = event.source as Window | null
        source?.postMessage(KARTE_HELLO_ACK, { targetOrigin: event.origin })
        // 読み直した予約の画面は、見ている日をあらためて知らせてくる
        laneDateRef.current = ''
        // 予約画面の中身が動きはじめた合図でもある
        markReady()
        if (source) {
          frameWindowRef.current = { win: source, origin: event.origin }
          postFrameVisible()
        }
        return
      }
      // 予約表の「時間未定」の欄から（見ている日・「＋ 入れる」・来院予定を押した）
      const lane = parseLaneRequest(data)
      if (lane) {
        if (lane.kind === 'watch') {
          laneDateRef.current = lane.date
          postLanePlans()
        } else if (lane.kind === 'add') {
          setPlanDialog({ mode: 'add', date: lane.date })
        } else {
          setPlanDialog({ mode: 'plan', id: lane.id })
        }
        return
      }
      // お名前を押してカルテを開く合図：受付ではカルテを開かない（届いたお名前・電話は使わない）
      if (data.type === 'yuuki:open-karte') setToast('受付の画面では、カルテは開けません。')
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [markReady, postFrameVisible, postLanePlans])

  // お知らせは数秒で消す
  useEffect(() => {
    if (!toast) return
    const id = window.setTimeout(() => setToast(''), 4000)
    return () => window.clearTimeout(id)
  }, [toast])

  const closePlanDialog = useCallback(() => setPlanDialog(null), [])

  const notice = adminFrameNotice(age)
  const wait = loadingText(elapsed, typical)
  const today = jstToday()
  const todayPlans = store.plans.filter((p) => p.date === today && p.status === 'planned').length
  // 受付ではない役割（院長・スタッフ）のパスワードで開いている
  const notReception = who && (who.role === 'admin' || who.role === 'staff')

  return (
    <div className="flex h-dvh min-h-[480px] flex-col bg-slate-50 text-slate-900">
      {/* 端末の確認（2段階認証）が切れたら、確かめる画面へ送る（画面には何も出さない。読むのは「確かめ済みか」だけ） */}
      <DeviceGate />
      <header className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b border-slate-200 bg-white px-4 py-2.5 sm:px-6">
        <div className="min-w-0">
          <p className="text-xs font-bold tracking-wide text-teal-700">ゆうき整骨院 受付</p>
          <h1 className="text-lg font-black leading-tight text-slate-900">予約管理</h1>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <a
            href={RESERVE_URL}
            target="_blank"
            rel="noopener noreferrer"
            className={cn(buttonVariants({ variant: 'outline', size: 'sm' }), 'font-bold')}
          >
            <ExternalLink size={13} aria-hidden />
            患者用予約ページ
          </a>
          {view === 'slots' && (
            <button
              type="button"
              onClick={refreshFrame}
              disabled={refreshing}
              className={cn(buttonVariants({ variant: 'outline', size: 'sm' }), 'font-bold')}
            >
              <RefreshCw size={13} aria-hidden />
              {refreshing ? '読み直しています…' : '読み直す'}
            </button>
          )}
          {view === 'slots' && adminUrl && (
            <a
              href={adminUrl}
              target="_blank"
              rel="noopener noreferrer"
              className={cn(buttonVariants({ size: 'sm' }), 'font-bold')}
            >
              <ExternalLink size={13} aria-hidden />
              新しいタブで開く
            </a>
          )}
        </div>
      </header>

      <main className="flex min-h-0 flex-1 flex-col gap-2 p-3 sm:p-4">
        {/* 院長・スタッフのパスワードで開いているとき（受付の端末に、院長・スタッフのログインが残っていないかに気づけるように） */}
        {notReception && (
          <div className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900" role="status">
            <p className="font-bold">この端末は、いま「{ROLE_LABEL[who.role]}」のパスワードで開いています。</p>
            <p>
              受付の方が使う端末でこの知らせが出ているときは、カルテなども開けてしまいます。受付用のブラウザ（プロフィール）に分けて、受付のパスワードで入り直してください。
            </p>
          </div>
        )}

        {/* 予約表（時間の予約）と、来院予定（日にちだけ）の切りかえ */}
        <div role="tablist" aria-label="予約の見方" className="flex w-full gap-1 rounded-xl bg-slate-100 p-1 sm:w-fit">
          {([
            { key: 'slots', label: '予約表', sub: '（時間）', icon: CalendarClock },
            { key: 'plans', label: '来院予定', sub: '（日にち）', icon: CalendarCheck },
          ] as const).map(t => (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={view === t.key}
              onClick={() => setView(t.key)}
              className={`flex min-h-10 flex-1 items-center justify-center gap-1.5 rounded-lg px-3 text-sm font-bold transition-colors sm:flex-none ${
                view === t.key ? 'bg-white text-teal-800 shadow-sm ring-1 ring-slate-200' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <t.icon size={15} aria-hidden />
              <span className="whitespace-nowrap">
                {t.label}
                {/* スマホでは幅が足りないので（時間）（日にち）を省く */}
                <span className="hidden sm:inline">{t.sub}</span>
              </span>
              {t.key === 'plans' && todayPlans > 0 && (
                <span className="whitespace-nowrap rounded-full bg-teal-700 px-1.5 py-0.5 text-xs leading-none text-white" aria-label={`今日 ${todayPlans}人`}>
                  今日{todayPlans}
                </span>
              )}
            </button>
          ))}
        </div>

        {view === 'plans' && (
          <div className="min-h-0 flex-1 overflow-y-auto pb-2" role="tabpanel" aria-label="来院予定（日にち）">
            <ReceptionVisitPlans store={store} />
          </div>
        )}

        {/* ログイン（管理チケット）の期限が近い・切れたときの案内（見ている最中は勝手に読み直さない） */}
        {view === 'slots' && notice && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2" role="status">
            <p className="text-sm font-bold text-amber-900">{notice}</p>
            <button
              type="button"
              onClick={refreshFrame}
              disabled={refreshing}
              className={cn(buttonVariants({ size: 'sm' }), 'font-bold')}
            >
              <RefreshCw size={14} aria-hidden />
              {refreshing ? '読み直しています…' : '読み直す'}
            </button>
          </div>
        )}

        {/* 予約管理画面（予約システム）を埋め込み（来院予定を見ているあいだも捨てず、隠すだけ） */}
        <div className={view === 'slots' ? 'relative min-h-0 flex-1 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm' : 'hidden'}>
          {adminUrl && (
            <iframe
              key={`${reloads}:${adminUrl}`}
              ref={startTimer}
              src={adminUrl}
              title="予約管理（予約システム）"
              onLoad={markReady}
              className="h-full w-full border-0"
            />
          )}
          {failed ? (
            <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-white px-6 text-center" role="alert">
              <p className="text-base font-bold text-slate-900">予約システムを開けませんでした</p>
              <p className="max-w-md text-sm text-slate-700">
                通信の状態を確かめて、「読み直す」を押してください。何度か試しても開かないときは、院長にお知らせください。
              </p>
              <button type="button" onClick={refreshFrame} disabled={refreshing} className={cn(buttonVariants(), 'font-bold')}>
                <RefreshCw size={15} aria-hidden />
                {refreshing ? '読み直しています…' : '読み直す'}
              </button>
            </div>
          ) : (
            (!adminUrl || !ready) && (
              <div className="absolute inset-0 flex flex-col items-center justify-center gap-2 bg-white/95 px-6 text-center" role="status" aria-live="polite">
                <Loader2 className="h-7 w-7 animate-spin text-teal-700" aria-hidden />
                <p className="text-base font-bold text-slate-900">{wait.title}</p>
                <p className="max-w-md text-sm text-slate-700">{wait.detail}</p>
              </div>
            )
          )}
        </div>

        <p className="text-xs text-slate-500">
          {view === 'slots'
            ? '受付用の画面です（予約表・空きの確認・予約の登録・キャンセル）。画面が出ない・動かないときは「読み直す」か「新しいタブで開く」を押してください。'
            : '受付用の画面です。来院予定は、院内アプリの「来院予定（日にち）」・予約表の「時間未定」の欄と同じ記録です。'}
          {who && <span className="ml-2 whitespace-nowrap">ログイン中：{ROLE_LABEL[who.role] ?? who.role}</span>}
          {who?.ip && (
            <span className="ml-2">
              この端末の IP アドレス：{who.ip}
              {who.ipLimited ? '（受付のパスワードは、決めた IP アドレスからだけ使えます）' : ''}
            </span>
          )}
        </p>
      </main>

      {/* 予約表の「時間未定」の欄から開く小さな画面（入れる／来院した・来なかった・日にちを変える・取り消す） */}
      {planDialog && (
        <ReceptionPlanDialog
          key={planDialog.mode === 'add' ? `add-${planDialog.date}` : planDialog.id}
          state={planDialog}
          store={store}
          onClose={closePlanDialog}
        />
      )}

      {/* 短いお知らせ（数秒で消える） */}
      {toast && (
        <div
          role="status"
          className="fixed inset-x-0 bottom-6 z-50 mx-auto w-fit max-w-[calc(100%-32px)] rounded-full bg-slate-900/90 px-4 py-2 text-center text-sm font-bold text-white shadow-lg"
        >
          {toast}
        </div>
      )}
    </div>
  )
}
