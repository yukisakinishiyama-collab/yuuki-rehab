/**
 * サーバー側の汎用KVストア
 *
 * Supabase設定時は marketing_line_contacts テーブルを key-value 領域として共用する
 * （user_id=キー, data=値。専用テーブルのDDLはダッシュボード操作が必要なため、
 *  既存テーブルへのプレフィックス付きキー保存で運用。将来テーブル分離可能）。
 * 未設定時は .data/marketing-kv.json に保存（ローカル開発）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { createSupabaseServer } from '@/lib/supabase-server'

const TABLE = 'marketing_line_contacts'

/** LINE顧客一覧などがKV行を誤って拾わないための予約プレフィックス */
// mkt: … 集客の自動化設定・動いた記録・監査ログ（automation-store-server.ts）
// linesent: … 「LINEで予約日時を送る」や予約の「確定しました」を LINE で送った記録（api/line-link/reservation・line-reservation-server.ts）
// linersv: … LINE連携の方の予約の控え（前日のお知らせ用。line-reservation-server.ts）
// hpstat: … ホームページの閲覧数・電話タップの日別の件数（hp-stats-server.ts）
// kcdoc: … 署名入りの契約書・同意書の本文（karte/contract-storage-server.ts）
// backup: / backupidx: … 院内アプリの毎月の控えとその一覧（backup/backup-server.ts）
// gbpseo: … Google検索向けの投稿の週ごとの予定と出した順（gbp-seo-server.ts）。gbp:perf … Googleの成果のとっておき
// khand: … 契約書・同意書をパソコンから iPad へ渡して記入してもらうときの受け渡し（1時間だけ。karte/handoff-server.ts）
export const KV_PREFIXES = ['job:', 'analytics:', 'sync:', 'ig:', 'ill:', 'monshin:', 'autopilot:', 'noah:', 'keiei:', 'linelink:', 'linesent:', 'linersv:', 'gbp:', 'mkt:', 'kphoto:', 'hpstat:', 'kcdoc:', 'backup:', 'backupidx:', 'gbpseo:', 'promo:', 'yt:', 'buffer:', 'khand:', 'lqr:', 'omimg:'] as const

function filePath(): string {
  const local = path.join(process.cwd(), '.data')
  try {
    fs.mkdirSync(local, { recursive: true })
    return path.join(local, 'marketing-kv.json')
  } catch {
    return path.join('/tmp', 'marketing-kv.json')
  }
}

function fileLoad(): Record<string, unknown> {
  try {
    return JSON.parse(fs.readFileSync(filePath(), 'utf-8')) as Record<string, unknown>
  } catch {
    return {}
  }
}

function fileSave(db: Record<string, unknown>) {
  fs.writeFileSync(filePath(), JSON.stringify(db))
}

export async function kvGet<T>(key: string): Promise<T | null> {
  const supabase = createSupabaseServer()
  if (supabase) {
    const { data, error } = await supabase.from(TABLE).select('data').eq('user_id', key).maybeSingle()
    if (error) throw new Error(`KV読み込みに失敗 (${key}): ${error.message}`)
    return (data?.data as T) ?? null
  }
  return (fileLoad()[key] as T) ?? null
}

export async function kvSet(key: string, value: unknown): Promise<void> {
  const supabase = createSupabaseServer()
  if (supabase) {
    // エラーを握りつぶすと「保存成功」と嘘をついてデータを失うため、必ず失敗を伝える
    const { error } = await supabase.from(TABLE).upsert({ user_id: key, data: value })
    if (error) throw new Error(`KV保存に失敗 (${key}): ${error.message}`)
    return
  }
  const db = fileLoad()
  db[key] = value
  fileSave(db)
}

export async function kvDelete(key: string): Promise<void> {
  const supabase = createSupabaseServer()
  if (supabase) {
    const { error } = await supabase.from(TABLE).delete().eq('user_id', key)
    if (error) throw new Error(`KV削除に失敗 (${key}): ${error.message}`)
    return
  }
  const db = fileLoad()
  delete db[key]
  fileSave(db)
}

/** プレフィックスに一致する値の一覧 */
export async function kvList<T>(prefix: string): Promise<Array<{ key: string; value: T }>> {
  const supabase = createSupabaseServer()
  if (supabase) {
    const { data, error } = await supabase.from(TABLE).select('user_id, data').like('user_id', `${prefix}%`).limit(2000)
    if (error) throw new Error(`KV一覧の取得に失敗 (${prefix}): ${error.message}`)
    return (data ?? []).map((row) => ({ key: row.user_id as string, value: row.data as T }))
  }
  return Object.entries(fileLoad())
    .filter(([key]) => key.startsWith(prefix))
    .map(([key, value]) => ({ key, value: value as T }))
}

