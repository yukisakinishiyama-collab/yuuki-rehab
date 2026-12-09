'use client'

/**
 * 端末の確認（2段階認証）の画面の中身
 *
 * - まだ確かめていない端末：「確認コードを送る」→ 院長の LINE に6けたのコード → 入れて「確認する」→ 30日使える
 * - 確かめ済みの端末：いつまで使えるかを出す。院長には、確かめた端末の控え（この30日）も出す
 * - コードは、頼んだこのブラウザでしか使えない・10分・まちがいは5回まで（サーバーが確かめる。device-verify-server.ts）
 * - この画面は、カルテ・売上などの中身を読まない（受付のパスワードでも開く）
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import { ShieldCheck } from 'lucide-react'

const API = '/api/auth/device'

interface Device {
  id: string
  level: 'admin' | 'staff' | 'reception'
  at: string
  device: string
  ip: string
}
interface Status {
  ok: boolean
  enabled: boolean
  enforced: boolean
  role?: 'admin' | 'staff' | 'reception'
  verified: boolean
  level?: 'admin' | 'staff' | 'reception' | null
  expiresAt?: string | null
  pending?: boolean
  days?: number
  home?: string
  devices?: Device[]
}

const ROLE_NAME = { admin: '院長', staff: 'スタッフ', reception: '受付' } as const

const dayLabel = (iso: string) => new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric' }).format(new Date(iso))
const timeLabel = (iso: string) =>
  new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(new Date(iso))

/** まちがい・期限切れなどの知らせ（サーバーの返事の error から） */
function problemText(error: string | undefined, left: number | null | undefined): string {
  if (error === 'wrong') return `コードがちがいます。${typeof left === 'number' ? `あと${left}回まで試せます。` : ''}`
  if (error === 'format') return 'コードは、6けたの数字です。'
  if (error === 'expired') return 'コードの期限（10分）が切れました。「確認コードを送る」から、やり直してください。'
  if (error === 'locked') return 'まちがいが続いたため、このコードは使えなくなりました。「確認コードを送る」から、やり直してください。'
  if (error === 'paused') return 'コードのまちがいが続いているため、いまは確かめられません。1時間ほど待ってから、もう一度お試しください。'
  if (error === 'role') return 'コードを頼んだときと、ちがうパスワードでログインしています。「確認コードを送る」から、やり直してください。'
  return '確かめられませんでした。少し待ってから、もう一度お試しください。'
}

