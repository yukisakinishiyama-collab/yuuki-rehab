/**
 * ジョブ実行エンドポイント（指示書13章）
 *
 * - 1時間ごとの「見回り」。Vercel Cron（vercel.json の crons。日本時間6〜21時は1時間ごと）と GitHub Actions（15分ごとの設定だが、実際は1日2回ほど）から呼ばれる。
 *   Vercel の Cron は、予定の時刻から1時間ほどの幅でずれることがある（2026-11-13：18:00 の投稿が 18:34 に出た）
 * - 時刻のきた投稿は、15分ごとの軽い実行（/api/marketing/jobs/run/due。Vercel のスケジュール）が先に出す（2026-12-09。DECISIONS.md）。
 *   ここは、その取りこぼしの受け皿と、予定づくり・お知らせ・見張りを受けもつ。15分ごとの実行が止まっても、今までどおりここが投稿を出す
 * - 管理画面の「今すぐ実行」からも呼べる（管理者のBasic認証で許可）
 * - CRON_SECRET 設定時は Authorization: Bearer で保護
 * - 自動投稿（autopilot）のジョブが手動対応になったら、本文と「投稿した」ボタンを院長のLINEへ送る
 * - LINE連携の方への前日のお知らせ（日本時間10〜20時。明日の予約の控えの分。送り済みはすぐ終わる）
 * - 見張り：10時を過ぎても、予約システムの毎朝の依頼（前日のお知らせ）が届いていなければ、院長のLINEへ1日1回（2026-11-25）
 * - 見張り：公式LINE の月の通数が8割をこえたら、その月に1回だけ院長へ（2026-11-30。line-budget-server.ts）
 * - 経営方針の自動の提案：毎週月曜の朝、候補を施策の形に整えて院長の LINE へ承認のお願い（2026-12-18。strategy-actions-server.ts）
 * - YouTube・TikTok の動画：Buffer に渡した投稿が出たかを確かめる／前日に見本と「承認して投稿」ボタンを院長のLINEへ
 * - Google の投稿：Google の審査で拒否されていないかを確かめ、拒否なら「公開失敗」にして院長のLINEへ（gbp-posts-server.ts）
 * - 今日の空き（毎日 8:00・13:00 など）：その日の投稿ジョブを作る（daily-openings-server.ts）。
 *   予定は朝の見回りが作り、時刻になったら15分ごとの実行が出す（15分ごとの実行が止まっているときは、1時間ほど遅れて出ることがある。2時間を過ぎたら出さない）
 */
import { NextRequest, NextResponse } from 'next/server'
import { refreshInstagramTokenIfNeeded } from '@/lib/marketing/instagram-token'
import { cronOrAdmin } from '@/lib/marketing/auth'
import { nudgeManualPosts } from '@/lib/marketing/autopilot-server'
import { runDueJobs } from '@/lib/marketing/due-jobs-server'
import { beatSummary, runSourceOf } from '@/lib/marketing/run-beat'
import { noteRun, readRunBeat } from '@/lib/marketing/run-beat-server'

export const maxDuration = 300

