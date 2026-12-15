/**
 * 公式LINE のお知らせが、ほんとうに届いているかの見張り（純粋な関数。画面・サーバー・テストから読む）
 *
 * 2026-12-15：12/11〜12/14 の4日間、公式LINE の月の通数（無料の200通）を使い切っていて、
 * 前日のお知らせが LINE では1件も届かなかった。予約システムは毎朝、院内アプリに頼めていた（見張り＝watchReminderHeartbeat の印は付いた）ので、
 * 見張りは鳴らず、院長あての知らせも LINE なので届かず、だれも気づけなかった。院長は 12/14 にライトプラン（月5,000通）にした。
 *
 * そこで、
 * - 毎朝の前日のお知らせ（予約システム → remindLinkedReservations）で、送れた数・送れなかった数・通数切れの数を日ごとに残す
 * - LINE の通数（今月の上限と送った数）か、その日の記録から「送れていない」を見つけたら、
 *   「今日」の画面の「前日のお知らせが届かない方」の上に出し（院長の LINE に届かなくても見える）、院長へも1日1回知らせる
 * サーバーは lib/marketing/line-reservation-server.ts（記録と見張り）、画面は components/clinic/ReminderReachPanel.tsx
 */

/** その日（予約の日）の前日のお知らせの記録。数だけ（お名前・宛先は入らない） */
export interface RemindDayStat {
  /** 予約の日（YYYY-MM-DD）。送ったのはその前の日の朝 */
  date: string
  /** LINE 連携の方だった数（院内アプリから送ろうとした数） */
  linked: number
  /** ご本人の LINE に届いた数（同じお知らせを送り済み＝duplicate も届いたに数える） */
  delivered: number
  /** 送れなかった数（LINE がことわった・つながらない） */
  failed: number
  /** そのうち、LINE が「今月の通数を使い切った」とことわった数 */
  quota: number
  /** 最後に記録した時刻（ISO） */
  at: string
}

export const emptyRemindStat = (date: string, at = new Date().toISOString()): RemindDayStat => ({ date, linked: 0, delivered: 0, failed: 0, quota: 0, at })

/** LINE の返事が「今月の通数を使い切った」か（Messaging API は 429 と「You have reached your monthly limit.」を返す） */
export function isMonthlyLimitError(text: string | null | undefined): boolean {
  return /monthly limit/i.test(String(text ?? ''))
}

/** 1回分（予約システムは10件ずつ頼む）の結果を、その日の記録に足す */
export function addRemindResults(
  stat: RemindDayStat,
  results: ReadonlyArray<{ linked: boolean; delivered: boolean; result?: string; note?: string }>,
  at = new Date().toISOString(),
): RemindDayStat {
  const next = { ...stat, at }
  for (const r of results) {
    if (!r.linked) continue
    next.linked += 1
    if (r.delivered) next.delivered += 1
    else if (r.result === 'error') {
      next.failed += 1
      if (isMonthlyLimitError(r.note)) next.quota += 1
    }
  }
  return next
}

export interface DeliveryProblem {
  kind: 'quota' | 'failed'
  /** 画面の見出し */
  title: string
  /** 画面の本文（院長・スタッフが読む。お名前などは入らない） */
  text: string
}

const md = (ymd: string) => `${Number(ymd.slice(5, 7))}月${Number(ymd.slice(8, 10))}日`

/**
 * いま、LINE のお知らせが送れていないか。
 * budget … 今月の上限と送った数（LINE から。わからないときは null）
 * stat … 明日のご予約の前日のお知らせの記録（今朝の分。まだ無ければ null）
 */
export function lineDeliveryProblem(input: {
  budget: { limit: number | null; used: number | null } | null
  stat: RemindDayStat | null
}): DeliveryProblem | null {
  const { budget, stat } = input
  const quotaOut =
    (budget && budget.limit !== null && budget.used !== null && budget.limit > 0 && budget.used >= budget.limit) || (stat !== null && stat.quota > 0 && stat.delivered === 0)
  if (quotaOut) {
    const limit = budget?.limit
    return {
      kind: 'quota',
      title: '公式LINE の今月の通数を使い切っています',
      text: [
        `予約の確定・前日のお知らせが、LINE で送れていません${limit ? `（今月の上限 ${limit.toLocaleString('ja-JP')}通）` : ''}。`,
        'LINE 公式アカウントの管理画面の「利用と請求」で、プランと通数を確かめてください（通数は毎月1日に戻ります）。',
        'ネット予約でメールアドレスを入れた方には、予約システムからメールで届きます。',
      ].join(''),
    }
  }
  if (stat && stat.failed > 0 && stat.delivered === 0) {
    return {
      kind: 'failed',
      title: `${md(stat.date)}のご予約の前日のお知らせが、LINE で届いていません`,
      text: `LINE 連携の方 ${stat.failed}件に送ろうとして、すべて送れませんでした。集客 → 自動化設定の「動いた記録」で理由を確かめてください。届かなかった方には、お電話で予約日時をお伝えください。`,
    }
  }
  return null
}

/** 院長へ送る知らせの文（メールの設定があればメールで。無ければ LINE で＝通数切れのときは届かないので、画面にも出す） */
export function deliveryAlertText(problem: DeliveryProblem): string {
  return [`⚠️ ${problem.title}`, '', problem.text, '', '院内アプリの「今日」の画面にも出ています。'].join('\n')
}

/** 何日分かの記録の合計（毎週の数字に使う） */
export function sumRemindStats(stats: ReadonlyArray<RemindDayStat | null | undefined>): { linked: number; delivered: number; failed: number; quota: number; days: number } {
  const out = { linked: 0, delivered: 0, failed: 0, quota: 0, days: 0 }
  for (const s of stats) {
    if (!s) continue
    out.days += 1
    out.linked += s.linked
    out.delivered += s.delivered
    out.failed += s.failed
    out.quota += s.quota
  }
  return out
}