export default function DeviceVerify() {
  const [status, setStatus] = useState<Status | null>(null)
  const [loadError, setLoadError] = useState(false)
  /** コードを送ったあと（入れる欄を出す） */
  const [sent, setSent] = useState<{ pushed: boolean } | null>(null)
  const [code, setCode] = useState('')
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState('')
  const inputRef = useRef<HTMLInputElement>(null)

  const load = useCallback(async () => {
    try {
      // ?devices=1 … 院長として確かめ済みの端末には、確かめた端末の控えも返る
      const res = await fetch(`${API}?devices=1`, { cache: 'no-store' })
      if (!res.ok) throw new Error(String(res.status))
      const data = (await res.json()) as Status
      setStatus(data)
      setLoadError(false)
      // 前にコードを頼んだまま（画面を開き直した）なら、入れる欄を出す
      if (!data.verified && data.pending) setSent((prev) => prev ?? { pushed: true })
    } catch {
      setLoadError(true)
    }
  }, [])

  useEffect(() => {
    let alive = true
    Promise.resolve().then(() => {
      if (alive) void load()
    })
    return () => {
      alive = false
    }
  }, [load])

  async function requestCode() {
    setBusy(true)
    setProblem('')
    try {
      const res = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'request' }) })
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; pushed?: boolean; message?: string }
      if (!res.ok || !data.ok) {
        setProblem(data.message ?? 'コードを用意できませんでした。少し待ってから、もう一度お試しください。')
        return
      }
      setSent({ pushed: Boolean(data.pushed) })
      setCode('')
      setTimeout(() => inputRef.current?.focus(), 50)
    } catch {
      setProblem('通信できませんでした。電波のよい所で、もう一度お試しください。')
    } finally {
      setBusy(false)
    }
  }

  async function confirm() {
    setBusy(true)
    setProblem('')
    try {
      const res = await fetch(API, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'confirm', code }) })
      const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; left?: number | null }
      if (res.ok && data.ok) {
        setSent(null)
        setCode('')
        await load()
        return
      }
      setProblem(problemText(data.error, data.left))
      if (data.error === 'expired' || data.error === 'locked' || data.error === 'role') setSent(null)
      setCode('')
    } catch {
      setProblem('通信できませんでした。電波のよい所で、もう一度お試しください。')
    } finally {
      setBusy(false)
    }
  }

  const home = status?.home ?? '/dashboard'
  const days = status?.days ?? 30

  return (
    <main className="min-h-dvh bg-slate-50 px-4 py-8">
      <div className="mx-auto max-w-md space-y-4">
        <header className="flex items-center gap-2">
          <ShieldCheck className="h-6 w-6 text-teal-700" aria-hidden />
          <div>
            <p className="text-xs font-bold text-teal-700">ゆうき整骨院 院内アプリ</p>
            <h1 className="text-xl font-bold text-slate-900">端末の確認</h1>
          </div>
        </header>

        {!status && !loadError && <p className="text-sm text-slate-600">読みこんでいます…</p>}
        {loadError && (
          <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900">
            <p>状態を読みこめませんでした。</p>
            <button type="button" onClick={() => void load()} className="mt-3 min-h-11 rounded-lg bg-teal-700 px-4 py-2 text-sm font-bold text-white">
              もう一度読みこむ
            </button>
          </div>
        )}

        {status && !status.enabled && (
          <p className="rounded-xl border border-slate-200 bg-white p-4 text-sm text-slate-700">この環境では、端末の確認は使いません。</p>
        )}

        {status?.enabled && status.verified && (
          <section className="rounded-xl border border-emerald-300 bg-emerald-50 p-4">
            <p className="text-base font-bold text-emerald-900">この端末は、確認済みです</p>
            <p className="mt-1 text-sm text-emerald-900">
              {status.expiresAt ? `${dayLabel(status.expiresAt)} まで、このまま使えます。` : 'このまま使えます。'}
              そのあとは、もう一度コードで確かめます。
            </p>
            <a href={home} className="mt-4 flex min-h-11 items-center justify-center rounded-lg bg-teal-700 px-4 py-2 text-sm font-bold text-white">
              院内アプリを開く
            </a>
          </section>
        )}

        {status?.enabled && !status.verified && (
          <section className="space-y-3 rounded-xl border border-slate-200 bg-white p-4">
            <p className="text-sm leading-relaxed text-slate-700">
              この端末は、まだ確かめていません。院長の LINE に届く<strong>6けたの確認コード</strong>を入れると、この端末で院内アプリを使えるようになります（{days}日間）。
            </p>
            {status.level && (
              <p className="rounded-lg bg-slate-100 p-3 text-sm text-slate-700">
                この端末は「{ROLE_NAME[status.level]}」として確かめてあります。いまのパスワード（{status.role ? ROLE_NAME[status.role] : ''}）で使うには、もう一度コードが要ります。
              </p>
            )}
            {!status.enforced && (
              <p className="rounded-lg bg-amber-50 p-3 text-sm text-amber-900">
                いまは、ためしの期間です。確かめなくても、院内アプリは今までどおり使えます。
              </p>
            )}

            {!sent ? (
              <button type="button" onClick={() => void requestCode()} disabled={busy} className="min-h-11 w-full rounded-lg bg-teal-700 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">
                {busy ? '送っています…' : '確認コードを送る'}
              </button>
            ) : (
              <div className="space-y-3">
                <p className={`rounded-lg p-3 text-sm ${sent.pushed ? 'bg-teal-50 text-teal-900' : 'bg-amber-50 text-amber-900'}`}>
                  {sent.pushed
                    ? '院長の LINE に、確認コードを送りました。院長からコードを聞いて、下に入れてください（10分以内）。'
                    : 'LINE でのお知らせを送れませんでした。院長が、公式LINE のトークに「端末確認」と送ると、コードが返ってきます。そのコードを下に入れてください。'}
                </p>
                <label className="block text-sm font-bold text-slate-800" htmlFor="device-code">
                  確認コード（6けたの数字）
                </label>
                <input
                  id="device-code"
                  ref={inputRef}
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/[^0-9０-９]/g, '').slice(0, 6))}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && code.length === 6 && !busy) void confirm()
                  }}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  placeholder="000000"
                  className="w-full rounded-lg border border-slate-300 px-3 py-3 text-center text-2xl font-bold tracking-[0.4em] text-slate-900"
                />
                <button type="button" onClick={() => void confirm()} disabled={busy || code.length !== 6} className="min-h-11 w-full rounded-lg bg-teal-700 px-4 py-2 text-sm font-bold text-white disabled:opacity-50">
                  {busy ? '確かめています…' : '確認する'}
                </button>
                <button type="button" onClick={() => void requestCode()} disabled={busy} className="min-h-11 w-full rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-700 disabled:opacity-50">
                  コードを送り直す
                </button>
                <p className="text-xs leading-relaxed text-slate-600">
                  届かないときは、院長が公式LINE のトークに「端末確認」と送ると、新しいコードが返ってきます（前のコードは使えなくなります）。
                </p>
              </div>
            )}

            {problem && <p className="rounded-lg bg-red-50 p-3 text-sm font-bold text-red-700">{problem}</p>}

            {!status.enforced && (
              <a href={home} className="flex min-h-11 items-center justify-center rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-bold text-slate-700">
                確かめずに院内アプリを開く
              </a>
            )}
          </section>
        )}

        {status?.enabled && status.role && <p className="text-xs text-slate-600">ログイン中：{ROLE_NAME[status.role]}</p>}

        {status?.devices && status.devices.length > 0 && (
          <section className="rounded-xl border border-slate-200 bg-white p-4">
            <h2 className="text-sm font-bold text-slate-900">確かめた端末（この30日・院長だけに見えます）</h2>
            <ul className="mt-2 divide-y divide-slate-100">
              {status.devices.map((d) => (
                <li key={`${d.id}-${d.at}`} className="py-2 text-sm text-slate-700">
                  <span className="font-bold text-slate-900">{ROLE_NAME[d.level]}</span>・{d.device}
                  <span className="block text-xs text-slate-600">
                    {timeLabel(d.at)}・IPアドレス {d.ip}
                  </span>
                </li>
              ))}
            </ul>
            <p className="mt-2 text-xs leading-relaxed text-slate-600">
              心当たりの無い端末があるときは、院内アプリのパスワードを変えてください。院長のパスワードを変えると、全部の端末の確認がやり直しになります。
            </p>
          </section>
        )}
      </div>
    </main>
  )
}
