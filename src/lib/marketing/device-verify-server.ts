/**
 * 端末の確認（2段階認証）：確認コードを作る・院長へ届ける・確かめる（サーバー専用。決まりは device-verify.ts）
 *
 * - コードを頼む（requestDeviceCode）：6けたのコードを作り、指紋だけを KV の `mkt:devreq:<頼んだブラウザの番号>` に10分置く。
 *   院長の LINE へ「だれのパスワードで・どんな端末から・コードは何か」を1通送る（公式LINE の通数を1通使う）
 * - 通数を守る：送るのは1日 DEVICE_PUSH_PER_DAY 通まで・残りの通数が少ないときは送らない（予約のお知らせに残す。notifyOwner の決まり）。
 *   送れなかったときは、院長が公式LINE のトークに「端末確認」と送ると、返信（通数に数えない）でコードが返る（ownerPendingReply）
 * - コードを確かめる（confirmDeviceCode）：頼んだブラウザ・頼んだときの役割・10分以内・まちがいは5回まで。
 *   合えば、確かめた端末の印（signDeviceToken）を返す。確かめた端末は `mkt:devices` に控える（種類・IP・日時だけ。院長が見るため）
 * - コードそのものは保存しない（指紋だけ）。院長の LINE に送る文には、相手が送ってきた文字をそのまま入れない
 */
import type { MarketingRole } from './auth-shared'
import {
  DEVICE_CODE_MINUTES,
  DEVICE_CODE_TRIES,
  ROLE_NAME,
  cleanDeviceCode,
  describeDevice,
  deviceCodeHash,
  isRequestId,
  newDeviceCode,
  newRequestId,
  sameHash,
  shownIp,
  signDeviceToken,
} from './device-verify'
import { kvDelete, kvGet, kvList, kvSet, kvSetIfField } from './kv-store-server'

const REQUEST_PREFIX = 'mkt:devreq:'
const DEVICES_KEY = 'mkt:devices'
const PUSH_LOG_KEY = 'mkt:devpush'

/** 院長の LINE へ送る数の上限（1日。これを超えた分は、院長が「端末確認」と送って受け取る） */
export const DEVICE_PUSH_PER_DAY = 5
/** 同じブラウザから続けて頼んだとき、この秒数のうちは作り直さない（送り直さない） */
export const DEVICE_RESEND_SECONDS = 60
/** 同時に確認待ちにできる数 */
export const DEVICE_MAX_PENDING = 20
/** 控えておく「確かめた端末」の数 */
export const DEVICE_KEEP = 100
/**
 * コードのまちがいの上限（全体で1時間に）。これを超えたら、1時間たつまで、どのコードも確かめない。
 * パスワードを知っている相手が、コードを頼み直しながら数字を総当たりするのを止める
 * （6けた＝100万通りに対して、1時間に30回まで。当たるまで平均で何年もかかる）。超えたら、院長の LINE へ1日1回知らせる
 */
export const DEVICE_FAILS_PER_HOUR = 30
const FAIL_LOG_KEY = 'mkt:devfail'
const FAIL_ALERT_KEY = 'mkt:devfail-alert'

export interface DeviceRequest {
  id: string
  role: MarketingRole
  /** コードの指紋（コードそのものは持たない） */
  hash: string
  createdAt: string
  sentAt: string
  expiresAt: string
  /** まちがえた回数 */
  tries: number
  ip: string
  /** 端末の種類（決まった言葉だけ） */
  device: string
  /** 院長の LINE へ送れたか */
  pushed: boolean
}

export interface VerifiedDevice {
  id: string
  level: MarketingRole
  at: string
  device: string
  ip: string
}

export interface SendResult {
  delivered: boolean
  reason?: string
}
export interface DeviceDeps {
  /** 院長へ届ける（初めは公式LINE。テストでは差しかえる） */
  send: (text: string) => Promise<SendResult>
}

const defaultDeps: DeviceDeps = {
  send: async (text) => {
    const { notifyOwner } = await import('./owner-notify')
    // いつも LINE へ（院長が選んだ届け先）。残りの通数が少ないときは notifyOwner が送らない（メールの設定があればメールへ回る）
    return notifyOwner([text], { forceLine: true })
  },
}

