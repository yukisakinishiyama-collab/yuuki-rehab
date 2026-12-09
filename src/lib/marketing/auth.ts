/**
 * マーケティングハブの権限管理（院長=管理者 / スタッフ=編集）
 *
 * 認証は proxy.ts の Basic 認証で行い、一致したパスワードから役割を判定する。
 * proxy.ts が権威的にリクエストヘッダー `x-marketing-role` を注入し（クライアント
 * 偽装を防ぐため受信値は破棄）、各ルートはそのヘッダーで認可を再検証する。
 *
 * 役割の境界（医療広告コンプライアンス「公開・承認は院長」に準拠）:
 * - admin(院長): 全操作。予約投稿の作成・ジョブ操作・動画削除など公開/承認/削除。
 * - staff(編集): 閲覧・下書き生成・動画登録/編集・LINE患者対応など日常業務。
 *   公開・承認・削除はできない。
 * - reception(受付): 予約システムの予約管理画面だけ（/uketsuke）。カルテ・経営・集客の画面と、
 *   その中身を返す API は開けない（2026-12-08 院長「受付を新たに雇用するので、予約管理画面のみで
 *   カルテや他のサイトにはアクセスできないように」）。通す範囲は proxy.ts の RECEPTION_PATHS だけ。
 */
import { createHash, timingSafeEqual } from 'node:crypto'
import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'
import { ROLE_HEADER, type MarketingRole } from './auth-shared'
import { ipAllowed, parseIpRules } from './ip-rules'

// 共有定数・型はクライアント安全な auth-shared に置き、ここから再エクスポートする
export { ROLE_HEADER, ROLE_COOKIE, RECEPTION_HOME, type MarketingRole } from './auth-shared'

/**
 * Basic認証で一致したパスワードから役割を判定する。
 * どのパスワードにも一致しなければ null（＝未認証）。
 *
 * 受付（MARKETING_RECEPTION_PASSWORD）を先に見る：まちがって院長・スタッフと同じ文字を入れてしまったとき、
 * 受付の人がカルテまで開けてしまうより、全員が「予約管理だけ」になるほうが安全で、すぐ気づける。
 * 受付のパスワードは、院長・スタッフとは別の文字にする。
 */
export function roleFromPassword(pass: string): MarketingRole | null {
  const admin = process.env.MARKETING_ADMIN_PASSWORD
  const staff = process.env.MARKETING_STAFF_PASSWORD
  const reception = process.env.MARKETING_RECEPTION_PASSWORD
  // 3つとも比べてから決める（どれに合ったかで、かかる時間が変わらないように）
  const isReception = !!reception && sameSecret(pass, reception)
  const isAdmin = !!admin && sameSecret(pass, admin)
  const isStaff = !!staff && sameSecret(pass, staff)
  if (isReception) return 'reception'
  if (isAdmin) return 'admin'
  if (isStaff) return 'staff'
  return null
}

/**
 * 文字が同じかを比べる。「どこまで合っていたか」が、かかった時間から分からないように、
 * 長さをそろえた指紋（SHA-256）どうしを、いつも同じ時間で比べる
 */
function sameSecret(input: string, expected: string): boolean {
  const a = createHash('sha256').update(input, 'utf8').digest()
  const b = createHash('sha256').update(expected, 'utf8').digest()
  return timingSafeEqual(a, b)
}

/** パスワードの指紋（総当たりの見はりが「同じまちがいか」を見分けるためだけに使う。パスワードそのものは覚えない） */
export function passwordFingerprint(pass: string): string {
  return createHash('sha256').update(`login-guard|${pass}`, 'utf8').digest('hex').slice(0, 24)
}

/** Authorization ヘッダーの長さの上限（これより長いものは読まない） */
const MAX_AUTH_HEADER = 2048

/**
 * 「Authorization: Basic …」からパスワードを取り出す（中身は「ユーザー名:パスワード」。ユーザー名は見ない）。
 * - パスワードに「:」が入っていてもよい（最初の「:」より後ろ全部がパスワード。以前は2つ目の「:」で切れていた）
 * - 文字コードは UTF-8 で読む。以前の読み方（1バイトずつ）とちがう文字になるときは、両方を返す（どちらかが合えば通す）
 * 読めなければ空の配列
 */
