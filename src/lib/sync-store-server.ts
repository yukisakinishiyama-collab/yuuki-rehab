/**
 * カルテのクラウドの控え（KV の sync:clinic）を、サーバーの中から読む・重ねる（サーバー専用）
 *
 * 端末からの同期（/api/sync）と同じ入れ物・同じ重ね方（lib/sync-merge.ts の applyOps）を使う。
 * サーバーが自分でカルテを足すとき（予約が入ったときの自動登録など）も、ここを通す。
 * 重ねたあとは版（updatedAt）が進むので、開いている端末は15秒以内に取り込む。
 *
 * 保存先から読み出す量を小さくする（2026-12-16。DECISIONS.md）：
 * 控えは1つの大きな値（カルテ全部）。端末は15〜60秒ごとに「変わっていないか」を確かめに来るので、
 * そのたびに全部を保存先（Supabase）から読み出していた。2026-12-16 に、読み出しの量が無料の枠をこえて
 * 保存先が止められた（exceed_egress_quota。Supabase からの知らせ：12/13 の朝に 12.28GB・12/16 の朝に 15.45GB＝1日に約1GB。枠は月 5.5GB）。
 * いちばん回数の多い読み出しがここなので、まずここを小さくした
 * （どの読み出しが何GBだったかの内訳は、Supabase の使用量の画面でしか分からない）。
 * - 版だけ読む（readSyncVersion）… 変わっていないかの確認は、版の文字だけを読む
 * - 決めたキーだけ読む（readSyncValues）… 来院予定・カルテの一覧だけが要る処理は、そのキーだけを読む
 * - 覚えておく（このサーバーの中だけ）… 最後に読んだ・書いた控えを覚え、保存先の版が同じなら読み直さない。
 *   使う前にかならず保存先の版と比べるので、古い中身を返すことはない（サーバーが入れかわれば、1回読み直すだけ）
 * - 重ねて書くときは「読んだときの版のままなら書く」（updateSyncRecord）。同じときに2つが書いても、片方の変更が消えない
 * どれも、保存先で使えないとき・うまく働かないときは、今までどおり全部を読む・そのまま書く（悪くても、直す前と同じ）
 */
import { isKvPath, kvGet, kvGetFields, kvSet, kvSetIfField } from '@/lib/marketing/kv-store-server'
import { applyOps, type KeyOp } from '@/lib/sync-merge'

export const SYNC_KEY = 'sync:clinic'

export type SyncRecord = {
  payload: Record<string, string>
  updatedAt: string
}

/** 同じ時刻の書き込みでも版が重ならないように、前の版より必ず後の時刻にする */
export function nextVersion(prev: string | null | undefined, now: Date = new Date()): string {
  if (prev && now.toISOString() <= prev) return new Date(new Date(prev).getTime() + 1).toISOString()
  return now.toISOString()
}

const isRecord = (record: unknown): record is SyncRecord =>
  Boolean(record) && typeof record === 'object' && Boolean((record as SyncRecord).payload) && typeof (record as SyncRecord).payload === 'object'

// ── このサーバーの中だけの覚え（保存先の版と同じときだけ使う） ─────────────
/** 最後に読んだ・書いた控えの全体 */
let remembered: SyncRecord | null = null
/** 最後に読んだ「決めたキーだけ」の値（その版のもの。null＝その版にそのキーは無い） */
let rememberedValues: { version: string; values: Map<string, string | null> } | null = null

/** 保存先から読み出した回数（どの読み方だったか。テストと、動きの確かめ用） */
export const syncReadCounts = { version: 0, values: 0, full: 0 }

/** 覚えを捨てる（テスト用。本番では呼ばない） */
export function forgetSyncMemory(): void {
  remembered = null
  rememberedValues = null
}

/** 返すときは写しを渡す（受け取った側が中身を書きかえても、覚えは変わらない） */
const copyOf = (record: SyncRecord): SyncRecord => ({ payload: { ...record.payload }, updatedAt: record.updatedAt })

/**
 * いまの版だけを読む（カルテの中身は保存先から出さない）。
 * 文字 … いまの版 ／ null … 控えがまだ無い ／ undefined … 分からない（版だけ読むことができない。呼んだ側は全部を読む）
 */
