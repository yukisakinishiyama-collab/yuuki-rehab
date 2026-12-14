/**
 * 予約投稿ジョブのサーバー側ストア（指示書13章）
 *
 * - idempotency key による重複投稿防止
 * - リトライ（exponential backoff・最大5回）
 * - 全試行履歴の保存
 * 保存先はKVストア（Supabase設定時はPostgres・未設定時はローカルファイル）。
 * サーバーレス環境でもジョブが消えない。
 */
import { kvDelete, kvGet, kvList, kvListWhere, kvSet, kvSetIfField } from './kv-store-server'
import type { Channel, GeneratedContent } from './types'

export type JobStatus = 'pending' | 'processing' | 'published' | 'failed' | 'action_required' | 'cancelled'

export interface JobAttempt {
  at: string
  ok: boolean
  message: string
}

export interface PublishJob {
  id: string
  idempotencyKey: string
  projectId: string
  variantId: string
  channel: Channel
  theme: string
  content: GeneratedContent
  scheduledAt: string // ISO（Asia/Tokyoで入力された日時）
  status: JobStatus
  attempts: JobAttempt[]
  maxAttempts: number
  nextAttemptAt?: string
  publishedUrl?: string
  /** 手動投稿が必要な場合の理由（API未承認・画像未設定など） */
  actionReason?: string
  /** 手動投稿に使うもの（ストーリーの画像のURLなど） */
  manualUrl?: string
  /** 投稿サービス（Buffer）に渡した投稿。実際に出たかは後で確かめる（promo-video-server の checkBufferPromoPosts） */
  external?: {
    service: 'buffer'
    postId: string
    createdAt: string
    /** 出せなかったとき、手で投稿するための動画 */
    videoUrl?: string
    status?: string
    checkedAt?: string
    /** 確かめ終わった（出た・出せなかった・2日たった） */
    done?: boolean
  }
  /**
   * Google へ出した投稿。Google の審査で「拒否」になっていないかを、出したあとで確かめる（gbp-posts-server の checkGooglePosts）。
   * 拒否のときは status を failed にし、actionReason に理由を書く
   */
  google?: {
    /** Google の投稿の名前（accounts/…/locations/…/localPosts/…） */
    name?: string
    /** Google へ送った時刻（出し直したら新しくなる） */
    postedAt?: string
    state?: 'live' | 'rejected' | 'processing' | 'unknown'
    checkedAt?: string
    /** 確かめ終わった（拒否・7日たった） */
    done?: boolean
    /** 拒否を院長のLINEへ知らせた時刻 */
    notifiedAt?: string
    /** アプリが Google から消した時刻（今日の空き：新しい投稿を出したら、前の投稿は消す） */
    deletedAt?: string
  }
  createdAt: string
  updatedAt: string
}

const KEY = (id: string) => `job:${id}`

/** ジョブ作成。同じidempotencyKeyがあれば新規作成せず既存を返す（重複投稿防止） */
export async function createJob(
  input: Omit<PublishJob, 'id' | 'status' | 'attempts' | 'maxAttempts' | 'createdAt' | 'updatedAt'>,
): Promise<{ job: PublishJob; duplicated: boolean }> {
  const jobs = await listJobs()
  const existing = jobs.find((j) => j.idempotencyKey === input.idempotencyKey && j.status !== 'cancelled')
  if (existing) {
    // 日時変更は既存ジョブの更新として扱う
    if (existing.status === 'pending' && existing.scheduledAt !== input.scheduledAt) {
      existing.scheduledAt = input.scheduledAt
      existing.updatedAt = new Date().toISOString()
      await kvSet(KEY(existing.id), existing)
    }
    return { job: existing, duplicated: true }
  }
  const now = new Date().toISOString()
  const job: PublishJob = {
    ...input,
    id: crypto.randomUUID(),
    status: 'pending',
    attempts: [],
    maxAttempts: 5,
    createdAt: now,
    updatedAt: now,
  }
  await kvSet(KEY(job.id), job)
  return { job, duplicated: false }
}

export async function listJobs(): Promise<PublishJob[]> {
  const rows = await kvList<PublishJob>('job:')
  return rows.map((r) => r.value).sort((a, b) => b.scheduledAt.localeCompare(a.scheduledAt))
}

export async function getJob(id: string): Promise<PublishJob | null> {
  return kvGet<PublishJob>(KEY(id))
}

export async function updateJob(id: string, updater: (job: PublishJob) => void): Promise<PublishJob | null> {
  const job = await kvGet<PublishJob>(KEY(id))
  if (!job) return null
  updater(job)
  job.updatedAt = new Date().toISOString()
  await kvSet(KEY(id), job)
  return job
}

export async function deleteJob(id: string): Promise<void> {
  await kvDelete(KEY(id))
}

/**
 * まだ出していない（pending）ジョブだけの一覧。
 * 保存先の側でしぼって読む（narrowed: true）。定期実行は15分ごとに動くので、出し終えたジョブまで毎回ぜんぶ読まない。
 * しぼる問い合わせが使えないときは、今までどおり全部を読んでから選ぶ（narrowed: false。動きは変わらない）
 */
