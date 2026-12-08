/**
 * 時刻のきた投稿ジョブを出す（サーバー専用）
 *
 * 定期実行の2つの入口から使う：
 * - /api/marketing/jobs/run/due … 15分ごと（Vercel のスケジュール）。時刻のきた投稿だけを出す、軽い実行
 * - /api/marketing/jobs/run     … 1時間ごとの見回り（投稿に加えて、予定づくり・お知らせ・見張りなど全部）
 *
 * - 15分ごとの実行が読むのは、まだ出していない（pending）ジョブだけ（findDueJobs）。
 *   見回りは、今までどおり全部を読んでから選ぶ（dueJobs。しぼる問い合わせに取りこぼしがあっても、見回りが拾う）
 * - 1件ずつ、pending → processing に移せたものだけを出す（claimJob。実行が重なっても、同じ投稿を出すのは片方だけ）
 */
import { dueJobs, findDueJobs, type PublishJob } from './jobs-store-server'
import { runOneJob } from './job-runner'

export interface DueJobsResult {
  results: Array<{ id: string; channel: string; outcome: string }>
  /** 手で投稿してもらうもの（呼んだ側が、院長のLINEへ本文を届ける） */
  manual: PublishJob[]
  /** まだ出していないジョブだけを、保存先の側でしぼって読めたか */
  narrowed: boolean
}

/**
 * read … 'pending'＝まだ出していないジョブだけを読む（15分ごとの軽い実行）／'all'＝全部を読んでから選ぶ（見回り。今までの読み方）
 */
export async function runDueJobs(now = new Date(), opts: { read?: 'pending' | 'all' } = {}): Promise<DueJobsResult> {
  const { jobs, narrowed } = opts.read === 'all' ? { jobs: await dueJobs(now), narrowed: false } : await findDueJobs(now)
  const results: DueJobsResult['results'] = []
  const manual: PublishJob[] = []

  for (const job of jobs) {
    // 1件ずつ実行（pending → processing に移せたものだけ。二重実行を防ぐ）
    const r = await runOneJob(job)
    if (!r.ran) continue
    // キャンセルで空いた枠のストーリー（時間帯の外で、あとで出すことにしたもの・やり直し）は、結果を院長のLINEへ
    if (job.idempotencyKey.startsWith('cancel-story:')) {
      try {
        const { reportCancelStory } = await import('./cancel-story-server')
        await reportCancelStory(job, r)
      } catch (error) {
        console.error('キャンセルのストーリーのお知らせに失敗:', error instanceof Error ? error.message : error)
      }
    }
    // 今日の空き：Google は前の投稿を消して最新の1本だけ残す／出せなかったときだけ院長のLINEへ
    if (job.idempotencyKey.startsWith('daily-openings:')) {
      try {
        const { afterDailyOpeningsJob } = await import('./daily-openings-server')
        await afterDailyOpeningsJob(job, r)
      } catch (error) {
        console.error('今日の空きのあと片付けに失敗:', error instanceof Error ? error.message : error)
      }
    }
    // 求人ストーリー：出せなかったときだけ院長のLINEへ
    if (job.idempotencyKey.startsWith('recruit-story:')) {
      try {
        const { afterRecruitStoryJob } = await import('./recruit-story-server')
        await afterRecruitStoryJob(job, r)
      } catch (error) {
        console.error('求人ストーリーのあと片付けに失敗:', error instanceof Error ? error.message : error)
      }
    }
    if (r.outcome === 'action_required' && r.job && !job.idempotencyKey.startsWith('daily-openings:')) manual.push(r.job)
    results.push({ id: job.id, channel: job.channel, outcome: r.outcome })
  }
  return { results, manual, narrowed }
}
