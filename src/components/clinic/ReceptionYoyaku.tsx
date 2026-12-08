'use client'
// ──────────────────────────────────────────────
// 受付の画面（/uketsuke）：予約システムの予約管理画面だけを出す
// （2026-12-08 院長「受付を新たに雇用するので、予約管理画面のみでカルテや他のサイトにはアクセスできないように」）
//
// 受付のパスワード（MARKETING_RECEPTION_PASSWORD）で開けるのは、この画面だけ（src/proxy.ts）。
// 院内アプリの枠（メニュー・カルテの同期・録音・来院予定）は使わない。カルテの記録（端末の pt_*・/api/sync）を
// 読む部品をここに入れないこと：受付に通している API は /api/yoyaku/admin-url だけなので、入れても動かない。
// そのため、院内アプリの「予約」にある次のものは、この画面には無い：
//   来院予定（日にち）・予約表の「時間未定」の欄・日報・お名前を押してカルテを開く
// 予約管理画面のログイン（管理チケット。12時間）の読み直しは、院内アプリの「予約」と同じ決まり（lib/yoyaku-ticket.ts）。
// ──────────────────────────────────────────────
import { useCallback, useEffect, useRef, useState } from 'react'
import { preconnect } from 'react-dom'
import { ExternalLink, Loader2, RefreshCw } from 'lucide-react'
import { buttonVariants } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { RESERVE_URL } from '@/lib/marketing/clinic'
import { adminFrameAge, adminFrameNotice, shouldAutoRefresh, type AdminFrameAge } from '@/lib/yoyaku-ticket'
import {
  frameVisibleMessage, isReservationOrigin,
  LOAD_HISTORY_KEY, loadingText, parseLoadHistory, rememberLoadMs, typicalLoadSeconds,
} from '@/lib/yoyaku-preload'

/**
 * 予約の画面の「院内アプリの中にいますか」への返事。
 * visitPlans は付けない＝予約システムは「時間未定」の欄を出さない（来院予定はカルテと同じ入れ物にあり、受付には渡さない）
 */
const RECEPTION_HELLO_ACK = { type: 'yuuki:karte-hello-ack' } as const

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

  // 予約の画面へ「いま見えているか」を知らせる（見えていないあいだは、予約システムが20秒ごとの読み直しを止める）
  const postFrameVisible = useCallback(() => {
    const target = frameWindowRef.current
    if (!target) return
    try {
      target.win.postMessage(frameVisibleMessage(!document.hidden), { targetOrigin: target.origin })
    } catch {
      // 送れなくても、予約の画面は今までどおり動く
    }
  }, [])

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
  // - 画面が隠れているとき・5分以上離れて戻ってきたときは、だまって読み直す
  // - 見ている最中は読み直さず、案内と「読み直す」ボタンを出す（入力の途中で画面が消えないように）
  useEffect(() => {
    let hiddenAt = document.hidden ? Date.now() : 0
    const check = (awayMs: number) => {
      const next = adminFrameAge(loadedAtRef.current, Date.now())
      if (shouldAutoRefresh({ age: next, frameVisible: !document.hidden, awayMs })) void fetchAdminUrl().then((d) => applyAdminUrl(d))
      else setAge(next)
    }
    const onVisibility = () => {
      postFrameVisible()
      if (document.hidden) {
        hiddenAt = Date.now()
        return
      }
      const away = hiddenAt ? Date.now() - hiddenAt : 0
      hiddenAt = 0
      check(away)
    }
    const timer = window.setInterval(() => check(0), 5 * 60 * 1000)
    document.addEventListener('visibilitychange', onVisibility)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', onVisibility)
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

  // まだ開いている途中のときだけ、1秒ごとに待ち時間の表示を動かす
  const waiting = Boolean(adminUrl) && !ready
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
        const source = event.source as Window | null
        source?.postMessage(RECEPTION_HELLO_ACK, { targetOrigin: event.origin })
        // 予約画面の中身が動きはじめた合図でもある
        markReady()
        if (source) {
          frameWindowRef.current = { win: source, origin: event.origin }
          postFrameVisible()
        }
        return
      }
      // お名前を押してカルテを開く合図：受付ではカルテを開かない（届いたお名前・電話は使わない）
      if (data.type === 'yuuki:open-karte') setToast('受付の画面では、カルテは開けません。')
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [markReady, postFrameVisible])

  // お知らせは数秒で消す
  useEffect(() => {
    if (!toast) return
    const id = window.setTimeout(() => setToast(''), 4000)
    return () => window.clearTimeout(id)
  }, [toast])

  const notice = adminFrameNotice(age)
  const wait = loadingText(elapsed, typical)

  return (
    <div className="flex h-dvh min-h-[480px] flex-col bg-slate-50 text-slate-900">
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
          <button
            type="button"
            onClick={refreshFrame}
            disabled={refreshing}
            className={cn(buttonVariants({ variant: 'outline', size: 'sm' }), 'font-bold')}
          >
            <RefreshCw size={13} aria-hidden />
            {refreshing ? '読み直しています…' : '読み直す'}
          </button>
          {adminUrl && (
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
        {/* ログイン（管理チケット）の期限が近い・切れたときの案内（見ている最中は勝手に読み直さない） */}
        {notice && (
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

        {/* 予約管理画面（予約システム）を埋め込み */}
        <div className="relative min-h-0 flex-1 overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm">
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
          受付用の画面です（予約表・空きの確認・予約の登録・キャンセル）。画面が出ない・動かないときは「読み直す」か「新しいタブで開く」を押してください。
        </p>
      </main>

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
