/**
 * 公式LINE の通数のやりくり（純粋な関数。画面・サーバー・テストから読む）
 *
 * 2026-11-30 院長「期間が空いた方へのlineが送れませんでした」。
 * 調べたところ、LINE が「You have reached your monthly limit.」を返していた＝その月の通数を使い切っていた。
 * 無料のコミュニケーションプランは月200通で、超えるとその月はもう送れない（月初に戻る）。
 *
 * 数に入るのは「こちらから送る」もの（Messaging API の push・一斉配信など）。
 * 患者さんの問いかけへの返事（reply）、LINE 公式アカウントの「チャット」画面から人が送る分は数に入らない。
 *
 * そこで、
 * - 残りが少なくなったら、急ぎでないもの（ご様子うかがい・院長あてのお知らせ）を先に止め、
 *   予約の確定・前日のお知らせ（患者さんとの約束に関わるもの）のために通数を残す
 * - 8割をこえたら、月に1回だけ院長へ知らせる
 * サーバーは lib/marketing/line-budget-server.ts
 */

/** 送るものの種類。essential＝予約の約束に関わるので最後まで残す */
export type LineSendKind = 'reservation' | 'reminder' | 'visit-plan' | 'followup' | 'owner' | 'other'

export const LINE_ESSENTIAL_KINDS: readonly LineSendKind[] = ['reservation', 'reminder', 'visit-plan']

/** 予約の確定・前日のお知らせのために残しておく通数（これを割ったら、急ぎでないものは送らない） */
export const LINE_RESERVE_FOR_ESSENTIAL = 30

/** 月の通数の、この割合をこえたら院長へ知らせる */
export const LINE_WARN_RATIO = 0.8

export const LINE_SEND_KIND_TEXT: Record<LineSendKind, string> = {
  reservation: '予約の確定のお知らせ',
  reminder: '前日のお知らせ',
  'visit-plan': '来院予定のお知らせ',
  followup: 'ご来院が空いている方へのご連絡',
  owner: '院長へのお知らせ',
  other: 'そのほかのお知らせ',
}

export const isEssentialLineKind = (kind: LineSendKind): boolean => LINE_ESSENTIAL_KINDS.includes(kind)

export interface LineBudget {
  /** 月の上限（通）。上限なし・わからないときは null */
  limit: number | null
  /** 今月すでに送った数（通）。わからないときは null */
  used: number | null
}

export interface LineBudgetDecision {
  allow: boolean
  /** あと何通送れるか（わからないときは null） */
  remaining: number | null
  /** 送らないときの理由（院長に見せる文） */
  reason?: string
}

/**
 * いま、この種類を送ってよいか。
 * 上限がわからないときは止めない（LINE から数を取れないだけで送れることがあるため）。
 */
export function lineBudgetDecision(budget: LineBudget, kind: LineSendKind, reserve = LINE_RESERVE_FOR_ESSENTIAL): LineBudgetDecision {
  const { limit, used } = budget
  if (limit === null || used === null || !Number.isFinite(limit) || !Number.isFinite(used)) return { allow: true, remaining: null }
  const remaining = Math.max(0, limit - used)
  if (remaining <= 0) {
    return { allow: false, remaining, reason: `今月の公式LINE の通数（${limit}通）を使い切りました。来月1日に戻ります。` }
  }
  if (isEssentialLineKind(kind)) return { allow: true, remaining }
  if (remaining <= reserve) {
    return {
      allow: false,
      remaining,
      reason: `今月の公式LINE の残りが ${remaining}通です。予約の確定・前日のお知らせのために残すので、${LINE_SEND_KIND_TEXT[kind]}は送りません。`,
    }
  }
  return { allow: true, remaining }
}

/** 8割をこえたか（月に1回の知らせに使う） */
export function lineQuotaOverWarn(budget: LineBudget, ratio = LINE_WARN_RATIO): boolean {
  const { limit, used } = budget
  if (limit === null || used === null || limit <= 0) return false
  return used / limit >= ratio
}

/** 「2026-11」の形（日本時間の月。月に1回だけ知らせるための印） */
export const lineQuotaMonth = (at: Date = new Date()): string => new Date(at.getTime() + 9 * 3_600_000).toISOString().slice(0, 7)

/** 院長へ送る「残り少なくなりました」の文 */
export function lineQuotaWarnText(budget: LineBudget, reserve = LINE_RESERVE_FOR_ESSENTIAL): string {
  const limit = budget.limit ?? 0
  const used = budget.used ?? 0
  const remaining = Math.max(0, limit - used)
  const lines = [
    `📮 公式LINE の今月の通数が残り ${remaining}通です（${used} / ${limit}通）。`,
    '',
    '使い切ると、予約の確定・前日のお知らせもお送りできなくなります。',
    `残りが ${reserve}通を切ると、ご様子うかがいと院長あてのお知らせは自動で止め、予約のお知らせのために通数を残します。`,
    '',
    '通数を使わない送り方：',
    '・公式LINE の「チャット」画面から人が送る（何通でも無料）',
    '・患者さんの問いかけへの返事（予約確認など）は、もともと数に入りません',
    '',
    '足りないときは、LINE 公式アカウントの管理画面でプランをご確認ください（月初に通数は戻ります）。',
  ]
  return lines.join('\n')
}