export async function listPendingJobs(): Promise<{ jobs: PublishJob[]; narrowed: boolean }> {
  try {
    const rows = await kvListWhere<PublishJob>('job:', 'status', 'pending')
    return { jobs: rows.map((r) => r.value).sort((a, b) => b.scheduledAt.localeCompare(a.scheduledAt)), narrowed: true }
  } catch (error) {
    console.warn('[jobs] pending だけの問い合わせが使えないので、全部を読みます:', error instanceof Error ? error.message : error)
    return { jobs: (await listJobs()).filter((j) => j.status === 'pending'), narrowed: false }
  }
}

const isDue = (j: PublishJob, local: string, iso: string) =>
  j.status === 'pending' && j.scheduledAt <= local && (!j.nextAttemptAt || j.nextAttemptAt <= iso)

/**
 * 実行対象（予定時刻を過ぎたpending、リトライ待ちはnextAttemptAtも過ぎたもの）と、しぼって読めたか。
 * 15分ごとの軽い実行が使う（まだ出していないジョブだけを読む）
 */
export async function findDueJobs(now = new Date()): Promise<{ jobs: PublishJob[]; narrowed: boolean }> {
  const iso = now.toISOString()
  const local = toLocalIso(now)
  const { jobs, narrowed } = await listPendingJobs()
  return { jobs: jobs.filter((j) => isDue(j, local, iso)), narrowed }
}

/**
 * 実行対象（予定時刻を過ぎたpending、リトライ待ちはnextAttemptAtも過ぎたもの）。全部のジョブを読んでから選ぶ、今までの読み方。
 * 1時間ごとの見回りが使う（しぼる問い合わせに万一の取りこぼしがあっても、見回りは今までどおり拾う）
 */
export async function dueJobs(now = new Date()): Promise<PublishJob[]> {
  const iso = now.toISOString()
  const local = toLocalIso(now)
  return (await listJobs()).filter((j) => isDue(j, local, iso))
}

/**
 * ジョブを「これから出す」（pending → processing）に移す。移せたときだけ、そのジョブを返す。
 * - pending でないもの（ほかの実行が先に取った・もう出した・取り消した）は null
 * - 確かめるのと書くのを保存先が1回で行う（kvSetIfField）。定期実行が重なっても、同じ投稿を出すのは片方だけ
 *   （2026-12-09 まで：読んでから書いていて、しかも先に processing になっていたジョブをもう一度出しうる作りだった）
 * - 条件つきの書きこみが使えない・働いていないときは、読んで pending と確かめてから書く（今までと同じ強さ。投稿は止めない）
 * - setIf … 条件つきの書きこみ（テストで、働かない保存先のふりをさせるために差しかえられる）
 */
export async function claimJob(id: string, setIf: typeof kvSetIfField = kvSetIfField): Promise<PublishJob | null> {
  const job = await kvGet<PublishJob>(KEY(id))
  if (!job || job.status !== 'pending') return null
  const next: PublishJob = { ...job, status: 'processing', updatedAt: new Date().toISOString() }
  try {
    if (await setIf(KEY(id), next, 'status', 'pending')) return next
  } catch (error) {
    console.warn('[jobs] 条件つきの書きこみが使えないので、読んでから書きます:', error instanceof Error ? error.message : error)
    await kvSet(KEY(id), next)
    return next
  }
  // 書けなかった＝ほかの実行が先に取った、のはず。念のため読み直す：
  // だれも触っていない（pending のまま・更新の時刻も同じ）のに書けなかったなら、条件つきの書きこみが働いていない。
  // そのときは今までどおり書いて出す（守りが働かないせいで、投稿が1つも出なくなることを避ける）
  const again = await kvGet<PublishJob>(KEY(id))
  if (again && again.status === 'pending' && again.updatedAt === job.updatedAt) {
    console.warn(`[jobs] 条件つきの書きこみが働いていないようです（${id}）。今までどおり書いて出します`)
    await kvSet(KEY(id), next)
    return next
  }
  return null
}

/** 試行結果を記録し、失敗時はexponential backoffで次回時刻を設定 */
export async function recordAttempt(
  id: string,
  ok: boolean,
  message: string,
  publishedUrl?: string,
): Promise<PublishJob | null> {
  return updateJob(id, (job) => {
    job.attempts.push({ at: new Date().toISOString(), ok, message })
    if (ok) {
      job.status = 'published'
      job.publishedUrl = publishedUrl
      return
    }
    if (job.attempts.length >= job.maxAttempts) {
      job.status = 'failed'
      return
    }
    // 5分 → 10分 → 20分 → 40分
    const delayMinutes = 5 * 2 ** (job.attempts.length - 1)
    job.status = 'pending'
    job.nextAttemptAt = new Date(Date.now() + delayMinutes * 60 * 1000).toISOString()
  })
}

/** 予約日時（datetime-local形式）比較用に現在時刻をローカルISOへ */
function toLocalIso(date: Date): string {
  const offset = 9 * 60 // Asia/Tokyo固定（指示書13章）
  const local = new Date(date.getTime() + offset * 60 * 1000)
  return local.toISOString().slice(0, 16)
}