/** 中身の欄の名前（data-><欄>）として、そのまま問い合わせに入れてよい形か */
const FIELD_RE = /^[A-Za-z][A-Za-z0-9_]*$/
function safeField(field: string): string {
  if (!FIELD_RE.test(field)) throw new Error(`KVの欄の名前が不正です (${field})`)
  return field
}

/**
 * プレフィックスに一致する値のうち、中身の <field> が <equals> のものだけの一覧。
 * 保存先（Supabase）の側でしぼるので、全部の行は読まない（15分ごとの定期実行で、投稿ジョブを毎回ぜんぶ読まないため。2026-12-09）
 */
export async function kvListWhere<T>(prefix: string, field: string, equals: string): Promise<Array<{ key: string; value: T }>> {
  const name = safeField(field)
  const supabase = createSupabaseServer()
  if (supabase) {
    const { data, error } = await supabase
      .from(TABLE)
      .select('user_id, data')
      .like('user_id', `${prefix}%`)
      .eq(`data->>${name}`, equals)
      .limit(2000)
    if (error) throw new Error(`KV一覧の取得に失敗 (${prefix} ${name}=${equals}): ${error.message}`)
    return (data ?? []).map((row) => ({ key: row.user_id as string, value: row.data as T }))
  }
  return Object.entries(fileLoad())
    .filter(([key, value]) => {
      if (!key.startsWith(prefix) || !value || typeof value !== 'object') return false
      const now = (value as Record<string, unknown>)[name]
      return now !== undefined && now !== null && String(now) === equals
    })
    .map(([key, value]) => ({ key, value: value as T }))
}

/**
 * いまの中身の <field> が <expected> のときだけ書きかえる。書けたら true。
 * 確かめるのと書くのを保存先が1回で行うので、同時に2つが書こうとしても、書けるのは片方だけ
 * （投稿ジョブを「これから出す」に移すとき＝同じ投稿を2回出さないため。2026-12-09）
 */
export async function kvSetIfField(key: string, value: unknown, field: string, expected: string): Promise<boolean> {
  const name = safeField(field)
  const supabase = createSupabaseServer()
  if (supabase) {
    const { data, error } = await supabase
      .from(TABLE)
      .update({ data: value })
      .eq('user_id', key)
      .eq(`data->>${name}`, expected)
      .select('user_id')
    if (error) throw new Error(`KV保存（条件つき）に失敗 (${key}): ${error.message}`)
    return (data ?? []).length > 0
  }
  const db = fileLoad()
  const current = db[key]
  // 保存先（data->>欄）は文字にして比べるので、手元のファイルでも同じように文字にして比べる（数の欄でも使えるように）
  const now = current && typeof current === 'object' ? (current as Record<string, unknown>)[name] : undefined
  if (now === undefined || now === null || String(now) !== expected) return false
  db[key] = value
  fileSave(db)
  return true
}

/**
 * 条件つきの書きこみ（kvSetIfField）と、しぼって読む（kvListWhere）が、いまの保存先で正しく働くか。
 * - conditionalWrite … 合うときは書ける・合わないときは書けない
 * - filteredList     … 欄の値が合う行だけが返る（合う行を取りこぼさない・合わない行を返さない）
 * 定期実行の返事に出して、本番の保存先でも二重投稿の守りと15分ごとの読み方が効いていることを確かめられるようにする（2026-12-09）
 */
export async function kvStoreSelfCheck(): Promise<{ conditionalWrite: boolean; filteredList: boolean }> {
  const key = 'mkt:cas-probe'
  const out = { conditionalWrite: false, filteredList: false }
  try {
    await kvSet(key, { state: 'a' })
    const first = await kvSetIfField(key, { state: 'b' }, 'state', 'a')
    const second = await kvSetIfField(key, { state: 'c' }, 'state', 'a')
    out.conditionalWrite = first && !second
  } catch (error) {
    console.warn('[kv] 条件つきの書きこみの確かめに失敗:', error instanceof Error ? error.message : error)
  }
  try {
    await kvSet(key, { state: 'b' })
    const hit = await kvListWhere(key, 'state', 'b')
    const miss = await kvListWhere(key, 'state', 'a')
    out.filteredList = hit.length === 1 && hit[0].key === key && miss.length === 0
  } catch (error) {
    console.warn('[kv] しぼって読む問い合わせの確かめに失敗:', error instanceof Error ? error.message : error)
  }
  return out
}
