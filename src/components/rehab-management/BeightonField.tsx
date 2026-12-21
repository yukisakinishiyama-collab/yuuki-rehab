'use client'
/**
 * SOAP の「O：客観」の「全身関節弛緩性（Beighton score）」欄（2026-12-21 院長の依頼）
 *
 * - 「測る」を押した日だけ記録する（押さなければ何も残らない・前回の分は引き継がない）
 * - 9か所を押すたびに「−（該当しない）→ ✓（1点）→ 測れず」。点数と目安（測った日の年齢で大人 5点・子ども 6点）をその場で出す
 * - 前回測った日と点数を出す（毎回測り直さなくてよいように）
 * - 項目・文献は src/data/beighton.ts、計算は src/lib/karte/beighton.ts
 * - 院内で院長・スタッフが見る欄。患者さんにお見せする画面ではない
 */
import { useState } from 'react'
import { ChevronDown, ChevronUp, ExternalLink } from 'lucide-react'
import type { BeightonItemKey, BeightonMark, BeightonRecord } from '@/types/patient'
import {
  BEIGHTON_CHECKED_ON, BEIGHTON_ITEM_LABELS, BEIGHTON_MANEUVERS, BEIGHTON_NOTES, BEIGHTON_SOURCES, BEIGHTON_UNVERIFIED,
} from '@/data/beighton'
import { SOURCE_CHECK_LABEL, doiUrl, pubmedUrl } from '@/data/return-programs'
import {
  BEIGHTON_NOTE_MAX, beightonScore, beightonSummary, beightonVerdict, emptyBeighton, nextMark, type BeightonLevel,
} from '@/lib/karte/beighton'
import { FormLabel, Input } from './shared'

interface Props {
  /** null＝今日は測らない */
  value: BeightonRecord | null
  onChange: (v: BeightonRecord | null) => void
  /** 前回測った記録（無ければ null） */
  previous: { date: string; record: BeightonRecord } | null
  /** 目安の区切り（大人・子ども）を決めるため */
  birthDate?: string
  /** 測った日（SOAP の日付） */
  date: string
}

const MARK_VIEW: Record<BeightonMark, { text: string; state: string; cls: string }> = {
  no: { text: '−', state: '該当しない', cls: 'border-slate-200 bg-white text-slate-500 hover:border-teal-300' },
  yes: { text: '✓ 1点', state: '該当（1点）', cls: 'border-teal-700 bg-teal-700 text-white' },
  na: { text: '測れず', state: '測れなかった', cls: 'border-dashed border-slate-300 bg-slate-100 text-slate-600' },
}

const LEVEL_VIEW: Record<BeightonLevel, string> = {
  meets: 'border-amber-200 bg-amber-50 text-amber-900',
  below: 'border-slate-200 bg-slate-50 text-slate-800',
  undetermined: 'border-slate-200 bg-white text-slate-700',
}

