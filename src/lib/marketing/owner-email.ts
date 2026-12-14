/**
 * 院長へのお知らせをメールで送る（サーバー専用）
 *
 * 2026-11-30 院長「院長あての自動通知をメールへ移して通数を空ける」。DECISIONS.md。
 * 公式LINE の無料の通数（月200通）は、予約の確定・前日のお知らせに使いたいので、
 * 院長あてのお知らせ（毎晩の売上のまとめ・週の数字・見張りの知らせなど）はメールへ移す。
 *
 * 使うのは Resend（https://resend.com）の HTTP の API だけ（部品は増やさない）。
 * Vercel の環境変数に
 *   RESEND_API_KEY … Resend のキー
 *   OWNER_EMAIL    … 院長のメールアドレス（届け先）
 *   OWNER_EMAIL_FROM … 差出人（省くと Resend の onboarding@resend.dev。この差出人のときは、
 *                      Resend に登録したご自分のアドレスにしか届かないので、院長あてだけに使う）
 * を入れると有効になる。入れていなければ、今までどおり LINE へ送る（owner-notify.ts）。
 * 患者さんへは、このしくみでは送らない。
 */
const DEFAULT_FROM = 'ゆうき整骨院 院内アプリ <onboarding@resend.dev>'

export interface OwnerEmailResult {
  delivered: boolean
  reason?: string
}

/** メールで院長へ送れる設定になっているか */
export const ownerEmailConfigured = (): boolean => Boolean(process.env.RESEND_API_KEY && process.env.OWNER_EMAIL)

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text)

/** 件名は本文の1行目（絵文字・記号は残す。長い行は切る） */
export function ownerEmailSubject(text: string): string {
  const first = String(text ?? '')
    .split('\n')
    .map((l) => l.trim())
    .find((l) => l.length > 0)
  return clip(first || '院内アプリからのお知らせ', 78)
}

/** 院長へメールを送る（本文は、ふだん LINE へ送っている文そのまま） */
export async function sendOwnerEmail(text: string, subject?: string): Promise<OwnerEmailResult> {
  const key = process.env.RESEND_API_KEY
  const to = process.env.OWNER_EMAIL
  if (!key || !to) return { delivered: false, reason: '院長のメール（RESEND_API_KEY・OWNER_EMAIL）が未設定です' }
  const body = String(text ?? '').trim()
  if (!body) return { delivered: false, reason: '本文がありません' }
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({
        from: process.env.OWNER_EMAIL_FROM || DEFAULT_FROM,
        to: [to],
        subject: subject ?? ownerEmailSubject(body),
        text: clip(body, 40_000),
      }),
      signal: AbortSignal.timeout(10_000),
    })
    if (res.ok) return { delivered: true }
    const data = (await res.json().catch(() => ({}))) as { message?: string }
    return { delivered: false, reason: data.message ?? `HTTP ${res.status}` }
  } catch (error) {
    return { delivered: false, reason: error instanceof Error ? error.message : '不明なエラー' }
  }
}
