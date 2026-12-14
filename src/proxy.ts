/**
 * 院内アプリ（予約管理・カルテ・経営・集客）のアクセス保護（Basic認証＋権限分け）
 *
 * MARKETING_ADMIN_PASSWORD を設定した環境（本番）でのみ有効。
 * 未設定のローカル開発環境では何もしない。
 *
 * 権限（院長=管理者 / スタッフ=編集）:
 * - MARKETING_ADMIN_PASSWORD で入ると admin（全操作）
 * - MARKETING_STAFF_PASSWORD で入ると staff（閲覧・下書き・登録まで。公開/承認/削除は不可）
 * - MARKETING_RECEPTION_PASSWORD で入ると reception（受付。予約管理画面だけ＝/uketsuke と、その画面を開くための
 *   /api/yoyaku/admin-url だけを通す。ほかの画面は /uketsuke へ送り、ほかの API は 403。
 *   2026-12-08 院長「受付を新たに雇用するので、予約管理画面のみでカルテや他のサイトにはアクセスできないように」）
 *   MARKETING_RECEPTION_ALLOWED_IPS を入れると、受付のパスワードはその IP アドレス（院のネットワーク）からだけ通る
 * - 判定した役割は権威的にヘッダー `x-marketing-role` へ注入する。クライアントが
 *   偽装して送ってきた同名ヘッダーは必ず破棄する。UI表示用に読み取り可能な
 *   Cookie `mk_role` も付与する。各ルートは auth.ts の requireAdmin で再検証する。
 *
 * 守りを強くしたところ（2026-12-08 院長「セキュリティーレベルを上げて下さい」。DECISIONS.md）:
 * - パスワードは、かかった時間から中身が分からない比べ方で確かめる（lib/marketing/auth.ts の sameSecret）
 * - まちがったパスワードが同じ相手から続いたら、しばらく新しいログインを受けつけない（lib/marketing/login-guard.ts。429）
 * - ほかのサイトのページから送られてきた書きこみ（POST など）は断る（crossSiteWrite。403）
 * - 本番で院長のパスワードの設定が外れていたら、開けっぱなしにせず閉じる（503）
 * - クリックジャッキングなどを防ぐ応答ヘッダーは next.config.ts の headers()
 *
 * 保護対象: 院内アプリの画面（/dashboard・/patients・/yoyaku・/marketing・/login）、受付の画面（/uketsuke）と、
 *           院内アプリだけが使うAPI（/api/marketing・/api/sync・/api/yoyaku・/api/intake-analysis・
 *           /api/referral-generate・/api/line-link）。カルテ（患者さんの記録）を外から見られないようにする。
 *           /api/line-link は連携した患者さんの氏名・電話・生年月日を返すため必ず守る（2026-10-31 まで守られていなかった）。
 *           動画の保存（/api/upload）も保護する。ただし Vercel Blob からの保存完了の通知
 *           （x-vercel-signature 付き。中身は handleUpload が署名で確かめる）だけは通す。
 * 保護しないもの: 公開ホームページ、患者さんが使う LIFF（/liff・/api/liff）、
 *   ホームページに出す Instagram の公開投稿（/api/public/instagram-feed。院の公開投稿だけを返す。matcher の対象外）
 * 除外（外部から呼ばれる必要があるもの）:
 * - /api/marketing/line/webhook       … LINEサーバーからの通知（署名検証で保護）
 * - /api/marketing/go                 … 患者がタップする計測リンク
 * - /api/marketing/jobs/run           … Vercel Cron（CRON_SECRETで保護）
 * - /api/marketing/autopilot/run      … 自動下書きの定期実行（CRON_SECRETで保護）
 * - /api/marketing/noah/nightly       … NOAH集計の毎晩のまとめ（CRON_SECRETで保護）
 * - /api/marketing/reservation-notify … GAS予約システムからの通知（RESERVATION_NOTIFY_SECRETで保護）
 * - /api/marketing/instagram/callback … Instagramの許可画面からの戻り（/connectで発行したstateのCookie一致で保護）
 * - /api/marketing/google/callback    … Googleの許可画面からの戻り（同上。/connectで発行したstateのCookie一致で保護）
 */
