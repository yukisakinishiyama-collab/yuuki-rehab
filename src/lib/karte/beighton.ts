// ──────────────────────────────────────────────
// 全身関節弛緩性（Beighton score）の計算と、まとめの文（2026-12-21）
// 項目・区切りの点数・文献は src/data/beighton.ts。記録は SOAP の O（SOAPNote.beighton）
// - 点数＝「該当」の数（9点まで）。「測れなかった」所は点に入れない
// - 目安に届くか：測った日の年齢で、大人 5点・子ども 6点（Juul-Kristensen 2017）。
//   測れなかった所を全部「該当」にしても届かないときだけ「目安未満」、まだ届くかもしれないときは「決められない」
// - 年齢が分からないときは、大人・子どもの両方の区切りで同じ答えになるときだけ決める
// `npx tsx tools/test-beighton.mjs`
// ──────────────────────────────────────────────
import type { BeightonItemKey, BeightonMark, BeightonRecord, SOAPNote } from '@/types/patient'
import { BEIGHTON_ADULT_AGE, BEIGHTON_CUTOFF, BEIGHTON_ITEM_KEYS, BEIGHTON_ITEM_LABELS } from '@/data/beighton'

const MARKS: BeightonMark[] = ['yes', 'no', 'na']
/** ひとことの長さの上限 */
export const BEIGHTON_NOTE_MAX = 200

/** 測り始め（全部「該当しない」から） */
export function emptyBeighton(): BeightonRecord {
  return { v: 1, items: Object.fromEntries(BEIGHTON_ITEM_KEYS.map((k) => [k, 'no'])) as Record<BeightonItemKey, BeightonMark> }
}

/** 押すたびに：該当しない → 該当（1点） → 測れない → 該当しない */
export function nextMark(m: BeightonMark): BeightonMark {
  return m === 'no' ? 'yes' : m === 'yes' ? 'na' : 'no'
}

/** 保存されていた値（ほかの端末から同期してきたもの）を、決まった形にそろえる。形が合わなければ null */
export function normalizeBeighton(raw: unknown): BeightonRecord | null {
  if (!raw || typeof raw !== 'object') return null
  const items = (raw as { items?: unknown }).items
  if (!items || typeof items !== 'object') return null
  const out = emptyBeighton()
  let known = 0
  for (const k of BEIGHTON_ITEM_KEYS) {
    const v = (items as Record<string, unknown>)[k]
    if (typeof v === 'string' && (MARKS as string[]).includes(v)) {
      out.items[k] = v as BeightonMark
      known += 1
    }
  }
  if (known === 0) return null
  const note = (raw as { note?: unknown }).note
  if (typeof note === 'string' && note.trim()) out.note = note.trim().slice(0, BEIGHTON_NOTE_MAX)
  return out
}

/** 保存する形（ひとことは前後の空白を取り、空なら持たない） */
export function beightonForSave(r: BeightonRecord | null | undefined): BeightonRecord | undefined {
  const n = normalizeBeighton(r)
  return n ?? undefined
}

export interface BeightonScore {
  /** 「該当」の数 */
  score: number
  /** 測れなかった所の数 */
  na: number
  /** 「該当」の所（並びは右小指 → … → 前屈） */
  positives: BeightonItemKey[]
  /** 測れなかった所 */
  missing: BeightonItemKey[]
}

export function beightonScore(r: BeightonRecord): BeightonScore {
  const positives = BEIGHTON_ITEM_KEYS.filter((k) => r.items[k] === 'yes')
  const missing = BEIGHTON_ITEM_KEYS.filter((k) => r.items[k] === 'na')
  return { score: positives.length, na: missing.length, positives, missing }
}

/** 生年月日（YYYY-MM-DD）と、その日（YYYY-MM-DD）の満年齢。分からなければ null */
export function ageOn(birthDate: string | undefined, date: string): number | null {
  const b = /^(\d{4})-(\d{2})-(\d{2})$/.exec(birthDate ?? '')
  const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date ?? '')
  if (!b || !d) return null
  let age = Number(d[1]) - Number(b[1])
  if (Number(d[2]) < Number(b[2]) || (Number(d[2]) === Number(b[2]) && Number(d[3]) < Number(b[3]))) age -= 1
  if (age < 0 || age > 120) return null
  return age
}

