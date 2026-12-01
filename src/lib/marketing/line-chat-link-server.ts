/**
 * LINE 公式アカウントの「チャット」画面（サーバー専用）
 *
 * 2026-11-30 院長「この仕組みを無料の通数を使わずにチャットで使えるようにできますか？」。DECISIONS.md。
 * チャット画面から人が送るメッセージは、月の通数に数えない（LINEヤフーの案内）。
 *
 * 2026-12-01 わかったこと：**チャット画面の ID は、Messaging API の ID とは別物**。
 * 同じ患者さんで、アプリが持つ ID（/v2/bot/profile の userId）と、チャット画面のアドレスの ID が、
 * アカウントの部分も人の部分も一致しなかった（院長の画面で確かめた）。対応表も取れない。
 * そのため「その方のトークを直接開くリンク」は作れない。
 *
 * かわりに、
 * - chatListUrl()      … そのアカウントのチャット一覧を開くアドレス（/account/<ベーシックID>。これは動く）
 * - lineDisplayName()  … その方の「LINE の表示名」を取る（/v2/bot/profile。通数は使わない）
 * を用意し、画面で「表示名をコピー → 一覧の検索欄に貼る」で、その方のトークへたどり着けるようにする。
 * カルテのお名前と LINE の表示名はちがうことが多い（ニックネームなど）ので、表示名が要る。
 */
import { kvGet, kvSet } from './kv-store-server'

const BOT_KEY = 'keiei:line-bot-info'
const NAME_PREFIX = 'linename:'
const BOT_CACHE_MS = 24 * 3_600_000
/** 表示名を覚えておく日数（変わることがあるので長くしすぎない） */
const NAME_CACHE_MS = 7 * 24 * 3_600_000

const base = () => (process.env.LINE_CHAT_BASE_URL ?? 'https://chat.line.biz').replace(/\/$/, '')
const apiBase = () => (process.env.LINE_API_BASE_URL ?? 'https://api.line.me').replace(/\/$/, '')

interface BotInfo {
  /** 公式アカウント自身の LINE の ID（U…。チャット画面では使えない） */
  botUserId: string
  /** ベーシックID（@から始まる。チャット一覧のアドレスに使う） */
  basicId: string
  at: string
}

/** 公式アカウントの情報（ベーシックID など）。取れなければ null */
export async function getBotInfo(now = new Date()): Promise<{ botUserId: string; basicId: string } | null> {
  const token = process.env.LINE_CHANNEL_ACCESS_TOKEN
  if (!token) return null
  const cached = await kvGet<BotInfo>(BOT_KEY).catch(() => null)
  if (cached?.basicId && now.getTime() - Date.parse(cached.at) < BOT_CACHE_MS) return { botUserId: cached.botUserId, basicId: cached.basicId }
  try {
    const res = await fetch(`${apiBase()}/v2/bot/info`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
      signal: AbortSignal.timeout(8_000),
    })
    if (!res.ok) return cached ? { botUserId: cached.botUserId, basicId: cached.basicId } : null
    const data = (await res.json()) as { userId?: string; basicId?: string }
    if (!data.basicId) return cached ? { botUserId: cached.botUserId, basicId: cached.basicId } : null
    const info: BotInfo = { botUserId: data.userId ?? '', basicId: data.basicId, at: now.toISOString() }
    await kvSet(BOT_KEY, info).catch(() => undefined)
    return { botUserId: info.botUserId, basicId: info.basicId }
  } catch {
    return cached ? { botUserId: cached.botUserId, basicId: cached.basicId } : null
  }
}

/** チャット一覧を開くアドレス（そのアカウントの分）。ベーシックIDが取れなければ、チャットの入口 */
export async function chatListUrl(): Promise<string> {
  const info = await getBotInfo()
  return info?.basicId ? `${base()}/account/${info.basicId}` : `${base()}/`
}

/**
 * その方の「LINE の表示名」。チャット一覧の検索欄に貼って探すために使う。
 * 通数は使わない（プロフィールの取得は配信ではない）。取れなければ null。
 * 覚えておくのは、LINE の宛先ではなく連携の印（cacheKey）ごと。
 */
export async function lineDisplayName(userId: string, cacheKey: string, now = new Date()): Promise<string | null> {
  const token = process.env.LINE_CHANNEL_ACCESS_TOKEN
  if (!token || !userId) return null
  const key = `${NAME_PREFIX}${cacheKey}`
  const cached = await kvGet<{ name: string; at: string }>(key).catch(() => null)
  if (cached?.name && now.getTime() - Date.parse(cached.at) < NAME_CACHE_MS) return cached.name
  try {
    const res = await fetch(`${apiBase()}/v2/bot/profile/${encodeURIComponent(userId)}`, {
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
      signal: AbortSignal.timeout(8_000),
    })
    if (!res.ok) return cached?.name ?? null
    const data = (await res.json()) as { displayName?: string }
    const name = String(data.displayName ?? '').trim().slice(0, 60)
    if (!name) return cached?.name ?? null
    await kvSet(key, { name, at: now.toISOString() }).catch(() => undefined)
    return name
  } catch {
    return cached?.name ?? null
  }
}