export function basicPasswords(header: string | null | undefined): string[] {
  if (!header || header.length > MAX_AUTH_HEADER || !header.startsWith('Basic ')) return []
  const b64 = header.slice(6).trim()
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) return []
  const bytes = Buffer.from(b64, 'base64')
  const out: string[] = []
  for (const decoded of [bytes.toString('utf8'), bytes.toString('latin1')]) {
    const at = decoded.indexOf(':')
    if (at < 0) continue
    const pass = decoded.slice(at + 1)
    if (!out.includes(pass)) out.push(pass)
  }
  return out
}

/** Basic 認証のパスワードから役割を決める（読めない・合わないときは null） */
export function roleFromBasicHeader(header: string | null | undefined): MarketingRole | null {
  for (const pass of basicPasswords(header)) {
    const role = roleFromPassword(pass)
    if (role) return role
  }
  return null
}

/**
 * 相手の IP アドレス。Vercel が付けるヘッダーから読む（Vercel は、相手が自分で付けてきた値を捨てて書きかえるので、
 * 本番では偽れない。x-vercel-forwarded-for・x-forwarded-for・x-real-ip は同じ値）。
 * 手元の開発などで無いときは 'unknown'（手元では相手が好きな値を付けられるので、守りには使えない）
 */
export function clientIp(headers: Headers): string {
  for (const name of ['x-vercel-forwarded-for', 'x-forwarded-for', 'x-real-ip']) {
    const first = headers.get(name)?.split(',')[0]?.trim()
    if (first) return first
  }
  return 'unknown'
}

/** 受付のパスワードを使える IP アドレスの決まり（MARKETING_RECEPTION_ALLOWED_IPS。入れていなければ空＝どこからでも） */
export function receptionIpRules(): string[] {
  return parseIpRules(process.env.MARKETING_RECEPTION_ALLOWED_IPS)
}

/** その IP アドレスから、受付のパスワードを使ってよいか（決まりは lib/marketing/ip-rules.ts） */
export function receptionIpAllowed(ip: string): boolean {
  return ipAllowed(ip, receptionIpRules())
}

/** 認証（権限分け）が有効かどうか。管理者パスワード未設定のローカル開発では無効。 */
export function authEnabled(): boolean {
  return !!process.env.MARKETING_ADMIN_PASSWORD
}

/**
 * 定期実行用ルート（proxy の認証対象外）のガード。次のどれかなら許可する:
 * - Authorization: Bearer <CRON_SECRET>（Vercel Cron・GitHub Actions）
 * - Authorization: Basic …（管理者パスワード）… 管理画面の「今すぐ実行」ボタン。
 *   認証対象外のルートでは役割ヘッダーが注入されない（偽装もありうる）ため、
 *   ヘッダーではなく Basic 認証のパスワードそのものをここで確かめる
 * - CRON_SECRET 未設定（従来どおり開放。本番では設定する。
 *   定期実行は「期限が来たものだけ処理する」ため、何度呼ばれても余計な投稿・生成はしない）
 */
export function cronOrAdmin(request: NextRequest): boolean {
  const header = request.headers.get('authorization') ?? ''
  const secret = process.env.CRON_SECRET
  if (!secret) {
    // 合言葉（CRON_SECRET）が無いとき：手元の開発では今までどおり通す。
    // Vercel の上（本番・プレビュー）では、だれでも定期実行を動かせてしまうので、院長のパスワードのときだけ通す（2026-12-09）
    if (!process.env.VERCEL && !process.env.VERCEL_ENV) return true
    return roleFromBasicHeader(header) === 'admin'
  }
  if (sameSecret(header, `Bearer ${secret}`)) return true
  return roleFromBasicHeader(header) === 'admin'
}

/**
 * ルートハンドラ用の管理者ガード。
 * - 認証無効（ローカル開発）なら常に許可（null を返す）
 * - 有効なら proxy が注入した役割ヘッダーが 'admin' の時だけ許可
 * - それ以外は 403 レスポンスを返す（呼び出し側でそのまま return する）
 */
export function requireAdmin(request: NextRequest): NextResponse | null {
  if (!authEnabled()) return null
  const role = request.headers.get(ROLE_HEADER)
  if (role === 'admin') return null
  return NextResponse.json(
    { error: 'この操作は管理者（院長）のみ実行できます' },
    { status: 403 },
  )
}
