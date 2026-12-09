/**
 * 端末の確認（2段階認証）の決まり
 *
 * 2026-12-09 院長「セキュリティーを無料で最高レベルまであげてください」「2段階認証でも良いです」。DECISIONS.md。
 * 院長が選んだ形：確認コードは院長の LINE へ・全員の端末（院長・スタッフ・受付）・一度確かめた端末は30日。
 *
 * しくみ
 * - 1つ目の鍵は今までどおりパスワード（proxy.ts の Basic 認証）。
 * - 2つ目の鍵は「確かめた端末」の印（Cookie `mk_device`）。印の無い端末は、院長の LINE に届く6けたのコードを
 *   入れるまで入れない。パスワードが漏れても、知らない端末からは入れない。
 * - 印は「どのパスワードで確かめたか」（受付・スタッフ・院長）を持つ。受付で確かめた端末に院長のパスワードを
 *   入れても、もう一度コードが要る（上の役割へは上がれない）。
 * - 印は、サーバーだけが知っている鍵で署名する（作りかえられない）。保存先は読まずに確かめられるので、
 *   proxy.ts（すべての通信が通る入口）で毎回確かめても遅くならない。
 * - 全部の端末の確認をやり直させたいとき：院長のパスワードを変える（鍵が変わる）。
 *   パスワードを変えずにやり直させたいときは、Vercel の環境変数 DEVICE_VERIFY_EPOCH に好きな文字を入れる（変えるたびにやり直し）。
 * - 必須にするか：`DEVICE_VERIFY_DEFAULT_ON`（このファイル）。Vercel の環境変数 DEVICE_VERIFY=off で止められる
 *   （コードが届かず、だれも入れなくなったときの逃げ道。on で、初めの決まりにかかわらず必須）。
 *
 * このファイルは保存先（KV）を読まない。コードを作る・確かめる・院長へ送るのは device-verify-server.ts。
 */
import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto'
import { RECEPTION_HOME, type MarketingRole } from './auth-shared'

/** 確かめた端末の印（HttpOnly＝画面のプログラムからは読めない） */
export const DEVICE_COOKIE = 'mk_device'
/** コードを頼んだブラウザの印（コードは、頼んだブラウザでしか使えない） */
export const DEVICE_REQUEST_COOKIE = 'mk_devreq'
/** 端末を確かめる画面と、その API（どちらも、パスワードは要るが、端末の印は要らない） */
export const DEVICE_VERIFY_PAGE = '/verify'
export const DEVICE_API = '/api/auth/device'
export const DEVICE_GATE_PATHS = [DEVICE_VERIFY_PAGE, DEVICE_API]

/** 一度確かめた端末を、そのまま使える日数 */
export const DEVICE_TTL_DAYS = 30
export const DEVICE_TTL_SECONDS = DEVICE_TTL_DAYS * 86_400
/** コードを使える時間（分）と、まちがえられる回数 */
export const DEVICE_CODE_MINUTES = 10
export const DEVICE_CODE_TRIES = 5

/**
 * 初めの決まり。false＝まだ必須にしない（確かめる画面は使える）／true＝必須。
 * 院長が自分の端末で試して、コードが届くことを確かめてから true にする（2026-12-09）
 */
export const DEVICE_VERIFY_DEFAULT_ON = false

type Env = Record<string, string | undefined>

/** 端末の確認を必須にするか（院長のパスワードが無い＝守りなしの手元の開発では、いつも off） */
export function deviceVerifyOn(env: Env = process.env): boolean {
  if (!env.MARKETING_ADMIN_PASSWORD) return false
  const v = (env.DEVICE_VERIFY ?? '').trim().toLowerCase()
  if (v === 'off') return false
  if (v === 'on') return true
  return DEVICE_VERIFY_DEFAULT_ON
}

const RANK: Record<MarketingRole, number> = { reception: 1, staff: 2, admin: 3 }
const LEVEL_CHAR: Record<MarketingRole, string> = { reception: 'r', staff: 's', admin: 'a' }
const CHAR_LEVEL: Record<string, MarketingRole> = { r: 'reception', s: 'staff', a: 'admin' }

export const ROLE_NAME: Record<MarketingRole, string> = { admin: '院長', staff: 'スタッフ', reception: '受付' }

/** 役割ごとの、確かめたあとに開く画面 */
export const homeOf = (role: MarketingRole): string => (role === 'reception' ? RECEPTION_HOME : '/dashboard')

/**
 * 印に署名する鍵。サーバーだけが知っている値から作る（どれかを変えると、全部の端末の確認がやり直しになる）。
 * 院長のパスワードが無いときは null（印は作れない・確かめられない）
 */
export function deviceKey(env: Env = process.env): Buffer | null {
  const admin = env.MARKETING_ADMIN_PASSWORD
  if (!admin) return null
  const parts = ['device-verify-v1', admin, env.CRON_SECRET ?? '', env.SUPABASE_SERVICE_ROLE_KEY ?? '', env.DEVICE_VERIFY_EPOCH ?? '']
  return createHash('sha256').update(parts.join('\u0000'), 'utf8').digest()
}

export interface DeviceToken {
  /** どのパスワードで確かめたか */
  level: MarketingRole
  /** 端末の番号（でたらめな文字。端末の中身は入らない） */
  id: string
  /** 確かめた時刻（秒） */
  issuedAt: number
}