const requestKey = (id: string) => `${REQUEST_PREFIX}${id}`
const alive = (r: DeviceRequest | null | undefined, now: Date): r is DeviceRequest =>
  !!r && typeof r === 'object' && typeof r.expiresAt === 'string' && Date.parse(r.expiresAt) > now.getTime()

const jstLabel = (date: Date): string =>
  new Intl.DateTimeFormat('ja-JP', { timeZone: 'Asia/Tokyo', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit' }).format(date)

/** 院長の LINE に送る文（相手が送ってきた文字は入れない。役割・端末の種類は決まった言葉、IP は数字と記号だけ） */
export function deviceCodeText(req: Pick<DeviceRequest, 'role' | 'device' | 'ip' | 'createdAt'>, code: string): string {
  return [
    '🔐 院内アプリ：新しい端末の確認',
    '',
    `【${ROLE_NAME[req.role]}】のパスワードで、まだ確かめていない端末からログインがありました。`,
    '',
    `確認コード：${code}`,
    `（${DEVICE_CODE_MINUTES}分間だけ使えます）`,
    '',
    `端末：${req.device}`,
    `IPアドレス：${shownIp(req.ip)}`,
    `時刻：${jstLabel(new Date(req.createdAt))}`,
    '',
    'この端末を使う人に、コードを伝えてください。',
    '心当たりが無いときは、コードを伝えないでください。パスワードが外に漏れているおそれがあります（パスワードを変えると、知らない端末は入れなくなります）。',
  ].join('\n')
}

/** 確認待ちの一覧（期限が切れたものは消す） */
async function pendingRequests(now: Date): Promise<DeviceRequest[]> {
  const rows = await kvList<DeviceRequest>(REQUEST_PREFIX)
  const out: DeviceRequest[] = []
  for (const { key, value } of rows) {
    if (alive(value, now)) out.push(value)
    else await kvDelete(key).catch(() => undefined)
  }
  return out.sort((a, b) => a.createdAt.localeCompare(b.createdAt))
}

export type RequestCodeResult =
  | { ok: true; id: string; pushed: boolean; reason?: string; expiresAt: string; again?: boolean }
  | { ok: false; error: 'busy' }

/**
 * 確認コードを頼む。
 * requestId … このブラウザが前に頼んだときの番号（Cookie）。同じブラウザが続けて頼んだら、60秒のうちは作り直さない
 */
export async function requestDeviceCode(
  input: { role: MarketingRole; ip: string; userAgent: string | null; requestId?: string | null },
  now = new Date(),
  deps: DeviceDeps = defaultDeps,
): Promise<RequestCodeResult> {
  const id = isRequestId(input.requestId) ? input.requestId : newRequestId()
  const existing = await kvGet<DeviceRequest>(requestKey(id))
  if (alive(existing, now) && existing.role === input.role && now.getTime() - Date.parse(existing.sentAt) < DEVICE_RESEND_SECONDS * 1000) {
    return { ok: true, id, pushed: existing.pushed, expiresAt: existing.expiresAt, again: true }
  }
  const pending = await pendingRequests(now)
  if (pending.filter((p) => p.id !== id).length >= DEVICE_MAX_PENDING) return { ok: false, error: 'busy' }

  const code = newDeviceCode()
  const record: DeviceRequest = {
    id,
    role: input.role,
    hash: deviceCodeHash(id, code),
    createdAt: now.toISOString(),
    sentAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + DEVICE_CODE_MINUTES * 60_000).toISOString(),
    tries: 0,
    ip: shownIp(input.ip),
    device: describeDevice(input.userAgent),
    pushed: false,
  }
  await kvSet(requestKey(id), record)

  // 院長の LINE へ（1日の上限まで。残りの通数が少ないときは notifyOwner が送らない）
  let reason: string | undefined
  const log = ((await kvGet<string[]>(PUSH_LOG_KEY).catch(() => null)) ?? []).filter((at) => typeof at === 'string' && now.getTime() - Date.parse(at) < 86_400_000)
  if (log.length >= DEVICE_PUSH_PER_DAY) {
    reason = `今日は、LINE でのお知らせの上限（${DEVICE_PUSH_PER_DAY}通）に達しました`
  } else {
    try {
      const sent = await deps.send(deviceCodeText(record, code))
      if (sent.delivered) {
        record.pushed = true
        await kvSet(PUSH_LOG_KEY, [...log, now.toISOString()]).catch(() => undefined)
        await kvSet(requestKey(id), record)
      } else {
        reason = sent.reason ?? 'LINE で送れませんでした'
      }
    } catch (error) {
      reason = error instanceof Error ? error.message : 'LINE で送れませんでした'
    }
  }
  return { ok: true, id, pushed: record.pushed, reason, expiresAt: record.expiresAt }
}

export type ConfirmCodeResult =
  | { ok: true; token: string; level: MarketingRole }
  | { ok: false; error: 'format' | 'expired' | 'role' | 'locked' | 'wrong' | 'unavailable' | 'paused'; left?: number }

const recentFails = async (now: Date): Promise<string[]> =>
  ((await kvGet<string[]>(FAIL_LOG_KEY).catch(() => null)) ?? []).filter((at) => typeof at === 'string' && now.getTime() - Date.parse(at) < 3_600_000)

/** コードのまちがいを数える。上限に達したら、院長の LINE へ1日1回知らせる */
async function noteFail(now: Date, deps: DeviceDeps): Promise<void> {
  const fails = [...(await recentFails(now)), now.toISOString()]
  await kvSet(FAIL_LOG_KEY, fails.slice(-DEVICE_FAILS_PER_HOUR * 2)).catch(() => undefined)
  if (fails.length < DEVICE_FAILS_PER_HOUR) return
  const day = new Date(now.getTime() + 9 * 3_600_000).toISOString().slice(0, 10)
  const alerted = await kvGet<{ day?: string }>(FAIL_ALERT_KEY).catch(() => null)
  if (alerted?.day === day) return
  await kvSet(FAIL_ALERT_KEY, { day }).catch(() => undefined)
  await deps
    .send(
      [
        '⚠️ 院内アプリ：確認コードのまちがいが続いています',
        '',
        `この1時間に、端末の確認コードが ${fails.length} 回まちがえられました。だれかが、院内アプリのパスワードを知ったうえで、コードを当てようとしているおそれがあります。`,
        '1時間、新しい端末の確認を止めています（確かめ済みの端末は、今までどおり使えます）。',
        '心当たりが無いときは、院内アプリのパスワード（院長・スタッフ・受付）を変えてください。',
      ].join('\n'),
    )
    .catch(() => undefined)
}

/**
 * 確認コードを確かめる。合えば、確かめた端末の印（Cookie に入れる文字）を返す。
 * - 頼んだブラウザ（requestId）のコードだけ・頼んだときと同じ役割のパスワードのときだけ
 * - まちがいは DEVICE_CODE_TRIES 回まで（数えるのは保存先が1回で行う＝同時にたくさん試しても、回数をごまかせない）
 */
export async function confirmDeviceCode(
  input: { requestId?: string | null; code: unknown; role: MarketingRole; ip?: string },
  now = new Date(),
  deps: DeviceDeps = defaultDeps,
): Promise<ConfirmCodeResult> {
  const code = cleanDeviceCode(input.code)
  if (code.length !== 6) return { ok: false, error: 'format' }
  if (!isRequestId(input.requestId)) return { ok: false, error: 'expired' }
  // まちがいが続いているあいだは、どのコードも確かめない（数字の総当たりを止める）
  if ((await recentFails(now)).length >= DEVICE_FAILS_PER_HOUR) return { ok: false, error: 'paused' }
  const key = requestKey(input.requestId)
  const req = await kvGet<DeviceRequest>(key)
  if (!alive(req, now)) {
    if (req) await kvDelete(key).catch(() => undefined)
    return { ok: false, error: 'expired' }
  }
  if (req.role !== input.role) return { ok: false, error: 'role' }
  if (req.tries >= DEVICE_CODE_TRIES) {
    await kvDelete(key).catch(() => undefined)
    return { ok: false, error: 'locked' }
  }
  // 先に「1回試した」と数えてから比べる（書けなかった＝同時にほかの試しが数えた、なので、この回は比べない）
  let counted: boolean
  try {
    counted = await kvSetIfField(key, { ...req, tries: req.tries + 1 }, 'tries', String(req.tries))
  } catch (error) {
    // 条件つきの書きこみが使えないときは、ふつうに数えてから比べる（数えられないせいで、だれも確かめられなくなるのを避ける）
    console.warn('[device] 条件つきの書きこみが使えないので、ふつうに数えます:', error instanceof Error ? error.message : error)
    await kvSet(key, { ...req, tries: req.tries + 1 })
    counted = true
  }
  const left = Math.max(0, DEVICE_CODE_TRIES - (req.tries + 1))
  if (!counted) return { ok: false, error: 'wrong', left }
  if (!sameHash(req.hash, deviceCodeHash(req.id, code))) {
    await noteFail(now, deps)
    if (left === 0) await kvDelete(key).catch(() => undefined)
    return left === 0 ? { ok: false, error: 'locked' } : { ok: false, error: 'wrong', left }
  }
  const token = signDeviceToken(req.role, now)
  if (!token) return { ok: false, error: 'unavailable' }
  await kvDelete(key).catch(() => undefined)
  await noteVerifiedDevice({ id: token.split('.')[2], level: req.role, at: now.toISOString(), device: req.device, ip: shownIp(input.ip ?? req.ip) }).catch(() => undefined)
  return { ok: true, token, level: req.role }
}

async function noteVerifiedDevice(device: VerifiedDevice): Promise<void> {
  const list = (await kvGet<VerifiedDevice[]>(DEVICES_KEY)) ?? []
  await kvSet(DEVICES_KEY, [device, ...(Array.isArray(list) ? list : [])].slice(0, DEVICE_KEEP))
}

/** 確かめた端末の控え（新しい順。院長が見るため。30日を過ぎたものは出さない） */
export async function listVerifiedDevices(now = new Date()): Promise<VerifiedDevice[]> {
  const list = (await kvGet<VerifiedDevice[]>(DEVICES_KEY)) ?? []
  return (Array.isArray(list) ? list : []).filter((d) => d && typeof d.at === 'string' && now.getTime() - Date.parse(d.at) < 30 * 86_400_000)
}

/**
 * 院長が公式LINE に「端末確認」と送ったときの返事（返信なので、通数に数えない）。
 * 確認待ちの端末ごとに、新しいコードを作って返す（前のコードは使えなくなる。保存しているのは指紋だけなので、前のコードは出せない）
 */
export async function ownerPendingReply(now = new Date()): Promise<string> {
  const pending = await pendingRequests(now)
  if (pending.length === 0) {
    return ['🔐 端末の確認', '', '確認待ちの端末はありません。', '端末の画面で「確認コードを送る」を押してから、もう一度「端末確認」と送ってください。'].join('\n')
  }
  const blocks: string[] = []
  for (const req of pending) {
    const code = newDeviceCode()
    const next: DeviceRequest = { ...req, hash: deviceCodeHash(req.id, code), tries: 0, expiresAt: new Date(now.getTime() + DEVICE_CODE_MINUTES * 60_000).toISOString() }
    await kvSet(requestKey(req.id), next)
    blocks.push([`【${ROLE_NAME[req.role]}】のパスワード`, `確認コード：${code}`, `端末：${req.device}`, `IPアドレス：${shownIp(req.ip)}`, `時刻：${jstLabel(new Date(req.createdAt))}`].join('\n'))
  }
  return [
    `🔐 端末の確認（確認待ち ${pending.length}台）`,
    '',
    blocks.join('\n\n'),
    '',
    `コードは${DEVICE_CODE_MINUTES}分間だけ使えます（前に届いたコードは使えなくなりました）。`,
    '心当たりの無い端末には、コードを伝えないでください。',
  ].join('\n')
}
