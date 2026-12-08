/** 予約投稿ジョブAPI: 作成・一覧 */
import { NextRequest, NextResponse } from 'next/server'
import { z } from 'zod'
import { createJob, listJobs } from '@/lib/marketing/jobs-store-server'
import { CHANNEL_LABELS, type Channel } from '@/lib/marketing/types'
import { requireAdmin } from '@/lib/marketing/auth'
import { readRunBeat } from '@/lib/marketing/run-beat-server'

const CreateSchema = z.object({
  projectId: z.string().min(1),
  variantId: z.string().min(1),
  channel: z.string(),
  theme: z.string(),
  content: z.record(z.string(), z.unknown()),
  scheduledAt: z.string().min(10),
})

export async function GET() {
  // beat … 定期実行がいつ・どこから動いたか（時刻だけ。画面の「15分ごとの自動実行」の一言に使う。読めなくても一覧は返す）
  const [jobs, beat] = await Promise.all([listJobs(), readRunBeat().catch(() => null)])
  return NextResponse.json({ ok: true, jobs, beat })
}

export async function POST(request: NextRequest) {
  // 予約投稿の作成＝公開の予約・承認。管理者（院長）のみ許可。
  const denied = requireAdmin(request)
  if (denied) return denied
  try {
    const input = CreateSchema.parse(await request.json())
    if (!(input.channel in CHANNEL_LABELS)) throw new Error('bad channel')
    const { job, duplicated } = await createJob({
      idempotencyKey: `${input.variantId}`,
      projectId: input.projectId,
      variantId: input.variantId,
      channel: input.channel as Channel,
      theme: input.theme,
      content: input.content as never,
      scheduledAt: input.scheduledAt,
    })
    return NextResponse.json({ ok: true, job, duplicated })
  } catch {
    return NextResponse.json({ error: 'ジョブ作成の入力が不正です' }, { status: 400 })
  }
}
