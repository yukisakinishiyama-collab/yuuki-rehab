/**
 * 時刻のきた投稿だけを出す、軽い定期実行（15分ごと）
 *
 * - Vercel のスケジュール（vercel.json の schedules。日本時間 6:00〜22:45 の15分ごと。始まりは15分までずれる）から呼ばれる。
 *   2026-12-09：GitHub Actions の「15分ごと」が実際には1日2回ほどしか動かず、Vercel の Cron（無料プランは1日1回ずつ・1時間の幅でずれる）
 *   だけでは、時刻を決めた投稿が1時間ほど遅れていたため（DECISIONS.md）
 * - することは、時刻のきた投稿ジョブを出すことだけ（due-jobs-server.ts）。読むのは「まだ出していないジョブ」だけ。
 *   予定づくり・前日のお知らせ・見張りなどは、今までどおり1時間ごとの見回り（/api/marketing/jobs/run）が行う
 *   （その日の投稿の予定は、朝の見回りが先に作る）
 * - 見回りと重なっても、同じ投稿を出すのは片方だけ（jobs-store-server の claimJob）
 * - CRON_SECRET 設定時は Authorization: Bearer で保護（Vercel が付けて呼ぶ）。院長のパスワードでも呼べる
 * - この通り道は /api/marketing/jobs/run の下なので、proxy.ts ではパスワード無しで通る（上の Bearer で守る）
 */
import { NextRequest, NextResponse } from 'next/server'
import { cronOrAdmin } from '@/lib/marketing/auth'
import { nudgeManualPosts } from '@/lib/marketing/autopilot-server'
import { runDueJobs } from '@/lib/marketing/due-jobs-server'
import { runSourceOf } from '@/lib/marketing/run-beat'
import { noteRun } from '@/lib/marketing/run-beat-server'

export const maxDuration = 300

async function run(request: NextRequest) {
  const by = runSourceOf(request.headers)
  const { results, manual, narrowed } = await runDueJobs()

  // 手動で投稿する媒体は、院長のLINEへ本文を届ける（失敗してもジョブ処理の結果は返す）
  let nudged = 0
  if (manual.length > 0) {
    try {
      nudged = await nudgeManualPosts(manual)
    } catch (error) {
      console.error('手動投稿のお知らせに失敗:', error instanceof Error ? error.message : error)
    }
  }

  await noteRun('due', by)
  return { ok: true, mode: 'due' as const, by, processed: results.length, results, nudged, narrowed }
}

export async function GET(request: NextRequest) {
  if (!cronOrAdmin(request)) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  return NextResponse.json(await run(request))
}

export async function POST(request: NextRequest) {
  if (!cronOrAdmin(request)) return NextResponse.json({ error: 'unauthorized' }, { status: 401 })
  return NextResponse.json(await run(request))
}
