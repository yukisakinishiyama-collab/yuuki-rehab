/**
 * 端末の確認（2段階認証）の API
 *
 * - GET  … この端末が確かめ済みか（確かめる画面と、院内アプリの見はり DeviceGate が読む。?devices=1 で、院長には確かめた端末の控えも）
 * - POST { action: 'request' } … 確認コードを頼む（院長の LINE へ届く）
 * - POST { action: 'confirm', code } … コードを確かめる。合えば、確かめた端末の印（Cookie）を付ける
 *
 * ここは、パスワード（proxy.ts の Basic 認証）は要るが、端末の印は要らない通り道（device-verify.ts の DEVICE_GATE_PATHS）。
 * 役割は proxy が付けたヘッダーで見る（matcher に /api/auth を入れてある。相手が付けてきた値は proxy が捨てる）。
 * カルテ・売上・LINE の中身は返さない（受付のパスワードでも使う）。
 */
import { NextRequest, NextResponse } from 'next/server'
import { ROLE_HEADER, authEnabled, clientIp, type MarketingRole } from '@/lib/marketing/auth'
import {
  DEVICE_COOKIE,
  DEVICE_REQUEST_COOKIE,
  DEVICE_TTL_DAYS,
  DEVICE_TTL_SECONDS,
  deviceCovers,
  deviceExpiresAt,
  deviceVerifyOn,
  homeOf,
  isRequestId,
  readDeviceToken,
} from '@/lib/marketing/device-verify'
import { confirmDeviceCode, listVerifiedDevices, requestDeviceCode } from '@/lib/marketing/device-verify-server'

const NO_STORE = { 'Cache-Control': 'no-store' }

function roleOf(request: NextRequest): MarketingRole | null {
  if (!authEnabled()) return null
  const role = request.headers.get(ROLE_HEADER)
  return role === 'admin' || role === 'staff' || role === 'reception' ? role : null
}

const cookieBase = (request: NextRequest) => ({ path: '/', httpOnly: true, sameSite: 'lax' as const, secure: request.nextUrl.protocol === 'https:' })

export async function GET(request: NextRequest) {
  const role = roleOf(request)
  if (!role) return NextResponse.json({ ok: true, enabled: false, enforced: false, verified: true }, { headers: NO_STORE })
  const token = readDeviceToken(request.cookies.get(DEVICE_COOKIE)?.value)
  const verified = deviceCovers(token, role)
  // 確かめた端末の控えは、院長として確かめ済みの端末にだけ見せる。読むのは、確かめる画面が頼んだとき（?devices=1）だけ
  // （院内アプリの見はり DeviceGate は「確かめ済みか」だけを読む。そのたびに保存先を読まない）
  const wantsDevices = request.nextUrl.searchParams.get('devices') === '1'
  const devices = wantsDevices && role === 'admin' && deviceCovers(token, 'admin') ? await listVerifiedDevices().catch(() => []) : undefined
  return NextResponse.json(
    {
      ok: true,
      enabled: true,
      enforced: deviceVerifyOn(),
      role,
      verified,
      level: token?.level ?? null,
      expiresAt: token && verified ? deviceExpiresAt(token) : null,
      pending: isRequestId(request.cookies.get(DEVICE_REQUEST_COOKIE)?.value),
      days: DEVICE_TTL_DAYS,
      home: homeOf(role),
      devices,
    },
    { headers: NO_STORE },
  )
}

export async function POST(request: NextRequest) {
  const role = roleOf(request)
  if (!role) return NextResponse.json({ ok: false, error: 'パスワードの守りが無い環境では使えません' }, { status: 400, headers: NO_STORE })
  const body = (await request.json().catch(() => null)) as { action?: unknown; code?: unknown } | null
  const requestId = request.cookies.get(DEVICE_REQUEST_COOKIE)?.value

  if (body?.action === 'request') {
    const r = await requestDeviceCode({ role, ip: clientIp(request.headers), userAgent: request.headers.get('user-agent'), requestId })
    if (!r.ok) {
      return NextResponse.json({ ok: false, error: 'busy', message: '確認待ちの端末が多いため、いまは受けつけられません。10分ほど待ってから、もう一度お試しください。' }, { status: 429, headers: NO_STORE })
    }
    const res = NextResponse.json({ ok: true, pushed: r.pushed, again: r.again ?? false, expiresAt: r.expiresAt }, { headers: NO_STORE })
    res.cookies.set(DEVICE_REQUEST_COOKIE, r.id, { ...cookieBase(request), maxAge: 15 * 60 })
    return res
  }

  if (body?.action === 'confirm') {
    const r = await confirmDeviceCode({ requestId, code: body.code, role, ip: clientIp(request.headers) })
    if (!r.ok) {
      const status = r.error === 'wrong' || r.error === 'format' ? 400 : r.error === 'paused' || r.error === 'locked' ? 429 : r.error === 'unavailable' ? 503 : 410
      return NextResponse.json({ ok: false, error: r.error, left: r.left ?? null }, { status, headers: NO_STORE })
    }
    const res = NextResponse.json({ ok: true, home: homeOf(role), days: DEVICE_TTL_DAYS }, { headers: NO_STORE })
    res.cookies.set(DEVICE_COOKIE, r.token, { ...cookieBase(request), maxAge: DEVICE_TTL_SECONDS })
    res.cookies.set(DEVICE_REQUEST_COOKIE, '', { ...cookieBase(request), maxAge: 0 })
    return res
  }

  return NextResponse.json({ ok: false, error: 'bad_request' }, { status: 400, headers: NO_STORE })
}
