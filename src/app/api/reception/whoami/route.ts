/**
 * 受付の画面のための「いまのログイン」（どの役割のパスワードで入っているか）
 *
 * 受付の画面（/uketsuke）のいちばん下に「ログイン中：受付」を出すために使う。ブラウザは入れたパスワードを覚えるので、
 * 院長・スタッフのパスワードを入れたことがあるブラウザでは、受付の画面も院長・スタッフとして開いている。
 * それに気づけるように、受付ではないときは画面に知らせを出す。
 * - GET : { ok, role, ip?, ipLimited }
 *   role      … 'admin' | 'staff' | 'reception'（パスワードを使っていない手元の開発では 'local'）
 *   ip        … この端末の IP アドレス（院長のときだけ返す。受付のパスワードを院のネットワークだけにするときに、
 *               Vercel の MARKETING_RECEPTION_ALLOWED_IPS に入れる値）
 *   ipLimited … 受付のパスワードを、決めた IP アドレスからだけにしているか
 * パスワード・カルテの中身は返さない
 */
import { NextResponse, type NextRequest } from 'next/server'
import { authEnabled, clientIp, receptionIpRules, ROLE_HEADER } from '@/lib/marketing/auth'

export const dynamic = 'force-dynamic'

const ROLES = new Set(['admin', 'staff', 'reception'])

export async function GET(request: NextRequest) {
  const headers = { 'Cache-Control': 'no-store' }
  const given = request.headers.get(ROLE_HEADER) ?? ''
  const role = !authEnabled() ? 'local' : ROLES.has(given) ? given : ''
  if (!role) return NextResponse.json({ ok: false, error: 'ログインが必要です' }, { status: 401, headers })
  const showIp = role === 'admin' || role === 'local'
  return NextResponse.json(
    { ok: true, role, ...(showIp ? { ip: clientIp(request.headers) } : {}), ipLimited: receptionIpRules().length > 0 },
    { headers },
  )
}