import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'
import {
  RECEPTION_HOME, ROLE_COOKIE, ROLE_HEADER, basicPasswords, clientIp, passwordFingerprint, receptionIpAllowed, roleFromPassword,
  type MarketingRole,
} from '@/lib/marketing/auth'
import { DEVICE_API, DEVICE_COOKIE, DEVICE_GATE_PATHS, DEVICE_VERIFY_PAGE, deviceCovers, deviceVerifyOn, readDeviceToken } from '@/lib/marketing/device-verify'
import { LOCK_MS, createLoginGuard, loginGuardEnabled } from '@/lib/marketing/login-guard'

/**
 * 受付（reception）のパスワードで通れるもの。ここに無い画面・API は、受付では開けない（下の receptionOnly）。
 * - /uketsuke              … 受付の画面（予約システムの予約管理画面と、来院予定（日にち））
 * - /api/yoyaku/admin-url  … 予約管理画面を開くための署名つきのURL（予約システムの管理チケット）
 * - /api/reception         … 受付の画面のための API（来院予定だけを読む・書く visit-plans、いまのログインを返す whoami）。
 *                            この下に置く API は、受付に見せてよいものだけ（カルテの中身・LINE の宛先・売上を返さない）
 * 足すときは、その通り道がカルテ（患者さんの記録）・売上・LINE の中身を返さないことを確かめてから。
 * /api/sync（カルテ全部の控え）や /api/yoyaku/feed・/api/line-link は、受付には通さない。
 * - /verify・/api/auth/device … 端末の確認（2段階認証。lib/marketing/device-verify.ts）
 */
const RECEPTION_PATHS = [
  RECEPTION_HOME,
  '/api/yoyaku/admin-url',
  '/api/reception',
  // 端末の確認（2段階認証）の画面と API。確認コードを頼む・入れるだけで、カルテなどの中身は返さない
  DEVICE_VERIFY_PAGE,
  DEVICE_API,
]

const PUBLIC_PATHS = [
  '/api/marketing/line/webhook',
  '/api/marketing/go',
  '/api/marketing/jobs/run',
  '/api/marketing/autopilot/run',
  '/api/marketing/noah/nightly',
  '/api/marketing/line/birthday/run',
  '/api/marketing/reservation-notify',
  '/api/marketing/instagram/callback',
  '/api/marketing/google/callback',
  // クラウドの毎月の控え（Vercel Cron。CRON_SECRET の Bearer をルート側で確かめる）
  '/api/backup/monthly',
]

/** 認証済みの役割を権威的にヘッダー注入し、UI表示用Cookieを添えて通過させる */
function pass(request: NextRequest, role: MarketingRole) {
  // クライアントが偽装した役割ヘッダーを破棄し、判定結果で上書きする
  const requestHeaders = new Headers(request.headers)
  requestHeaders.set(ROLE_HEADER, role)

  const response = NextResponse.next({ request: { headers: requestHeaders } })
  // 読み取り可能CookieでクライアントUIのボタン表示を制御（認可の本体はサーバー側）。https のときは https でだけ送る
  response.cookies.set(ROLE_COOKIE, role, { path: '/', sameSite: 'lax', secure: request.nextUrl.protocol === 'https:' })
  // 以前の path=/marketing の Cookie が残っていると古い役割が先に読まれるため、消しておく
  response.headers.append('Set-Cookie', `${ROLE_COOKIE}=; Path=/marketing; Max-Age=0; SameSite=Lax`)
  return response
}

/** 役割を決めずに通す（外から呼ばれる通り道）。送られてきた役割ヘッダーは捨てる */
function passWithoutRole(request: NextRequest) {
  const requestHeaders = new Headers(request.headers)
  requestHeaders.delete(ROLE_HEADER)
  return NextResponse.next({ request: { headers: requestHeaders } })
}

/** そのパスちょうど（か、その下）か。「/api/marketing/go」で「/api/marketing/goal…」まで通さないように */
function isUnder(paths: string[], pathname: string): boolean {
  return paths.some((path) => pathname === path || pathname.startsWith(`${path}/`))
}

