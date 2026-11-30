/**
 * LINE 公式アカウントの「チャット」画面を開くリンク（サーバー専用）
 *
 * 2026-11-30 院長「この仕組みを無料の通数を使わずにチャットで使えるようにできますか？」。DECISIONS.md。
 * チャット画面から人が送るメッセージは、月の通数に数えない（LINEヤフーの案内）。
 * そこで、院内アプリから「この方のチャット」をすぐ開けるようにする。
 *
 * - チャット画面のアドレスは https://chat.line.biz/<公式アカウントのID>/chat/<その方のLINEのID>
 *   （LINE_CHAT_BASE_URL で差しかえられる。うまく開かないときは、この環境変数で直す）
 * - 公式アカウントの ID は Messaging API の /v2/bot/info から取り、しばらく覚えておく
 * - LINE の宛先（ID）は画面には返さない。開くのはサーバーの転送（/api/marketing/line/followup/chat）だけ
 */
import { kvGet, kvSet } from './kv-store-server'

const BOT_KEY = 'keiei:line-bot-info'
const BOT_CACHE_MS = 24 * 3_600_000

const base = () => (process.env.LINE_CHAT_BASE_URL ?? 'https://chat.line.biz').replace(/\/$/, '')

interface BotInfo {
  /** 公式アカウント自身の LINE の ID（U…） */
  botUserId: string
  at: string
}

/** 公式アカウント自身の ID（チャット画面のアドレスに要る）。取れなければ null */
export async function getBotUserId(now = new Date()): Promise<string | null> {
  const token = process.env.LINE_CHANNEL_ACCESS_TOKEN
  if (!token) return null
  const cached = await kvGet<BotInfo>(BOT_KEY).catch(() => null)
  if (cached?.botUserId && now.getTime() - Date.parse(cached.at) < BOT_CACHE_MS) return cached.botUserId
  try {
    const res = await fetch('https://api.line.me/v2/bot/info', {
      headers: { Authorization: `Bearer ${token}` },
      cache: 'no-store',
      signal: AbortSignal.timeout(8_000),
    })
    if (!res.ok) return cached?.botUserId ?? null
    const data = (await res.json()) as { userId?: string }
    if (!data.userId) return cached?.botUserId ?? null
    await kvSet(BOT_KEY, { botUserId: data.userId, at: now.toISOString() } satisfies BotInfo).catch(() => undefined)
    return data.userId
  } catch {
    return cached?.botUserId ?? null
  }
}

/** その方のチャット画面のアドレス。公式アカウントの ID が取れなければ、チャットの一覧のアドレス */
export async function chatUrlFor(userId: string | null | undefined): Promise<string> {
  const botUserId = await getBotUserId()
  if (!botUserId || !userId) return `${base()}/`
  return `${base()}/${botUserId}/chat/${userId}`
}
