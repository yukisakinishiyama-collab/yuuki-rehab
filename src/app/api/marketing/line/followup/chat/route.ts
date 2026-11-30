/**
 * 公式LINE の「チャット」画面を、その方のトークで開く（院長のみ）
 *
 * 2026-11-30 院長「この仕組みを無料の通数を使わずにチャットで使えるようにできますか？」。DECISIONS.md。
 * チャットから人が送るメッセージは月の通数に数えないので、画面の「チャットを開く」はここへ来て、
 * サーバーがその方の LINE を探して転送する。LINE の宛先（ID）は画面に返さない（URL にも出さない）。
 *
 * GET /api/marketing/line/followup/chat?patient=<カルテのID>
 *  → 送ってよい方なら、チャット画面へ転送。送れない方・探せない方は、その理由を短い画面で出す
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
  const patientId = (request.nextUrl.searchParams.get('patient') ?? '').slice(0, 80)
  if (!patientId) return page('どの方かが分かりませんでした。', 400)
  const r = await followupChatUrl(patientId)
  if ('error' in r) return page(r.error, 400)
  return NextResponse.redirect(r.url, { status: 302, headers: { 'Cache-Control': 'no-store' } })
}