export default function BeightonField({ value, onChange, previous, birthDate, date }: Props) {
  const [showGuide, setShowGuide] = useState(false)

  if (!value) {
    return (
      <div className="rounded-xl border border-slate-200 bg-white p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="min-w-0">
            <FormLabel>全身関節弛緩性（Beighton score）</FormLabel>
            <p className="-mt-1 text-xs text-slate-600">
              {previous
                ? <>前回 {previous.date}：{beightonSummary(previous.record, { birthDate, date: previous.date })}</>
                : 'まだ測っていません（測った日だけ記録します）'}
            </p>
          </div>
          <button
            type="button"
            onClick={() => onChange(emptyBeighton())}
            className="shrink-0 rounded-lg border border-teal-700 px-3 py-1.5 text-sm font-bold text-teal-800 hover:bg-teal-50 max-lg:min-h-10"
          >
            {previous ? '測り直す' : '測る'}
          </button>
        </div>
      </div>
    )
  }

  const s = beightonScore(value)
  const verdict = beightonVerdict(value, { birthDate, date })
  const setMark = (k: BeightonItemKey) => onChange({ ...value, items: { ...value.items, [k]: nextMark(value.items[k]) } })

  return (
    <div className="space-y-3 rounded-xl border border-teal-200 bg-white p-3">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <FormLabel>全身関節弛緩性（Beighton score）</FormLabel>
          <p className="-mt-1 text-xs text-slate-600">押すたびに「−（該当しない）→ ✓（1点）→ 測れず」と変わります</p>
        </div>
        <button
          type="button"
          onClick={() => onChange(null)}
          className="shrink-0 rounded-lg px-2.5 py-1 text-xs font-medium text-slate-600 underline hover:text-slate-900 max-lg:min-h-10"
        >
          やめる（記録しない）
        </button>
      </div>

      <table className="w-full table-fixed text-sm">
        <thead>
          <tr className="text-xs text-slate-500">
            <th className="w-auto pb-1 text-left font-medium">何ができたら1点か</th>
            <th className="w-20 pb-1 text-center font-medium sm:w-24">右</th>
            <th className="w-20 pb-1 text-center font-medium sm:w-24">左</th>
          </tr>
        </thead>
        <tbody>
          {BEIGHTON_MANEUVERS.map((m) => (
            <tr key={m.key} className="border-t border-slate-100 align-top">
              <td className="py-2 pr-2">
                <p className="font-medium text-slate-900">{m.short}</p>
                <p className="text-xs text-slate-700">{m.label}</p>
                {showGuide && <p className="mt-0.5 text-xs text-slate-500">{m.how}</p>}
              </td>
              {m.items.length === 1 ? (
                <td colSpan={2} className="py-2 text-center">
                  <MarkButton k={m.items[0]} mark={value.items[m.items[0]]} onPress={setMark} wide />
                </td>
              ) : (
                m.items.map((k) => (
                  <td key={k} className="py-2 text-center">
                    <MarkButton k={k} mark={value.items[k]} onPress={setMark} />
                  </td>
                ))
              )}
            </tr>
          ))}
        </tbody>
      </table>

      <div className={`flex flex-wrap items-baseline gap-x-3 gap-y-1 rounded-lg border px-3 py-2 ${LEVEL_VIEW[verdict.level]}`} aria-live="polite">
        <span className="text-2xl font-bold tabular-nums">{s.score}<span className="text-base font-medium"> / 9</span></span>
        <span className="text-sm font-medium">{verdict.text}</span>
        {s.na > 0 && <span className="text-xs">（測れず {s.na}か所は点に入れていません）</span>}
      </div>

      <Input
        value={value.note ?? ''}
        onChange={(v) => onChange({ ...value, note: v.slice(0, BEIGHTON_NOTE_MAX) })}
        placeholder="ひとこと（任意）例：右膝は術後のため測らず・角度計を使用"
      />

      <button
        type="button"
        onClick={() => setShowGuide(!showGuide)}
        aria-expanded={showGuide}
        className="inline-flex items-center gap-1 text-xs font-medium text-teal-800 underline max-lg:min-h-10"
      >
        {showGuide ? <ChevronUp className="h-3.5 w-3.5" aria-hidden /> : <ChevronDown className="h-3.5 w-3.5" aria-hidden />}
        やり方・見方と文献
      </button>
      {showGuide && <BeightonGuide />}
    </div>
  )
}

function MarkButton({ k, mark, onPress, wide }: { k: BeightonItemKey; mark: BeightonMark; onPress: (k: BeightonItemKey) => void; wide?: boolean }) {
  const view = MARK_VIEW[mark]
  return (
    <button
      type="button"
      onClick={() => onPress(k)}
      aria-label={`${BEIGHTON_ITEM_LABELS[k]}：${view.state}。押すと変わります`}
      className={`min-h-10 rounded-lg border px-2 text-sm font-bold transition-colors ${wide ? 'w-full max-w-[12rem]' : 'w-full max-w-[5.5rem]'} ${view.cls}`}
    >
      {view.text}
    </button>
  )
}

function BeightonGuide() {
  return (
    <div className="space-y-2 rounded-lg bg-slate-50 p-3 text-sm text-slate-800">
      <ul className="list-disc space-y-1 pl-5">
        {BEIGHTON_NOTES.map((t) => <li key={t}>{t}</li>)}
      </ul>
      <div className="space-y-1 rounded-lg bg-slate-100 px-3 py-2">
        <p className="text-xs font-bold text-slate-700">文献で確かめられていないこと（院長が確かめて決める）</p>
        <ul className="list-disc space-y-0.5 pl-5 text-xs text-slate-800">
          {BEIGHTON_UNVERIFIED.map((t) => <li key={t}>{t}</li>)}
        </ul>
      </div>
      <p className="text-xs font-bold text-slate-700">文献（{BEIGHTON_CHECKED_ON} に PubMed で確認）</p>
      <ul className="space-y-2">
        {BEIGHTON_SOURCES.map((s) => (
          <li key={s.doi} className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs">
            <p className="font-bold text-slate-900">
              {s.label}
              <span className="ml-2 rounded-full bg-slate-100 px-2 py-0.5 font-medium text-slate-700">{SOURCE_CHECK_LABEL[s.checked]}</span>
            </p>
            <p className="mt-1 text-slate-800">{s.found}</p>
            <p className="mt-1 flex flex-wrap gap-x-4 gap-y-1">
              {s.pmid && (
                <a href={pubmedUrl(s.pmid)} target="_blank" rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 font-medium text-teal-800 underline max-lg:min-h-10">
                  PubMed {s.pmid}<ExternalLink className="h-3 w-3" aria-hidden />
                </a>
              )}
              <a href={doiUrl(s.doi)} target="_blank" rel="noopener noreferrer"
                className="inline-flex items-center gap-1 break-all font-medium text-teal-800 underline max-lg:min-h-10">
                doi:{s.doi}<ExternalLink className="h-3 w-3" aria-hidden />
              </a>
            </p>
          </li>
        ))}
      </ul>
    </div>
  )
}
