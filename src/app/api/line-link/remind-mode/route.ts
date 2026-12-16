/**
 * 前日のお知らせ（LINE）の設定（動かす／テスト／止める）と、いま LINE のお知らせが送れているかを返す（院内。Basic 認証の内側）
 * 「今日」の画面の「お知らせが届かない方」（ReminderReachPanel）が、LINE 連携の方に届くかを決めるのに使う（2026-11-20）。
 * delivery … 通数切れ・明日の分が1件も届いていない、を画面の上に出す（2026-12-15。院長の LINE に届かなくても見えるように）。
 * 返すのは数と決まった文だけ（お名前・宛先は入らない）。設定を変えるのは 集客 → 自動化設定（/api/marketing/automation。院長だけ）
 */
import { NextResponse } from 'next/server'
import { getRule } from '@/lib/marketing/automation-store-server'
import { lineDeliveryStatus } from '@/lib/marketing/line-reservation-server'

export const dynamic = 'force-dynamic'

export async function GET() {
  const [mode, delivery] = await Promise.all([
    getRule('reservation_remind')
      .then((rule) => rule.mode as string)
      .catch(() => 'unknown'),
    lineDeliveryStatus().catch(() => ({ problem: null })),
  ])
  return NextResponse.json({ ok: true, mode, delivery: delivery.problem })
}