export async function readSyncVersion(): Promise<string | null | undefined> {
  try {
    const row = await kvGetFields(SYNC_KEY, { version: ['updatedAt'] })
    syncReadCounts.version += 1
    if (!row) return null
    // 控えはあるのに版が読めない（版の無い古い形など）ときは「分からない」。全部を読んで確かめてもらう
    return row.version ?? undefined
  } catch (error) {
    console.warn('[sync] 版だけを読めないので、全部を読みます:', error instanceof Error ? error.message : error)
    return undefined
  }
}

/** 保存先から全部を読んで、覚える */
async function readFull(): Promise<SyncRecord | null> {
  const record = await kvGet<SyncRecord>(SYNC_KEY)
  syncReadCounts.full += 1
  if (!isRecord(record)) {
    remembered = null
    return null
  }
  remembered = typeof record.updatedAt === 'string' && record.updatedAt ? record : null
  return record
}

/**
 * 控えの全体。覚えている版が保存先の版と同じなら、保存先からは版だけを読む。
 * opts.version … 呼んだ側がいま読んだ版（readSyncVersion の返事）。渡せば、版をもう一度は読まない
 * opts.fresh   … 覚えを使わずに、かならず保存先から全部を読む
 */
export async function readSyncRecord(opts: { version?: string | null; fresh?: boolean } = {}): Promise<SyncRecord | null> {
  // 版を読んでいるあいだに、ほかの処理が覚えを入れかえることがあるので、先に手元に取っておく
  const mem = remembered
  if (!opts.fresh && mem) {
    const version = 'version' in opts ? opts.version : await readSyncVersion()
    if (typeof version === 'string' && version === mem.updatedAt) return copyOf(mem)
    if (version === null) {
      remembered = null
      return null
    }
  }
  const record = await readFull()
  return record ? copyOf(record) : null
}

/**
 * 控えのうち、決めたキー（pt_visit_plans など）の値だけを読む。カルテ全部は保存先から出さない。
 * exists … 控えがあるか ／ values … あったキーだけ（無いキーは入らない）
 */
export async function readSyncValues<K extends string>(keys: readonly K[]): Promise<{ exists: boolean; values: Partial<Record<K, string>> }> {
  const fromRecord = (record: SyncRecord | null) => {
    const values: Partial<Record<K, string>> = {}
    if (record) for (const key of keys) if (typeof record.payload[key] === 'string') values[key] = record.payload[key]
    return { exists: Boolean(record), values }
  }
  // 道として問い合わせに入れられないキーの名前は、全部を読んで取り出す
  if (keys.length === 0 || keys.length > 30 || !keys.every((key) => isKvPath(['payload', key]))) return fromRecord(await readSyncRecord())

  const version = await readSyncVersion()
  if (version === undefined) return fromRecord(await readSyncRecord({ fresh: true }))
  if (version === null) {
    remembered = null
    return { exists: false, values: {} }
  }
  const mem = remembered
  if (mem && mem.updatedAt === version) return fromRecord(mem)
  if (rememberedValues?.version !== version) rememberedValues = { version, values: new Map() }
  let known = rememberedValues
  if (!keys.every((key) => known.values.has(key))) {
    let row: Record<string, string | null> | null
    try {
      const fields: Record<string, string[]> = { version: ['updatedAt'] }
      keys.forEach((key, i) => {
        fields[`k${i}`] = ['payload', key]
      })
      row = await kvGetFields(SYNC_KEY, fields)
      syncReadCounts.values += 1
    } catch (error) {
      console.warn('[sync] 決めたキーだけを読めないので、全部を読みます:', error instanceof Error ? error.message : error)
      return fromRecord(await readSyncRecord({ fresh: true }))
    }
    if (!row) return { exists: false, values: {} }
    if (!row.version) return fromRecord(await readSyncRecord({ fresh: true }))
    // 読んでいるあいだに版が進んでいたら、新しい版の値として覚えなおす
    if (row.version !== known.version) known = rememberedValues = { version: row.version, values: new Map() }
    keys.forEach((key, i) => known.values.set(key, row[`k${i}`] ?? null))
  }
  const values: Partial<Record<K, string>> = {}
  for (const key of keys) {
    const value = known.values.get(key)
    if (typeof value === 'string') values[key] = value
  }
  // どのキーも無かった：まだそのキーが無いだけなのか、控えの形がおかしい（中身の入れ物が無い）のかは、欄だけでは見分けられない。
  // 全部を読んで確かめる（今までと同じ答えにする。形の正しい控えなら覚えるので、同じ版のあいだは読み直さない）
  if (Object.keys(values).length === 0) return fromRecord(await readSyncRecord({ fresh: true }))
  return { exists: true, values }
}

