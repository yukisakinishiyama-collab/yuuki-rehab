/**
 * 公式LINE の「チャット」一覧を開く（院長のみ）
 *
 * 2026-11-30 院長「この仕組みを無料の通数を使わずにチャットで使えるようにできますか？」。DECISIONS.md。
 * チャットから人が送るメッセージは月の通数に数えない。
 *
 * 2026-12-01：チャット画面の ID は Messaging API の ID と別物で、その方のトークを直接開くリンクは作れない。
 * そこで、この入口はそのアカウントの**チャット一覧**へ転送する。画面側で「LINE の表示名」をコピーしてあるので、
 * 一覧の検索欄に貼れば、その方のトークが開く。
 *
 * GET /api/marketing/line/followup/chat → チャット一覧へ転送
 */
import { NextRequest, NextResponse } from 'next/server'
import { requireAdmin } from '@/lib/marketing/auth'
import { followupChatUrl } from '@/lib/marketing/followup-line-server'

export const dynamic = 'force-dynamic'

const page = (message: string, status: number) =>
  new NextResponse(
    `<!doctype html><html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>チャットを開けませんでした</title></head>` +
      `<body style="font-family:system-ui,sans-serif;padding:24px;color:#0f172a"><h1 style="font-size:18px">チャットを開けませんでした</h1>` +
      `<p style="font-size:14px">${message}</p>` +
      `<p style="font-size:13px;color:#475569">このタブは閉じて、院内アプリの画面に戻ってください。</p></body></html>`,
    { status, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } },
  )

export async function GET(request: NextRequest) {
  const denied = requireAdmin(request)
  if (denied) return denied
  const r = await followupChatUrl()
  if ('error' in r) return page(r.error, 400)
  return NextResponse.redirect(r.url, { status: 302, headers: { 'Cache-Control': 'no-store' } })
}
