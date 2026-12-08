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
 * - 判定した役割は権威的にヘッダー `x-marketing-role` へ注入する。クライアントが
 *   偽装して送ってきた同名ヘッダーは必ず破棄する。UI表示用に読み取り可能な
 *   Cookie `mk_role` も付与する。各ルートは auth.ts の requireAdmin で再検証する。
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
import { RECEPTION_HOME, ROLE_COOKIE, ROLE_HEADER, roleFromPassword, type MarketingRole } from '@/lib/marketing/auth'

/**
 * 受付（reception）のパスワードで通れるもの。ここに無い画面・API は、受付では開けない（下の receptionOnly）。
 * - /uketsuke              … 受付の画面（予約システムの予約管理画面だけを出す）
 * - /api/yoyaku/admin-url  … その画面を開くための署名つきのURL（予約システムの管理チケット）
 * 足すときは、その通り道がカルテ（患者さんの記録）・売上・LINE の中身を返さないことを確かめてから。
 * /api/sync（カルテ全部の控え）や /api/yoyaku/feed・/api/line-link は、受付には通さない。
 */
const RECEPTION_PATHS = [RECEPTION_HOME, '/api/yoyaku/admin-url']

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
  // 読み取り可能CookieでクライアントUIのボタン表示を制御（認可の本体はサーバー側）
  response.cookies.set(ROLE_COOKIE, role, { path: '/', sameSite: 'lax' })
  // 以前の path=/marketing の Cookie が残っていると古い役割が先に読まれるため、消しておく
  response.headers.append('Set-Cookie', `${ROLE_COOKIE}=; Path=/marketing; Max-Age=0; SameSite=Lax`)
  return response
}

/** そのパスちょうど（か、その下）か。「/api/marketing/go」で「/api/marketing/goal…」まで通さないように */
function isUnder(paths: string[], pathname: string): boolean {
  return paths.some((path) => pathname === path || pathname.startsWith(`${path}/`))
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

export function proxy(request: NextRequest) {
  const adminPassword = process.env.MARKETING_ADMIN_PASSWORD
  if (!adminPassword) {
    return NextResponse.next()
  }

  const { pathname } = request.nextUrl
  if (isUnder(PUBLIC_PATHS, pathname)) {
    // 外から呼ばれる通り道では役割を決めないので、送られてきた役割ヘッダーは捨てる
    const requestHeaders = new Headers(request.headers)
    requestHeaders.delete(ROLE_HEADER)
    return NextResponse.next({ request: { headers: requestHeaders } })
  }
  // 動画の保存完了の通知（Vercel Blob のサーバーから。署名は /api/upload 側の handleUpload が確かめる）
  if (pathname.startsWith('/api/upload') && request.headers.get('x-vercel-signature')) {
    const requestHeaders = new Headers(request.headers)
    requestHeaders.delete(ROLE_HEADER)
    return NextResponse.next({ request: { headers: requestHeaders } })
  }

  const header = request.headers.get('authorization') ?? ''
  if (header.startsWith('Basic ')) {
    try {
      const [, pwd] = atob(header.slice(6)).split(':')
      const role = roleFromPassword(pwd)
      // 受付は、決めたもの（RECEPTION_PATHS）だけ。カルテ・経営・集客と、その API は開けない
      if (role === 'reception' && !isUnder(RECEPTION_PATHS, pathname)) {
        return receptionOnly(request)
      }
      if (role) {
        return pass(request, role)
      }
    } catch {
      // 不正なヘッダーは未認証として扱う
    }
  }

  return unauthorized(request)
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
  if (!(request.headers.get('accept') ?? '').includes('text/html')) {
    return new NextResponse('認証が必要です', { status: 401, headers })
  }
  return new NextResponse(UNAUTHORIZED_PAGE, {
    status: 401,
    headers: { ...headers, 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
  })
}

// 決まった文だけ（開いたアドレスなど、外から来た文字は入れない）
const UNAUTHORIZED_PAGE = `<!doctype html>
<html lang="ja">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex">
<title>パスワードが必要です｜ゆうき整骨院 院内アプリ</title>
</head>
<body style="margin:0;padding:24px;font-family:-apple-system,'Hiragino Sans','Noto Sans JP',sans-serif;line-height:1.8;color:#0f172a;background:#f8fafc">
<h1 style="font-size:20px;margin:0 0 12px">パスワードが必要な画面です</h1>
<p style="margin:0 0 12px">ここは、ゆうき整骨院の院内アプリです。院のパスワードを入れると見られます。</p>
<p style="margin:0 0 12px"><b>LINEから開いたとき</b>は、パスワードを入れる画面が出ません。画面の右上か右下のメニューから「ブラウザで開く」（Safari・Chrome）を選んでください。</p>
<p style="margin:0">いつもの院内アプリを開いて、同じ画面を見ることもできます。</p>
</body>
</html>
`

export const config = {
  matcher: [
    '/dashboard/:path*',
    '/patients/:path*',
    '/yoyaku/:path*',
    '/marketing/:path*',
    // 受付の画面（予約管理だけ。受付・院長・スタッフのどのパスワードでも開ける）
    '/uketsuke/:path*',
    '/login',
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
  ],
}