/**
 * 「読んだときの版のままなら書く」。書けたら true。
 * 書けなかった・エラーになった（届いたかどうか分からない）ときは false。そのまま書きなおさない：
 * エラーのあいだにほかの端末の保存が入っていると、古い中身で上書きして消してしまうため。
 * 呼んだ側（updateSyncRecord）が保存先から読みなおし、新しい中身に重ねてから書く
 */
async function writeIfUnchanged(next: SyncRecord, prevAt: string | null, setIf: typeof kvSetIfField): Promise<boolean> {
  // 控えがまだ無い・版の無い古い形：比べる版が無いので、そのまま書く
  if (!prevAt) {
    await kvSet(SYNC_KEY, next)
    return true
  }
  try {
    return await setIf(SYNC_KEY, next, 'updatedAt', prevAt)
  } catch (error) {
    console.warn('[sync] 条件つきの書きこみがエラーになりました。保存先から読みなおします:', error instanceof Error ? error.message : error)
    return false
  }
}

/**
 * クラウドの今の中身から新しい中身を作って保存する。返すのは新しい版と、重ねる前の版。
 * build … いまの中身（写し）から、新しい中身を作る。同じときにほかの書きこみが入ったら、新しい中身でもう一度呼ばれる
 * - 「読んだときの版のままなら書く」ので、同じときに2つが書いても、あとの方は新しい中身に重ねなおす（片方の変更が消えない）
 * - だれも書いていないのに書けない（条件つきの書きこみが働いていない）ときは、今までどおりそのまま書く（保存を止めない）
 * - setIf … 条件つきの書きこみ（テストで、働かない保存先のふりをさせるために差しかえられる）
 */
export async function updateSyncRecord(
  build: (current: Record<string, string>) => Record<string, string>,
  setIf: typeof kvSetIfField = kvSetIfField,
): Promise<{ updatedAt: string; prevAt: string | null }> {
  let record = await readSyncRecord()
  for (let attempt = 0; ; attempt += 1) {
    const prevAt = record?.updatedAt || null
    const next: SyncRecord = { payload: build(record?.payload ?? {}), updatedAt: nextVersion(prevAt) }
    if (await writeIfUnchanged(next, prevAt, setIf)) {
      remembered = next
      return { updatedAt: next.updatedAt, prevAt }
    }
    // 書けなかった＝読んだあとに、ほかの書きこみが入ったはず（または、条件つきの書きこみがエラーになった）。保存先から読みなおす
    // （保存先そのものに届かないときは、ここで失敗して、端末には「保存できませんでした」が返る）
    const latest = await readSyncRecord({ fresh: true })
    const latestAt = latest?.updatedAt || null
    if (latestAt === prevAt || attempt >= 3) {
      // 版が同じなのに書けない＝条件つきの書きこみが働いていない・使えない／何度やっても重なる：
      // いま読みなおした中身に重ねて、今までどおり書く
      if (latestAt === prevAt) console.warn('[sync] 条件つきの書きこみが働いていないようです。今までどおり書きます')
      const last: SyncRecord = { payload: build(latest?.payload ?? {}), updatedAt: nextVersion(latestAt) }
      await kvSet(SYNC_KEY, last)
      remembered = last
      return { updatedAt: last.updatedAt, prevAt: latestAt }
    }
    record = latest
  }
}

/** クラウドの今の中身に、変更を重ねて保存する。返すのは新しい版と、重ねる前の版 */
export async function applySyncOps(ops: KeyOp[]): Promise<{ updatedAt: string; prevAt: string | null }> {
  return updateSyncRecord((current) => applyOps(current, ops))
}