async function run(request: NextRequest) {
  const startedAt = Date.now()
  const by = runSourceOf(request.headers)
  // IGトークンの定期延長（60日期限対策）。失敗してもジョブ処理は続行する
  await refreshInstagramTokenIfNeeded()

  // 今日の空き（毎日）：その日の分の予定を作る（同じ印は1回だけ。時刻になっていれば、すぐ下でそのまま出る）
  let dailyOpenings: unknown = null
  try {
    const { scheduleDailyOpenings } = await import('@/lib/marketing/daily-openings-server')
    dailyOpenings = await scheduleDailyOpenings()
  } catch (error) {
    console.error('今日の空きの予定づくりに失敗:', error instanceof Error ? error.message : error)
  }

  // 求人ストーリー（毎日 9:00・14:00・19:00 など）：その日の分の予定を作る（同じ印は1回だけ）
  let recruitStory: unknown = null
  try {
    const { scheduleRecruitStories } = await import('@/lib/marketing/recruit-story-server')
    recruitStory = await scheduleRecruitStories()
  } catch (error) {
    console.error('求人ストーリーの予定づくりに失敗:', error instanceof Error ? error.message : error)
  }

  // 時刻のきた投稿ジョブを出す（15分ごとの軽い実行 /api/marketing/jobs/run/due と同じ処理。重なっても、出すのは片方だけ）
  // （見回りは、今までどおり全部のジョブを読んでから選ぶ。15分ごとの実行の取りこぼしの受け皿なので、読み方を別にしておく）
  const { results, manual } = await runDueJobs(new Date(), { read: 'all' })

  // YouTube・TikTok の動画：Buffer に渡した投稿が出たかを確かめる。出せなかったものは手で投稿できるよう、LINEへ届ける
  let buffer: unknown = null
  try {
    const { checkBufferPromoPosts } = await import('@/lib/marketing/promo-video-server')
    const checked = await checkBufferPromoPosts()
    manual.push(...checked.failed)
    buffer = { checked: checked.checked, sent: checked.sent, failed: checked.failed.length }
  } catch (error) {
    console.error('Bufferの投稿の確認に失敗:', error instanceof Error ? error.message : error)
  }

  // Google の投稿：受け取ってもらえても、あとで Google の審査で拒否されることがある。結果を確かめ、拒否は院長のLINEへ
  let google: unknown = null
  try {
    const { checkGooglePosts, notifyGoogleRejections } = await import('@/lib/marketing/gbp-posts-server')
    const checked = await checkGooglePosts()
    const notified = await notifyGoogleRejections(checked)
    google = { checked: checked.checked, live: checked.live, rejected: checked.rejected.length, outside: checked.outside.length, notified }
  } catch (error) {
    console.error('Googleの投稿の確認に失敗:', error instanceof Error ? error.message : error)
  }

  // 手動で投稿する媒体は、院長のLINEへ本文を届ける（失敗してもジョブ処理の結果は返す）
  let nudged = 0
  if (manual.length > 0) {
    try {
      nudged = await nudgeManualPosts(manual)
    } catch (error) {
      console.error('手動投稿のお知らせに失敗:', error instanceof Error ? error.message : error)
    }
  }

  // LINE連携の方への前日のお知らせ（2026-11-05 院長の依頼。時間外・送り済みはすぐ終わる）
  // 動画の見本づくり（時間がかかる）より先に行う
  let lineReminders: unknown = null
  try {
    const { runLineReminders } = await import('@/lib/marketing/line-reservation-server')
    lineReminders = await runLineReminders()
  } catch (error) {
    console.error('前日のお知らせに失敗:', error instanceof Error ? error.message : error)
  }

  // 来院予定（時間を決めない予定）の前日のお知らせ（2026-11-26 院長「時間指定のない予約もlineが入るように」。時間外・送り済みはすぐ終わる）
  let visitPlanReminders: unknown = null
  try {
    const { runVisitPlanReminders } = await import('@/lib/marketing/visit-plan-line-server')
    visitPlanReminders = await runVisitPlanReminders()
  } catch (error) {
    console.error('来院予定の前日のお知らせに失敗:', error instanceof Error ? error.message : error)
  }

  // ご来院が空いている方へのご連絡（院長の LINE で承認した方にだけ。2026-11-26）：
  // 夜に承認した分を朝に送る・毎週（月曜の朝）の候補を院長の LINE へ送る。承認が無い方には送らない
  let followups: unknown = null
  try {
    const { proposeWeeklyFollowups, runFollowupQueue } = await import('@/lib/marketing/followup-approval-server')
    followups = { queue: await runFollowupQueue(), weekly: await proposeWeeklyFollowups() }
  } catch (error) {
    console.error('ご連絡の承認の処理に失敗:', error instanceof Error ? error.message : error)
  }

  // 毎週月曜の朝、院長の LINE へ「今週の集客の数字」（数字だけ・院長だけ。2026-11-30 週次点検で決めた）
  let weeklyNumbers: unknown = null
  try {
    const { sendWeeklyNumbers } = await import('@/lib/marketing/weekly-numbers-server')
    weeklyNumbers = await sendWeeklyNumbers()
  } catch (error) {
    console.error('今週の集客の数字の送信に失敗:', error instanceof Error ? error.message : error)
  }

  // 見張り：予約システムの毎朝の依頼が届いていなければ、院長のLINEへ1日1回（2026-11-25。許可が外れて止まったことに気づけるように）
  let reminderHeartbeat: unknown = null
  try {
    const { watchReminderHeartbeat } = await import('@/lib/marketing/line-reservation-server')
    reminderHeartbeat = await watchReminderHeartbeat()
  } catch (error) {
    console.error('予約システムの見張りに失敗:', error instanceof Error ? error.message : error)
  }

  // 見張り：LINE のお知らせが送れていない（通数切れ・明日の前日のお知らせが1件も届かない）→ 院長へ1日1回（2026-12-15。
  // 12/11〜12/14 に通数切れで前日のお知らせが届かず、だれも気づけなかった。画面＝「今日」にも出す）
  let lineDelivery: unknown = null
  try {
    const { watchLineDelivery } = await import('@/lib/marketing/line-reservation-server')
    lineDelivery = await watchLineDelivery()
  } catch (error) {
    console.error('LINE のお知らせの見張りに失敗:', error instanceof Error ? error.message : error)
  }

  // YouTube・TikTok の動画：投稿の前日に、見本の動画と「承認して投稿」ボタンを院長のLINEへ（見本は1回に1本まで作る）
  let approvals: unknown = null
  try {
    const { requestPromoApprovals } = await import('@/lib/marketing/promo-video-server')
    approvals = await requestPromoApprovals({ deadlineMs: startedAt + 150_000 })
  } catch (error) {
    console.error('動画の承認のお願いに失敗:', error instanceof Error ? error.message : error)
  }

  // AI動画: 作成中のものの片付けだけ行う。自動で作り始めるのは止めている（2026-10-29 院長の指示）。
  // 作るときは動画ストックの「1本作る」ボタンから。再開するときは allowAutoStart を true に戻す
  let aiVideos: unknown = null
  try {
    const { tickAiVideos } = await import('@/lib/marketing/ai-video-server')
    aiVideos = await tickAiVideos({ allowAutoStart: false })
  } catch (error) {
    console.error('AI動画の処理に失敗:', error instanceof Error ? error.message : error)
  }

  // 経営方針の自動の提案（AI の返事を待つことがあるので、ほかの処理のあとに）：毎週月曜の朝、候補を「すぐ始められる施策」に整えて、院長の LINE へ承認のお願い（2026-12-18。
  // 承認したものだけ実行する。患者さんへは何も送らない。止めるときは STRATEGY_ACTIONS=off）
  let strategyActions: unknown = null
  try {
    const { sendWeeklyStrategyProposals } = await import('@/lib/marketing/strategy-actions-server')
    strategyActions = await sendWeeklyStrategyProposals()
  } catch (error) {
    console.error('経営方針の提案に失敗:', error instanceof Error ? error.message : error)
  }

  // 公式LINE の通数の見張り（8割をこえたら、その月に1回だけ院長へ。2026-11-30 院長の依頼。DECISIONS.md）
  let lineQuota: unknown = null
  try {
    const { takeLineQuotaWarning } = await import('@/lib/marketing/line-budget-server')
    const text = await takeLineQuotaWarning()
    if (text) {
      const { notifyOwner } = await import('@/lib/marketing/owner-notify')
      const r = await notifyOwner([text])
      lineQuota = { warned: true, delivered: r.delivered, reason: r.reason }
    } else {
      lineQuota = { warned: false }
    }
  } catch (error) {
    console.error('公式LINE の通数の見張りに失敗:', error instanceof Error ? error.message : error)
  }

  // 動いた記録（いつ・どこから。15分ごとの実行が本当に動いているかを、画面とこの返事で確かめられるように）
  await noteRun('full', by)
  const beat = await readRunBeat().catch(() => null)

  // 二重投稿の守り（条件つきの書きこみ）が、いまの保存先で効いているか。人が呼んだとき・GitHub Actions のときだけ確かめる（毎時の Cron では確かめない）
  // （15分ごとの実行が使う「しぼって読む」と、カルテの控えの「版だけ読む」に使う「欄だけ読む」も、同じときに確かめる）
  let storeCheck: { conditionalWrite: boolean; filteredList: boolean; fieldRead: boolean } | null = null
  if (by === 'external' || by === 'manual') {
    const { kvStoreSelfCheck } = await import('@/lib/marketing/kv-store-server')
    storeCheck = await kvStoreSelfCheck()
  }

  return { ok: true, mode: 'full' as const, by, processed: results.length, results, storeCheck, dailyOpenings, recruitStory, nudged, lineReminders, visitPlanReminders, followups, weeklyNumbers, strategyActions, reminderHeartbeat, lineDelivery, lineQuota, buffer, google, approvals, aiVideos, runs: beat ? beatSummary(beat, new Date()) : null }
}

export async function GET(request: NextRequest) {
  if (!cronOrAdmin(request)) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  return NextResponse.json(await run(request))
}

export async function POST(request: NextRequest) {
  if (!cronOrAdmin(request)) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  return NextResponse.json(await run(request))
}