export type BeightonLevel = 'meets' | 'below' | 'undetermined'
export interface BeightonVerdict {
  level: BeightonLevel
  /** どちらの区切りで見たか（年齢が分からなければ null） */
  group: 'adult' | 'child' | null
  /** 使った区切りの点数（年齢が分からなければ null） */
  cutoff: number | null
  /** 画面に出すひとこと */
  text: string
}

function levelFor(score: number, na: number, cutoff: number): BeightonLevel {
  if (score >= cutoff) return 'meets'
  if (score + na < cutoff) return 'below'
  return 'undetermined'
}

/** 目安に届くか（測った日の年齢で、大人 5点・子ども 6点） */
export function beightonVerdict(r: BeightonRecord, opts: { birthDate?: string; date: string }): BeightonVerdict {
  const { score, na } = beightonScore(r)
  const age = ageOn(opts.birthDate, opts.date)
  if (age !== null) {
    const group = age >= BEIGHTON_ADULT_AGE ? 'adult' : 'child'
    const cutoff = BEIGHTON_CUTOFF[group]
    const level = levelFor(score, na, cutoff)
    const who = group === 'adult' ? '大人' : '子ども'
    const text =
      level === 'meets'
        ? `目安（${who} ${cutoff}点）以上`
        : level === 'below'
          ? `目安（${who} ${cutoff}点）未満`
          : `測れなかった所があり、目安（${who} ${cutoff}点）に届くか決められない`
    return { level, group, cutoff, text }
  }
  // 年齢が分からない：大人・子どもの両方で同じ答えのときだけ決める
  const adult = levelFor(score, na, BEIGHTON_CUTOFF.adult)
  const child = levelFor(score, na, BEIGHTON_CUTOFF.child)
  if (adult === child && adult !== 'undetermined') {
    return {
      level: adult,
      group: null,
      cutoff: null,
      text: adult === 'meets'
        ? `目安（大人 ${BEIGHTON_CUTOFF.adult}点・子ども ${BEIGHTON_CUTOFF.child}点）以上`
        : `目安（大人 ${BEIGHTON_CUTOFF.adult}点・子ども ${BEIGHTON_CUTOFF.child}点）未満`,
    }
  }
  return {
    level: 'undetermined',
    group: null,
    cutoff: null,
    text: `生年月日が分からないため決められない（目安は大人 ${BEIGHTON_CUTOFF.adult}点・子ども ${BEIGHTON_CUTOFF.child}点）`,
  }
}

/** 点数と所のまとめ（例：6/9（右小指・左小指・…）・測れず：右膝）。年齢を使わない（AI相談・紹介状の下書きにも使う） */
export function beightonScoreText(r: BeightonRecord): string {
  const s = beightonScore(r)
  const parts = [`Beighton ${s.score}/9`]
  if (s.positives.length > 0) parts[0] += `（${s.positives.map((k) => BEIGHTON_ITEM_LABELS[k]).join('・')}）`
  if (s.missing.length > 0) parts.push(`測れず：${s.missing.map((k) => BEIGHTON_ITEM_LABELS[k]).join('・')}`)
  return parts.join('　')
}

/** 記録の一覧に出す1行（点数・所・目安・ひとこと） */
export function beightonSummary(r: BeightonRecord, opts: { birthDate?: string; date: string }): string {
  const v = beightonVerdict(r, opts)
  return [beightonScoreText(r), `— ${v.text}`, r.note ? `／${r.note}` : ''].filter(Boolean).join(' ')
}

/** いちばん新しい Beighton の記録（SOAP の日付が新しい順。同じ日は後から書いた方） */
export function latestBeighton(notes: SOAPNote[]): { date: string; record: BeightonRecord } | null {
  const sorted = [...notes].sort((a, b) => b.visitDate.localeCompare(a.visitDate) || b.createdAt.localeCompare(a.createdAt))
  for (const n of sorted) {
    const r = normalizeBeighton(n.beighton)
    if (r) return { date: n.visitDate, record: r }
  }
  return null
}