/** 人が画面を開いたとき（Accept に text/html）か、アプリの中からの通信（API）か */
function wantsPage(request: NextRequest): boolean {
  return (request.headers.get('accept') ?? '').includes('text/html')
}

/** 決まった文だけの小さなページ（開いたアドレスなど、外から来た文字は入れない。lines はこのファイルの中の文だけ） */
function noticePage(title: string, lines: string[]): string {
  return `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>${title}｜ゆうき整骨院 院内アプリ</title>
</head>
<body style="margin:0;padding:24px;font-family:-apple-system,'Hiragino Sans','Noto Sans JP',sans-serif;line-height:1.8;color:#0f172a;background:#f8fafc">
<h1 style="font-size:20px;margin:0 0 12px">${title}</h1>
${lines.map((line) => `<p style="margin:0 0 12px">${line}</p>`).join('\n')}
</body>
</html>
`
}

/** 断るときの返事（画面には小さなページ、API には短い文）。どちらも保存させない */
function refuse(request: NextRequest, status: number, title: string, lines: string[], extra: Record<string, string> = {}) {
  const headers = { 'Cache-Control': 'no-store', ...extra }
  if (!wantsPage(request)) return NextResponse.json({ error: title }, { status, headers })
  return new NextResponse(noticePage(title, lines), { status, headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8' } })
}

/**
 * 受付のパスワードで、受付に通していないものを開こうとしたときの返事。
 * 画面（ブックマーク・予約画面からのカルテへのリンクなど）は、受付の画面へ送る（開いたアドレスの ?… は付けない）。
 * API には 403 と短い文だけを返す（中身は何も返さない）。
 */
function receptionOnly(request: NextRequest) {
  if (request.nextUrl.pathname.startsWith('/api/')) {
    return NextResponse.json(
      { error: '受付のログインでは使えません' },
      { status: 403, headers: { 'Cache-Control': 'no-store' } },
    )
  }
  const response = NextResponse.redirect(new URL(RECEPTION_HOME, request.url))
  response.headers.set('Cache-Control', 'no-store')
  return response
}

/**
 * ほかのサイトから送られてきた「書きこみ」（POST など）か。
 * ブラウザは、院内アプリのパスワードを覚えていると、ほかのサイトのページから院内アプリへ送られた通信にもパスワードを付ける。
 * 悪いページを開いただけで、院内アプリに勝手な操作（登録・送信・削除）を送られないように、ほかのサイトからの書きこみは断る。
 * - ブラウザが付ける Sec-Fetch-Site が same-origin（院内アプリ自身）か none（アドレスを直接開いた）なら通す
 * - それが無い古いブラウザは Origin で見る（院内アプリ自身のアドレスなら通す）
 * - どちらも無い（ブラウザではない。定期実行・予約システムなど）は通す（パスワード・合言葉は、このあと確かめる）
 * 読むだけ（GET・HEAD）は対象外（LINE のお知らせから画面を開く、などを止めないため）
 */
function crossSiteWrite(request: NextRequest): boolean {
  if (['GET', 'HEAD', 'OPTIONS'].includes(request.method)) return false
  const site = request.headers.get('sec-fetch-site')
  if (site) return site !== 'same-origin' && site !== 'none'
  const origin = request.headers.get('origin')
  if (!origin) return false
  try {
    const host = new URL(origin).host
    return host !== request.nextUrl.host && host !== request.headers.get('host')
  } catch {
    return true
  }
}

/** パスワードの総当たりを遅くする見はり（このサーバーの中だけで覚える。lib/marketing/login-guard.ts） */
const guard = createLoginGuard()

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl
  // 外から呼ばれる通り道（それぞれ署名・合言葉で守っている）と、動画の保存完了の通知
  // （Vercel Blob のサーバーから。署名は /api/upload 側の handleUpload が確かめる）
  const open = isUnder(PUBLIC_PATHS, pathname) || (pathname.startsWith('/api/upload') && !!request.headers.get('x-vercel-signature'))

  const adminPassword = process.env.MARKETING_ADMIN_PASSWORD
  if (!adminPassword) {
    // 本番で院長のパスワードの設定が外れていたら、開けっぱなしにせず閉じる
    // （設定を消した・名前を変えた、などのまちがいで、カルテがだれでも見られる状態になるのを防ぐ）。
    // 手元の開発・プレビュー（VERCEL_ENV が production ではない）は、今までどおり何もしない
    if (process.env.VERCEL_ENV === 'production' && !open) {
      return refuse(request, 503, '院内アプリの設定を確かめてください', [
        '院内アプリのパスワードの設定（MARKETING_ADMIN_PASSWORD）が見つからないため、画面を閉じています。',
        '院長にお知らせください。Vercel の環境変数を入れ直して、もう一度デプロイすると開きます。',
      ])
    }
    return NextResponse.next()
  }

  if (open) return passWithoutRole(request)

  if (crossSiteWrite(request)) {
    return refuse(request, 403, 'ほかのサイトからの操作は受けつけません', ['院内アプリの画面から、もう一度操作してください。'])
  }

  const passwords = basicPasswords(request.headers.get('authorization'))
  if (passwords.length > 0) {
    const ip = clientIp(request.headers)
    const mark = passwordFingerprint(passwords[0])
    const guarding = loginGuardEnabled()
    // まちがったパスワードが続いた相手は、しばらく新しいログインを受けつけない（中身は確かめない）
    const waitMs = guarding ? guard.blockedFor(ip, mark) : 0
    if (waitMs > 0) return tooManyWrong(request, waitMs)

    let role: MarketingRole | null = null
    for (const password of passwords) {
      role = roleFromPassword(password)
      if (role) break
    }
    if (role) {
      if (guarding) guard.noteGood(ip, mark)
      if (role === 'reception') {
        // 受付のパスワードを、院のネットワークからだけにしているとき（MARKETING_RECEPTION_ALLOWED_IPS）
        if (!receptionIpAllowed(ip)) return receptionOffsite(request, ip)
        // 受付は、決めたもの（RECEPTION_PATHS）だけ。カルテ・経営・集客と、その API は開けない
        if (!isUnder(RECEPTION_PATHS, pathname)) return receptionOnly(request)
      }
      // 端末の確認（2段階認証）：パスワードが合っていても、確かめていない端末は、確かめる画面だけ
      // （院長の LINE に届くコードを入れると、その端末は30日使える。受付で確かめた端末では、院長・スタッフには上がれない）
      if (deviceVerifyOn() && !isUnder(DEVICE_GATE_PATHS, pathname)) {
        const device = readDeviceToken(request.cookies.get(DEVICE_COOKIE)?.value)
        if (!deviceCovers(device, role)) return needDevice(request)
      }
      return pass(request, role)
    }
    if (guarding && guard.noteWrong(ip, mark)) {
      console.warn(`[auth] まちがったパスワードが続いたため、この相手の新しいログインを ${Math.round(LOCK_MS / 60000)} 分止めます: ${ip}`)
      return tooManyWrong(request, LOCK_MS)
    }
  }

  return unauthorized(request)
}

/**
 * 確かめていない端末への返事。画面は、端末を確かめる画面へ送る（開いたアドレスは持っていかない）。
 * API には 403 と短い文だけ（中身は何も返さない。院内アプリの見はり DeviceGate が気づいて、確かめる画面へ送る）
 */
function needDevice(request: NextRequest) {
  if (!wantsPage(request)) {
    return NextResponse.json({ error: 'この端末は、まだ確認されていません', code: 'device_unverified' }, { status: 403, headers: { 'Cache-Control': 'no-store' } })
  }
  const response = NextResponse.redirect(new URL(DEVICE_VERIFY_PAGE, request.url))
  response.headers.set('Cache-Control', 'no-store')
  return response
}

/** まちがったパスワードが続いたときの返事（429。パスワードの入力画面は出さない） */
function tooManyWrong(request: NextRequest, waitMs: number) {
  const minutes = Math.max(1, Math.ceil(waitMs / 60000))
  return refuse(
    request,
    429,
    'しばらく開けません',
    [
      'まちがったパスワードが続いたため、新しいログインを一時的に止めています。',
      `${minutes}分ほど待ってから、もう一度お試しください。パスワードが分からないときは、院長にお聞きください。`,
    ],
    { 'Retry-After': String(Math.max(1, Math.ceil(waitMs / 1000))) },
  )
}

/** 受付のパスワードを、決めた IP アドレス（院のネットワーク）の外から使ったときの返事。IP アドレスは数字と記号だけにして出す */
function receptionOffsite(request: NextRequest, ip: string) {
  const shown = ip.replace(/[^0-9a-fA-F.:]/g, '').slice(0, 45) || '不明'
  return refuse(request, 403, '受付のパスワードは、院のネットワークからだけ使えます', [
    'この端末は、院のネットワークの外からつないでいるため、開けません。',
    `この端末の IP アドレス：${shown}`,
    '院の中から開いているのにこの画面が出るときは、院のインターネットの IP アドレスが変わっています。院長にお知らせください（Vercel の MARKETING_RECEPTION_ALLOWED_IPS を入れ直します）。',
  ])
}

/**
 * パスワードが無いときの返事（401）。ふつうのブラウザは、これを受けてパスワードの入力画面を出す。
 * LINE の中のブラウザのように入力画面が出ないものでは、この文がそのまま出るので、
 * 人が画面を開いたとき（Accept に text/html）は、どうすれば見られるかを書いて返す
 * （2026-11-16 院長から：LINE のお知らせから開くと「認証が必要です」とだけ出て、分からなかった）。
 * アプリの中からの通信（API）には、これまでどおり短い文だけを返す。
 */
function unauthorized(request: NextRequest) {
  // 名前は従来のまま（保存済みのログインを使い続けられるように）
  const headers = { 'WWW-Authenticate': 'Basic realm="marketing-hub", charset="UTF-8"' }
  if (!wantsPage(request)) {
    return new NextResponse('認証が必要です', { status: 401, headers })
  }
  return new NextResponse(UNAUTHORIZED_PAGE, {
    status: 401,
    headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
  })
}

// 決まった文だけ（開いたアドレスなど、外から来た文字は入れない）
const UNAUTHORIZED_PAGE = noticePage('パスワードが必要な画面です', [
  'ここは、ゆうき整骨院の院内アプリです。院のパスワードを入れると見られます。',
  '<b>LINEから開いたとき</b>は、パスワードを入れる画面が出ません。画面の右上か右下のメニューから「ブラウザで開く」（Safari・Chrome）を選んでください。',
  'いつもの院内アプリを開いて、同じ画面を見ることもできます。',
])

export const config = {
  matcher: [
    '/dashboard/:path*',
    '/patients/:path*',
    '/yoyaku/:path*',
    '/marketing/:path*',
    // 受付の画面（予約管理だけ。受付・院長・スタッフのどのパスワードでも開ける）
    '/uketsuke/:path*',
    '/login',
    // 端末の確認（2段階認証）の画面と API（パスワードは要る。端末の印は要らない）
    '/verify',
    '/api/auth/:path*',
    '/api/marketing/:path*',
    '/api/sync/:path*',
    '/api/yoyaku/:path*',
    '/api/intake-analysis/:path*',
    '/api/referral-generate/:path*',
    '/api/upload/:path*',
    // カルテ ↔ LINE の結びつけ（連携した患者さんの氏名・電話・生年月日・患者番号を返す。外す・お知らせの再送もここ）
    '/api/line-link/:path*',
    // カルテの音声入力（録音を OpenAI で文字に・Claude で患者さんの情報だけに整理。外から使われないように）
    '/api/voice/:path*',
    // 疑問メモの AI相談（カルテの要約を Claude に送る。外から使われないように）
    '/api/karte/:path*',
    // バックアップ（カルテ全部を返すので院長だけ。ルート側でも requireAdmin で確かめる）
    '/api/backup/:path*',
    // 受付の画面のための API（来院予定だけ・いまのログイン。受付・院長・スタッフのどのパスワードでも使える）
    '/api/reception/:path*',
  ],
}