const sign = (key: Buffer, body: string) => createHmac('sha256', key).update(body, 'utf8').digest('base64url')

/** 確かめた端末の印を作る（鍵が無いときは null） */
export function signDeviceToken(level: MarketingRole, now = new Date(), id = randomBytes(8).toString('hex'), env: Env = process.env): string | null {
  const key = deviceKey(env)
  if (!key || !/^[0-9a-f]{16}$/.test(id)) return null
  const body = `v1.${LEVEL_CHAR[level]}.${id}.${Math.floor(now.getTime() / 1000)}`
  return `${body}.${sign(key, body)}`
}

/** 印を読む。署名が合わない・期限切れ・形がちがうものは null */
export function readDeviceToken(raw: string | undefined | null, now = new Date(), env: Env = process.env): DeviceToken | null {
  const key = deviceKey(env)
  if (!key || !raw || raw.length > 200) return null
  const m = /^(v1\.([rsa])\.([0-9a-f]{16})\.(\d{9,11}))\.([A-Za-z0-9_-]{43})$/.exec(raw)
  if (!m) return null
  const expected = Buffer.from(sign(key, m[1]), 'utf8')
  const given = Buffer.from(m[5], 'utf8')
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null
  const issuedAt = Number(m[4])
  const age = Math.floor(now.getTime() / 1000) - issuedAt
  // 先の時刻の印（5分より先）は受けつけない・30日を過ぎたら切れる
  if (age < -300 || age > DEVICE_TTL_SECONDS) return null
  return { level: CHAR_LEVEL[m[2]], id: m[3], issuedAt }
}

/** その印で、その役割のパスワードを使ってよいか（確かめた役割と同じか、それより下ならよい） */
export function deviceCovers(token: DeviceToken | null, role: MarketingRole): boolean {
  return !!token && RANK[token.level] >= RANK[role]
}

/** 印が切れる時刻（ISO） */
export const deviceExpiresAt = (token: DeviceToken): string => new Date((token.issuedAt + DEVICE_TTL_SECONDS) * 1000).toISOString()

/** 6けたの確認コード（でたらめな数字） */
export const newDeviceCode = (): string => String(randomInt(0, 1_000_000)).padStart(6, '0')

/** コードを頼んだブラウザの番号（でたらめな文字） */
export const newRequestId = (): string => randomBytes(12).toString('hex')
export const isRequestId = (value: unknown): value is string => typeof value === 'string' && /^[0-9a-f]{24}$/.test(value)

/** 入れられたコードを数字だけにする（全角の数字・あいだの空白やハイフンもそのまま打てるように） */
export const cleanDeviceCode = (input: unknown): string =>
  String(input ?? '')
    .normalize('NFKC')
    .replace(/\D/g, '')
    .slice(0, 12)

/** コードの指紋（コードそのものは保存しない。頼んだブラウザの番号と合わせて指紋にする） */
export const deviceCodeHash = (requestId: string, code: string): string =>
  createHash('sha256').update(`device-code|${requestId}|${code}`, 'utf8').digest('hex')

export function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a, 'utf8')
  const y = Buffer.from(b, 'utf8')
  return x.length === y.length && timingSafeEqual(x, y)
}

/**
 * 端末の種類を、決まった言葉だけで言う（院長の LINE に出す）。
 * 相手が送ってきた文字（User-Agent）はそのまま出さない＝お知らせの文に、好きな文を混ぜられないように
 */
export function describeDevice(userAgent: string | null | undefined): string {
  const ua = String(userAgent ?? '')
  const device = /iPad/.test(ua)
    ? 'iPad'
    : /iPhone/.test(ua)
      ? 'iPhone'
      : /Android/.test(ua)
        ? 'Android'
        : /Windows/.test(ua)
          ? 'Windows のパソコン'
          : /Macintosh|Mac OS X/.test(ua)
            ? 'Mac（または iPad）'
            : /CrOS/.test(ua)
              ? 'Chromebook'
              : /Linux/.test(ua)
                ? 'Linux のパソコン'
                : '種類の分からない端末'
  const browser = /Line\//.test(ua)
    ? 'LINE の中のブラウザ'
    : /Edg\//.test(ua)
      ? 'Edge'
      : /Firefox\/|FxiOS/.test(ua)
        ? 'Firefox'
        : /Chrome\/|CriOS/.test(ua)
          ? 'Chrome'
          : /Safari\//.test(ua)
            ? 'Safari'
            : 'ブラウザ不明'
  return `${device}（${browser}）`
}

/** IP アドレスを、頭の「数字と記号だけ」の部分にして出す（うしろに文が付いていても出さない） */
export const shownIp = (ip: string | null | undefined): string => /^[0-9a-fA-F.:]{2,45}/.exec(String(ip ?? '').trim())?.[0] ?? '不明'

/** 院長が公式LINE に送ると、確認待ちの端末のコードが返ってくる言葉（言葉だけのときに反応） */
export function parseDeviceCheck(text: string | null | undefined): boolean {
  const t = String(text ?? '')
    .normalize('NFKC')
    .replace(/[\s　。．.!！?？]/g, '')
  return ['端末確認', '端末の確認', '端末確認コード', '確認コード', '端末のコード'].includes(t)
}
