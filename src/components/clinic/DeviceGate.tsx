'use client'

/**
 * 端末の確認（2段階認証）の見はり
 *
 * 画面を開いたまま、端末の確認が必須になった・30日の期限が切れたとき、通信（API）だけが断られて
 * 「読みこめません」が続くことになる。そうなる前に気づいて、端末を確かめる画面（/verify）へ送る。
 * - 見るのは、開いたとき・画面に戻ってきたとき・10分ごと（1分より細かくは見ない）
 * - 必須でないあいだ（ためしの期間）と、確かめ済みの端末では、何もしない
 * - 読むのは「この端末が確かめ済みか」だけ（カルテなどの中身は読まない。受付の画面にも置ける）
 */
import { useEffect } from 'react'

const API = '/api/auth/device'
const VERIFY_PAGE = '/verify'

export default function DeviceGate() {
  useEffect(() => {
    let stopped = false
    let last = 0
    const check = async () => {
      if (stopped || Date.now() - last < 60_000) return
      last = Date.now()
      try {
        const res = await fetch(API, { cache: 'no-store' })
        if (!res.ok) return
        const data = (await res.json()) as { enforced?: boolean; verified?: boolean }
        if (!stopped && data.enforced === true && data.verified === false) window.location.replace(VERIFY_PAGE)
      } catch {
        // つながらないときは何もしない（電波が無いだけのときに、画面を動かさない）
      }
    }
    const onVisible = () => {
      if (document.visibilityState === 'visible') void check()
    }
    void check()
    document.addEventListener('visibilitychange', onVisible)
    const timer = window.setInterval(() => void check(), 10 * 60_000)
    return () => {
      stopped = true
      document.removeEventListener('visibilitychange', onVisible)
      window.clearInterval(timer)
    }
  }, [])
  return null
}
