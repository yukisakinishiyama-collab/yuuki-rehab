/**
 * 定期実行の「動いた記録」（決まり。画面とサーバーの両方から使う）
 *
 * 2026-12-09：GitHub Actions の「15分ごと」が、実際には1日2回ほどしか動いていなかった（気づく手だてが無かった）。
 * 15分ごとの実行（Vercel のスケジュール）を入れたのに合わせて、いつ・どこから動いたかを残し、
 * 「投稿の予定と結果」の画面に出す。止まっていれば、そのことを出す。
 *
 * 残すのは、時刻と、どこから呼ばれたかだけ（お名前・投稿の中身は入らない）。
 */

/** どこから呼ばれたか：schedule＝Vercel のスケジュール／cron＝Vercel の Cron（1日1回ずつ）／external＝外から（GitHub Actions など）／manual＝院長が画面から */
export type RunSource = 'schedule' | 'cron' | 'external' | 'manual'
/** due＝時刻のきた投稿だけ（15分ごと）／full＝見回り（1時間ごと） */
export type RunKind = 'due' | 'full'

export interface RunBeatEntry {
  at: string
  by: RunSource
}
export type RunBeat = Partial<Record<RunKind, RunBeatEntry[]>>

/** 1種類につき残す数（15分ごと×1日＝68回。1日半ぶん） */
export const BEAT_KEEP = 120
/** 15分ごとの実行が動く時間（日本時間。vercel.json の schedules と同じ：6:00〜22:45） */
export const DUE_FROM_HOUR = 6
export const DUE_TO_HOUR = 23
/** これより長く空いたら「止まっている」（ふつうは長くて30分＝15分おき＋始まりのずれ15分まで） */
export const DUE_STALE_MINUTES = 50

const SOURCE_NAME: Record<RunSource, string> = {
  schedule: 'Vercel のスケジュール',
  cron: 'Vercel の Cron',
  external: 'GitHub Actions など',
  manual: '画面から',
}
export const runSourceName = (by: RunSource): string => SOURCE_NAME[by] ?? String(by)

/** リクエストのヘッダーから、どこから呼ばれたかを見分ける（記録のためだけ。通してよいかは cronOrAdmin が決める） */
export function runSourceOf(headers: { get(name: string): string | null }): RunSource {
  if ((headers.get('ce-type') ?? '').startsWith('com.vercel.schedule') || headers.get('ce-vssschedulename')) return 'schedule'
  if ((headers.get('user-agent') ?? '').startsWith('vercel-cron')) return 'cron'
  if (/^bearer\s/i.test(headers.get('authorization') ?? '')) return 'external'
  return 'manual'
}

const isEntry = (e: unknown): e is RunBeatEntry =>
  !!e && typeof e === 'object' && typeof (e as RunBeatEntry).at === 'string' && typeof (e as RunBeatEntry).by === 'string' && !Number.isNaN(Date.parse((e as RunBeatEntry).at))

/** 保存してあった記録を、読める形だけにする */
export function cleanBeat(raw: unknown): RunBeat {
  const out: RunBeat = {}
  if (!raw || typeof raw !== 'object') return out
  for (const kind of ['due', 'full'] as const) {
    const list = (raw as Record<string, unknown>)[kind]
    if (Array.isArray(list)) out[kind] = list.filter(isEntry).slice(0, BEAT_KEEP)
  }
  return out
}

/** 動いた記録を1つ足す（新しい順。BEAT_KEEP まで） */
export function addBeat(beat: RunBeat, kind: RunKind, by: RunSource, now: Date): RunBeat {
  const clean = cleanBeat(beat)
  return { ...clean, [kind]: [{ at: now.toISOString(), by }, ...(clean[kind] ?? [])].slice(0, BEAT_KEEP) }
}

export interface BeatCount {
  lastAt: string
  lastBy: RunSource
  /** この24時間に動いた回数 */
  count24h: number
  /** そのうち、どこから呼ばれたかごとの回数 */
  by24h: Partial<Record<RunSource, number>>
}

/** 種類ごとの、最後に動いた時刻と、この24時間の回数 */
export function beatSummary(beat: RunBeat, now: Date): Partial<Record<RunKind, BeatCount>> {
  const clean = cleanBeat(beat)
  const since = now.getTime() - 24 * 3_600_000
  const out: Partial<Record<RunKind, BeatCount>> = {}
  for (const kind of ['due', 'full'] as const) {
    const list = clean[kind] ?? []
    if (list.length === 0) continue
    const recent = list.filter((e) => Date.parse(e.at) >= since)
    const by24h: Partial<Record<RunSource, number>> = {}
    for (const e of recent) by24h[e.by] = (by24h[e.by] ?? 0) + 1
    out[kind] = { lastAt: list[0].at, lastBy: list[0].by, count24h: recent.length, by24h }
  }
  return out
}

/** 日本時間の「時・分」 */
function jstClock(date: Date): { hour: number; minute: number; label: string } {
  const j = new Date(date.getTime() + 9 * 3_600_000)
  const hour = j.getUTCHours()
  const minute = j.getUTCMinutes()
  return { hour, minute, label: `${hour}:${String(minute).padStart(2, '0')}` }
}

const agoLabel = (minutes: number): string =>
  minutes < 1 ? 'たったいま' : minutes < 60 ? `${Math.floor(minutes)}分前` : minutes < 48 * 60 ? `${Math.floor(minutes / 60)}時間前` : `${Math.floor(minutes / 1440)}日前`

export interface BeatStatus {
  /** ok＝動いている／warn＝止まっているようだ／unknown＝まだ記録が無い */
  tone: 'ok' | 'warn' | 'unknown'
  text: string
}

/**
 * 画面に出す一言。
 * - 15分ごとの実行が動く時間（日本時間 6〜23時）に、最後の実行から DUE_STALE_MINUTES より長く空いていたら warn
 *   （朝は、動きはじめの 6:00 から数える）
 * - 夜は止まっていてよいので、warn にしない
 */
export function beatStatus(beat: RunBeat, now: Date): BeatStatus {
  const sum = beatSummary(beat, now)
  const due = sum.due
  if (!due) {
    return { tone: 'unknown', text: '15分ごとの自動実行は、まだ動いた記録がありません（入れてすぐは、30分ほどで出ます）。それまでは、1時間ごとの見回りが投稿を出します。' }
  }
  const lastMs = Date.parse(due.lastAt)
  const last = `最後は ${jstClock(new Date(lastMs)).label}（${agoLabel((now.getTime() - lastMs) / 60_000)}）`
  const clock = jstClock(now)
  const running = clock.hour >= DUE_FROM_HOUR && clock.hour < DUE_TO_HOUR
  if (!running) return { tone: 'ok', text: `15分ごとの自動実行：夜（${DUE_TO_HOUR}時〜朝${DUE_FROM_HOUR}時）は休みです。${last}` }
  // 今日の動きはじめ（6:00）からの分数と、最後の実行からの分数の、短いほうで見る
  const sinceStart = (clock.hour - DUE_FROM_HOUR) * 60 + clock.minute
  const idle = Math.min((now.getTime() - lastMs) / 60_000, sinceStart)
  if (idle > DUE_STALE_MINUTES) {
    return {
      tone: 'warn',
      text: `15分ごとの自動実行が止まっているようです（${last}）。時刻のきた投稿は、1時間ごとの見回りが出します（1時間ほど遅れることがあります）。`,
    }
  }
  return { tone: 'ok', text: `15分ごとの自動実行：動いています（${last}・この24時間に${due.count24h}回）` }
}
