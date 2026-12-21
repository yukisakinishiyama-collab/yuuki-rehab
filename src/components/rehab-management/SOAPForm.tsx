'use client'
// ──────────────────────────────────────────────
// SOAPカルテ入力フォーム
// ──────────────────────────────────────────────
import { useEffect, useRef, useState } from 'react'
import { nanoid } from 'nanoid'
import type { SOAPNote, RehabPhase, SOAPSpecialTest, SpecialTestResult, ComplaintEntry, BeightonRecord } from '@/types/patient'
import { PHASE_SHORT_LABELS } from '@/types/patient'
import MultiComplaintInput from './MultiComplaintInput'
import { SPECIAL_TEST_DESCRIPTIONS } from '@/lib/special-test-descriptions'
import { saveSOAPNote, getSOAPNotes, getPatient, savePatient } from '@/lib/patient-store'
import { carryForward, coverSuggestion, latestNote, TREND_LABELS } from '@/lib/karte/followup'
import {
  Card, CardHeader, CardContent, FormLabel, Input, Textarea,
  ToggleSwitch, SaveButton, SectionTitle, NRSInput,
} from './shared'
import BodyMap, { type BodyMarks } from './BodyMap'
import AnatomyMap from './AnatomyMap'
import { SUPPORTED_JOINTS } from './JointDetailMap'
import { jointsFromPainLocations } from '@/lib/anatomy/body-joints'
import { hasAnatomyMarks, type AnatomyMarks } from '@/lib/anatomy/types'
import { DIAGRAM_LAYOUT } from '@/lib/anatomy/layout'
import { TAP_AREA } from '@/components/ui/tap-area'
import VoiceKarteCapture, { type VoiceApplied } from './VoiceKarteCapture'
import { SOAP_SECTION_LABELS, VOICE_SOAP_FIELDS, type SoapSection, type VoiceSoapResult } from '@/lib/voice/soap-fields'
import { applyVoiceChanges, planVoiceSoapChanges, undoVoiceChanges } from '@/lib/voice/merge-soap'
import { ADHERENCE_OPTIONS, ADHERENCE_REASONS, adherenceReviewHints, needsReason } from '@/lib/karte/adherence'
import { applySoapReassessment } from '@/lib/reeval/store'
import { shortDate } from '@/lib/reeval/schedule'
import SoapPhraseField from './SoapPhraseField'
import type { SoapPhraseField as SoapPhraseKey } from '@/data/soap-phrases'
import { regionsForPhrases } from '@/lib/karte/soap-phrases'
import { returnProgramPhrases } from '@/lib/return-programs/store'
import BeightonField from './BeightonField'
import { beightonForSave, latestBeighton } from '@/lib/karte/beighton'

interface Props {
  patientId: string
  onSaved?: () => void
}

interface FormState {
  visitDate: string
  visitKind: 'first' | 'followup'
  trend?: 'better' | 'same' | 'worse'
  complaints: ComplaintEntry[]
  painLocations: string[]
  /** 解剖図で押した部位（関節ごと） */
  jointDetailLocations: Record<string, string[]>
  /** 解剖図に直接描いたマーク（関節ごと） */
  anatomyMarks: Record<string, AnatomyMarks>
  /** 人体図に直接描いたマーク（前面・背面） */
  bodyMarks: BodyMarks
  painToday: number
  changeFromLast: string
  adlDifficulty: string
  homeExerciseAdherence: 'done' | 'partial' | 'not_done' | 'unknown'
  homeExerciseReasons: string[]
  homeExerciseNote: string
  patientConcern: string
  patientGoalToday: string
  romFindings: string
  strengthFindings: string
  specialTestFindings: string
  tenderness: string
  swelling: boolean
  heat: boolean
  gait: string
  singleLegStance: string
  squat: string
  treatmentAreas: string[]
  soapSpecialTests: SOAPSpecialTest[]
  /** 全身関節弛緩性（Beighton score）。null＝この日は測らない（前回の分は引き継がない） */
  beighton: BeightonRecord | null
  therapistObservation: string
  improvements: string
  remainingIssues: string
  priorityIssue: string
  currentPhase: RehabPhase
  visitFrequencyAppropriate: boolean
  exerciseLoadAppropriate: boolean
  physicianReferralNeeded: boolean
  treatmentToday: string
  nextGoal: string
  homeExercise: string
  forbiddenMovements: string
  recommendedFrequency: string
  nextReassessment: string
}

// ── テスト説明モーダル ────────────────────────────────────────
function TestInfoModal({ testName, onClose }: { testName: string; onClose: () => void }) {
  const desc = SPECIAL_TEST_DESCRIPTIONS[testName]
  if (!desc) return null
  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4"
      style={{ backgroundColor: 'rgba(0,0,0,0.45)' }}
      onClick={onClose}
    >
      <div
        className="bg-white rounded-2xl shadow-xl max-w-md w-full p-5 space-y-4"
        onClick={e => e.stopPropagation()}
      >
        {/* ヘッダー */}
        <div className="flex items-start justify-between gap-3">
          <div>
            <h3 className="text-base font-bold text-gray-900">{testName}</h3>
            <p className="text-xs text-teal-700 font-medium mt-0.5">🎯 {desc.target}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="text-gray-500 hover:text-gray-600 text-xl leading-none flex-shrink-0 mt-0.5 max-lg:min-h-10"
          >×</button>
        </div>

        <hr className="border-gray-100" />

        {/* 体位 */}
        <div className="flex gap-2">
          <span className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-blue-100 text-blue-700 text-xs font-bold flex-shrink-0 mt-0.5">位</span>
          <div>
            <p className="text-xs font-semibold text-gray-500 mb-0.5">患者体位</p>
            <p className="text-sm text-gray-800">{desc.position}</p>
          </div>
        </div>

        {/* 実施方法 */}
        <div className="flex gap-2">
          <span className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-teal-100 text-teal-700 text-xs font-bold flex-shrink-0 mt-0.5">法</span>
          <div>
            <p className="text-xs font-semibold text-gray-500 mb-0.5">実施方法</p>
            <p className="text-sm text-gray-800 leading-relaxed">{desc.method}</p>
          </div>
        </div>

        {/* 陽性基準 */}
        <div className="flex gap-2">
          <span className="inline-flex items-center justify-center w-6 h-6 rounded-full bg-red-100 text-red-600 text-xs font-bold flex-shrink-0 mt-0.5">陽</span>
          <div>
            <p className="text-xs font-semibold text-gray-500 mb-0.5">陽性基準</p>
            <p className="text-sm text-red-700 leading-relaxed font-medium">{desc.positive}</p>
          </div>
        </div>

        {/* 臨床メモ */}
        {desc.note && (
          <div className="bg-amber-50 border border-amber-200 rounded-xl px-4 py-3">
            <p className="text-xs font-semibold text-amber-700 mb-1">💡 臨床メモ</p>
            <p className="text-xs text-amber-800 leading-relaxed">{desc.note}</p>
          </div>
        )}

        <button
          type="button"
          onClick={onClose}
          className="w-full py-2 bg-gray-100 hover:bg-gray-200 text-gray-600 text-sm font-medium rounded-xl transition-colors max-lg:min-h-10"
        >
          閉じる
        </button>
      </div>
    </div>
  )
}

// ── 関節別スペシャルテスト定義 ──────────────────────────────
const TESTS_BY_JOINT: Record<string, string[]> = {
  '膝関節': [
    'Lachman test', 'Anterior drawer test', 'Posterior drawer test',
    'Valgus stress test', 'Varus stress test',
    'McMurray test', 'Apley test', 'Thessaly test',
    'Patellar grind test (Clarke)', 'Patella apprehension test',
  ],
  '股関節': [
    'FABER test (Patrick)', 'FADIR test', 'Thomas test',
    'Ober test', 'Trendelenburg test', 'Hip scour test',
    'Anterior impingement test',
  ],
  '足関節': [
    'Anterior drawer test（足関節）', 'Talar tilt test',
    'Thompson test', 'Squeeze test',
    'Kleiger test (外旋ストレス)', 'Ottawa ankle rules',
  ],
  '肩関節': [
    'Hawkins-Kennedy test', 'Neer test',
    'Empty can test (Jobe)', 'Drop arm test',
    'Speed test', 'Yergason test',
    'Apprehension test', 'Relocation test', 'Sulcus sign',
    "O'Brien test (SLAP)", 'Cross-arm test',
  ],
  '肘関節': [
    'Valgus stress test（肘）', "Cozen's test (外側上顆炎)",
    "Golfer's elbow test (内側上顆炎)",
    'Tinel sign（肘部管）', 'Varus stress test（肘）',
  ],
  '手関節・手指': [
    'Finkelstein test', 'Phalen test', 'Tinel sign（手根管）',
    'Watson test (舟状骨)', 'Grind test (第1CM関節)',
  ],
  '頚部': [
    'Spurling test', 'Distraction test',
    'Lhermitte sign', '椎骨動脈テスト', 'Adson test',
    'Upper limb tension test (ULTT)',
  ],
  '腰部': [
    'SLR test', 'SLUMP test', 'Kemp test',
    'Bragard test', '大腿神経伸張テスト', 'ASLR test',
    'Prone instability test',
  ],
}

const RESULT_LABELS: Record<SpecialTestResult, string> = {
  positive: '陽性(+)',
  negative: '陰性(−)',
  suspicious: '疑陽性(±)',
  unable: '実施不可',
}
const RESULT_COLORS: Record<SpecialTestResult, string> = {
  positive: 'bg-red-100 text-red-700 border-red-200',
  negative: 'bg-green-100 text-green-700 border-green-200',
  suspicious: 'bg-yellow-100 text-yellow-700 border-yellow-200',
  unable: 'bg-gray-100 text-gray-500 border-gray-200',
}

// 関節別スペシャルテストピッカー
function SpecialTestPicker({
  value, onChange,
}: {
  value: SOAPSpecialTest[]
  onChange: (v: SOAPSpecialTest[]) => void
}) {
  const [joint, setJoint] = useState<string>(Object.keys(TESTS_BY_JOINT)[0])
  const [infoTest, setInfoTest] = useState<string | null>(null)
  const joints = Object.keys(TESTS_BY_JOINT)

  function getEntry(j: string, t: string) {
    return value.find(v => v.joint === j && v.testName === t)
  }

  function toggle(testName: string) {
    const existing = getEntry(joint, testName)
    if (existing) {
      onChange(value.filter(v => !(v.joint === joint && v.testName === testName)))
    } else {
      onChange([...value, { joint, testName, result: 'negative' }])
    }
  }

  function setResult(testName: string, result: SpecialTestResult) {
    onChange(value.map(v =>
      v.joint === joint && v.testName === testName ? { ...v, result } : v
    ))
  }

  return (
    <div className="space-y-3">
      {/* テスト説明モーダル */}
      {infoTest && <TestInfoModal testName={infoTest} onClose={() => setInfoTest(null)} />}

      {/* 選択済みチップ */}
      {value.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {value.map(v => (
            <span
              key={`${v.joint}-${v.testName}`}
              className={`inline-flex items-center gap-1 px-2 py-0.5 text-xs rounded-full border font-medium ${RESULT_COLORS[v.result]}`}
            >
              <span className="text-gray-500 font-normal">{v.joint.replace('関節', '').replace('・手指', '')}</span>
              {v.testName.replace(/ test| sign/i, '')}
              <span className="font-bold">{v.result === 'positive' ? '+' : v.result === 'negative' ? '−' : v.result === 'suspicious' ? '±' : '?'}</span>
              <button
                type="button"
                onClick={() => onChange(value.filter(x => !(x.joint === v.joint && x.testName === v.testName)))}
                className="ml-0.5 hover:text-red-500 max-lg:min-h-10 max-lg:min-w-10"
              >×</button>
            </span>
          ))}
        </div>
      )}

      {/* 関節タブ */}
      <div className="flex flex-wrap gap-1">
        {joints.map(j => {
          const count = value.filter(v => v.joint === j).length
          return (
            <button
              key={j}
              type="button"
              onClick={() => setJoint(j)}
              className={`px-2.5 py-1 text-xs rounded-lg border transition-colors relative max-lg:min-h-10 ${
                joint === j
                  ? 'bg-teal-700 text-white border-teal-700'
                  : 'bg-white text-gray-600 border-gray-200 hover:border-teal-300'
              }`}
            >
              {j}
              {count > 0 && (
                <span className={`ml-1 inline-flex items-center justify-center w-4 h-4 rounded-full text-xs font-bold ${
                  joint === j ? 'bg-white text-teal-700' : 'bg-teal-100 text-teal-700'
                }`}>{count}</span>
              )}
            </button>
          )
        })}
      </div>

      {/* テスト一覧 */}
      <div className="grid grid-cols-1 gap-1.5">
        {TESTS_BY_JOINT[joint].map(testName => {
          const entry = getEntry(joint, testName)
          const selected = !!entry
          return (
            <div
              key={testName}
              className={`flex items-center gap-2 px-3 py-2 rounded-lg border text-xs transition-colors ${
                selected
                  ? 'border-teal-300 bg-teal-50'
                  : 'border-gray-200 bg-white hover:border-teal-200'
              }`}
            >
              <button
                type="button"
                onClick={() => toggle(testName)}
                className={`w-4 h-4 rounded border-2 flex-shrink-0 transition-colors ${TAP_AREA} ${
                  selected ? 'bg-teal-700 border-teal-700' : 'border-gray-300'
                }`}
              >
                {selected && <span className="text-white text-xs leading-none flex items-center justify-center">✓</span>}
              </button>
              <span className={`flex-1 ${selected ? 'text-teal-800 font-medium' : 'text-gray-700'}`}>{testName}</span>
              {/* ℹ 説明ボタン */}
              {SPECIAL_TEST_DESCRIPTIONS[testName] && (
                <button
                  type="button"
                  onClick={e => { e.stopPropagation(); setInfoTest(testName) }}
                  className={`w-5 h-5 rounded-full bg-gray-100 hover:bg-teal-100 text-gray-500 hover:text-teal-600 text-xs font-bold flex items-center justify-center flex-shrink-0 transition-colors max-lg:mr-1 ${TAP_AREA}`}
                  title="テスト方法を確認"
                >
                  i
                </button>
              )}
              {selected && (
                <div className="flex gap-1">
                  {(Object.keys(RESULT_LABELS) as SpecialTestResult[]).map(r => (
                    <button
                      key={r}
                      type="button"
                      onClick={() => setResult(testName, r)}
                      className={`px-2 py-0.5 rounded text-xs border transition-colors max-lg:min-h-10 ${
                        entry.result === r
                          ? RESULT_COLORS[r]
                          : 'border-gray-200 text-gray-500 hover:border-gray-300'
                      }`}
                    >
                      {RESULT_LABELS[r]}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )
        })}
      </div>
    </div>
  )
}

const PHASES: RehabPhase[] = [1, 2, 3, 4, 5, 6]

const defaultForm: FormState = {
  visitDate: new Date().toISOString().split('T')[0],
  visitKind: 'first',
  trend: undefined,
  complaints: [],
  painLocations: [],
  jointDetailLocations: {},
  anatomyMarks: {},
  bodyMarks: {},
  painToday: 3,
  changeFromLast: '',
  adlDifficulty: '',
  // 聞いていないのに「一部実施」と残らないように、初期値は「未確認」（2026-11-18。それまでは partial）
  homeExerciseAdherence: 'unknown',
  homeExerciseReasons: [],
  homeExerciseNote: '',
  patientConcern: '',
  patientGoalToday: '',
  romFindings: '',
  strengthFindings: '',
  specialTestFindings: '',
  tenderness: '',
  swelling: false,
  heat: false,
  gait: '',
  singleLegStance: '',
  squat: '',
  treatmentAreas: [],
  soapSpecialTests: [],
  beighton: null,
  therapistObservation: '',
  improvements: '',
  remainingIssues: '',
  priorityIssue: '',
  currentPhase: 3,
  visitFrequencyAppropriate: true,
  exerciseLoadAppropriate: true,
  physicianReferralNeeded: false,
  treatmentToday: '',
  nextGoal: '',
  homeExercise: '',
  forbiddenMovements: '',
  recommendedFrequency: '週2回',
  nextReassessment: '',
}

type TabKey = 'S' | 'O' | 'A' | 'P'

/** 前回のカルテから引き継いだ初期値（経過モード）。前回が無ければ初診 */
function initialForm(patientId: string): { form: FormState; previousNrs: Record<string, number>; from: SOAPNote | null } {
  const last = latestNote(getSOAPNotes(patientId))
  if (!last) return { form: defaultForm, previousNrs: {}, from: null }
  const c = carryForward(last)
  return {
    from: last,
    previousNrs: c.previousNrs,
    form: {
      ...defaultForm,
      visitKind: 'followup',
      complaints: c.complaints,
      painLocations: c.painLocations,
      jointDetailLocations: c.jointDetailLocations,
      anatomyMarks: c.anatomyMarks,
      bodyMarks: c.bodyMarks,
      treatmentAreas: c.treatmentAreas,
      currentPhase: c.currentPhase,
      homeExercise: c.homeExercise,
      forbiddenMovements: c.forbiddenMovements,
      recommendedFrequency: c.recommendedFrequency || defaultForm.recommendedFrequency,
      patientGoalToday: c.patientGoalToday,
      nextGoal: c.nextGoal,
      treatmentToday: c.treatmentToday,
      painToday: last.painToday >= 0 ? last.painToday : defaultForm.painToday,
    },
  }
}

export default function SOAPForm({ patientId, onSaved }: Props) {
  const [init] = useState(() => initialForm(patientId))
  const [form, setForm] = useState<FormState>(init.form)
  const selectedJoints = jointsFromPainLocations(form.painLocations, SUPPORTED_JOINTS)
  // 「文を選ぶ」で先に出す部位（部位別NRS → 人体図で押した関節 → 表紙の部位）
  const [coverRegion] = useState(() => getPatient(patientId)?.bodyRegion)
  // Beighton score の目安（大人・子ども）を決めるための生年月日と、前回測った記録
  const [birthDate] = useState(() => getPatient(patientId)?.birthDate)
  const [prevBeighton, setPrevBeighton] = useState(() => latestBeighton(getSOAPNotes(patientId)))
  const phraseRegions = regionsForPhrases({
    complaints: form.complaints,
    joints: selectedJoints.map(j => j.joint),
    patientRegion: coverRegion,
  })
  // 進行中の復帰プログラムの段階（「本日の施術内容」「次回までの目標」で選べる）
  const [programPhrases] = useState(() => returnProgramPhrases(patientId))
  const phrase = (field: SoapPhraseKey) => ({
    field,
    value: form[field],
    onChange: (v: string) => setForm(f => ({ ...f, [field]: v })),
    regions: phraseRegions,
    extra: field === 'treatmentToday' || field === 'nextGoal' ? { label: '復帰プログラム（進行中）', phrases: programPhrases } : undefined,
  })
  const [carriedFrom, setCarriedFrom] = useState<SOAPNote | null>(init.from)
  const previousNrs = carriedFrom ? init.previousNrs : {}
  const [activeTab, setActiveTab] = useState<TabKey>('S')
  const [saved, setSaved] = useState(false)
  const [coverNotice, setCoverNotice] = useState<string | null>(null)

  /** 引き継ぎをやめて空から書く（初診・別のケガなど） */
  function startBlank() {
    setForm({ ...defaultForm, visitDate: form.visitDate, visitKind: 'first' })
    setCarriedFrom(null)
  }
  /** 前回から引き継ぎ直す */
  function startFromLast() {
    const next = initialForm(patientId)
    setForm({ ...next.form, visitDate: form.visitDate })
    setCarriedFrom(next.from)
  }
  // 音声の結果を入れるときは、録音中に手で書いた分も含めた「いまの欄」をもとにする
  const formRef = useRef(form)
  useEffect(() => {
    formRef.current = form
  }, [form])

  /** 会話から振り分けた内容を欄に入れる（保存はしない。院長が読んで直してから保存） */
  function applyVoice(result: VoiceSoapResult): VoiceApplied {
    const changes = planVoiceSoapChanges(formRef.current, result, defaultForm)
    if (changes.length === 0) {
      return { summary: <p>カルテに書く内容が見つかりませんでした（雑談だけだった、声が遠かった など）。</p> }
    }
    setForm(f => applyVoiceChanges(f, changes))
    const bySection = new Map<SoapSection, string[]>()
    for (const c of changes) {
      const field = VOICE_SOAP_FIELDS.find(v => v.key === c.key)
      const section: SoapSection = field?.section ?? (c.key === 'painToday' || c.key === 'homeExerciseAdherence' ? 'S' : 'O')
      const label = field?.label
        ?? (c.key === 'painToday' ? `痛みNRS ${String(c.after)}` : c.key === 'swelling' ? '腫脹あり' : c.key === 'heat' ? '熱感あり' : '自宅運動の実施状況')
      bySection.set(section, [...(bySection.get(section) ?? []), label])
    }
    const sections = (['S', 'O', 'A', 'P'] as const).filter(s => bySection.has(s))
    if (sections[0]) setActiveTab(sections[0])
    return {
      summary: (
        <>
          <p className="font-semibold">{changes.length}か所に書き込みました。読んで直してから「カルテを保存」を押してください。</p>
          <div className="flex flex-wrap gap-1.5">
            {sections.map(s => (
              <button
                key={s}
                type="button"
                onClick={() => setActiveTab(s)}
                className="rounded-full border border-teal-300 bg-white px-2.5 py-1 text-xs font-medium text-teal-900 hover:bg-teal-100 max-lg:min-h-10"
              >
                {SOAP_SECTION_LABELS[s]}：{bySection.get(s)?.join('・')}
              </button>
            ))}
          </div>
        </>
      ),
      undo: () => setForm(f => undoVoiceChanges(f, changes)),
    }
  }

  function handleSave() {
    const notes = getSOAPNotes(patientId)
    // complaints があれば最大 NRS を painToday に使用
    const derivedNrs = form.complaints.length > 0
      ? Math.max(...form.complaints.map(c => c.nrs))
      : form.painToday

    const complaints = form.complaints.map(c => ({
      ...c,
      startedAt: c.startedAt ?? form.visitDate,
      resolvedAt: c.status === 'resolved' ? (c.resolvedAt ?? form.visitDate) : undefined,
    }))
    const note: SOAPNote = {
      id: nanoid(),
      patientId,
      visitDate: form.visitDate,
      visitNumber: notes.length + 1,
      visitKind: form.visitKind,
      trend: form.trend,
      complaints: complaints.length > 0 ? complaints : undefined,
      painLocations: form.painLocations,
      jointDetailLocations: Object.keys(form.jointDetailLocations).length > 0 ? form.jointDetailLocations : undefined,
      anatomyMarks: Object.values(form.anatomyMarks).some(hasAnatomyMarks) ? form.anatomyMarks : undefined,
      bodyMarks: Object.keys(form.bodyMarks).length > 0 ? form.bodyMarks : undefined,
      diagramLayout: DIAGRAM_LAYOUT,
      painToday: derivedNrs,
      changeFromLast: form.changeFromLast,
      adlDifficulty: form.adlDifficulty,
      homeExerciseAdherence: form.homeExerciseAdherence,
      homeExerciseReasons: needsReason(form.homeExerciseAdherence) && form.homeExerciseReasons.length > 0 ? form.homeExerciseReasons : undefined,
      homeExerciseNote: needsReason(form.homeExerciseAdherence) && form.homeExerciseNote.trim() ? form.homeExerciseNote.trim().slice(0, 200) : undefined,
      patientConcern: form.patientConcern,
      patientGoalToday: form.patientGoalToday,
      romFindings: form.romFindings,
      strengthFindings: form.strengthFindings,
      specialTestFindings: form.specialTestFindings,
      tenderness: form.tenderness,
      swelling: form.swelling,
      heat: form.heat,
      gait: form.gait,
      singleLegStance: form.singleLegStance,
      squat: form.squat,
      treatmentAreas: form.treatmentAreas,
      soapSpecialTests: form.soapSpecialTests,
      beighton: beightonForSave(form.beighton),
      therapistObservation: form.therapistObservation,
      improvements: form.improvements,
      remainingIssues: form.remainingIssues,
      priorityIssue: form.priorityIssue,
      currentPhase: form.currentPhase,
      visitFrequencyAppropriate: form.visitFrequencyAppropriate,
      exerciseLoadAppropriate: form.exerciseLoadAppropriate,
      physicianReferralNeeded: form.physicianReferralNeeded,
      treatmentToday: form.treatmentToday,
      nextGoal: form.nextGoal,
      homeExercise: form.homeExercise,
      forbiddenMovements: form.forbiddenMovements,
      recommendedFrequency: form.recommendedFrequency,
      nextReassessment: form.nextReassessment,
      createdAt: new Date().toISOString(),
    }
    saveSOAPNote(note)
    if (note.beighton) setPrevBeighton(latestBeighton(getSOAPNotes(patientId)))
    // 「再評価予定」に日付があれば、再評価の予定日にもする（ふつうの記録なので、再評価の完了にはしない）
    const reevalSet = applySoapReassessment(patientId, note)
    // 主な部位・傷病名が変わっていたら、カルテの表紙も合わせるか聞く（院長が決める）
    const patient = getPatient(patientId)
    const suggestion = patient ? coverSuggestion(patient, complaints) : null
    if (patient && suggestion && window.confirm(`主な部位・傷病名が変わっています（${suggestion.reason}）。カルテの表紙も合わせますか？`)) {
      savePatient({ ...patient, bodyRegion: suggestion.bodyRegion, diagnosisLabel: suggestion.diagnosisLabel, updatedAt: new Date().toISOString() })
      setCoverNotice('カルテの表紙（部位・傷病名）を更新しました')
    } else if (reevalSet) {
      setCoverNotice(`再評価の予定日を ${shortDate(note.nextReassessment)} にしました`)
    }
    setSaved(true)
    setTimeout(() => { setSaved(false); setCoverNotice(null) }, 3000)
    // 次の入力に備えて、今保存した内容から引き継ぎ直す
    const next = initialForm(patientId)
    setForm(next.form)
    setCarriedFrom(next.from)
    setActiveTab('S')
    onSaved?.()
  }

  const tabs: { key: TabKey; label: string; color: string }[] = [
    { key: 'S', label: 'S：主観', color: 'bg-blue-600' },
    { key: 'O', label: 'O：客観', color: 'bg-teal-700' },
    { key: 'A', label: 'A：評価', color: 'bg-purple-600' },
    { key: 'P', label: 'P：計画', color: 'bg-orange-700' },
  ]

  return (
    <Card>
      <CardHeader>
        <div className="flex items-center justify-between gap-2 flex-wrap">
          <SectionTitle>SOAPカルテ</SectionTitle>
          <div className="flex items-center gap-2">
            <div className="flex rounded-lg border border-gray-200 overflow-hidden text-xs">
              <button type="button" onClick={() => { if (form.visitKind !== 'first') startBlank() }}
                className={`px-3 py-1.5 max-lg:min-h-10 ${form.visitKind === 'first' ? 'bg-teal-700 text-white' : 'bg-white text-gray-600'}`}>初診・新しい記録</button>
              <button type="button" onClick={() => { if (form.visitKind !== 'followup') startFromLast() }}
                className={`px-3 py-1.5 max-lg:min-h-10 ${form.visitKind === 'followup' ? 'bg-teal-700 text-white' : 'bg-white text-gray-600'}`}>経過（前回から）</button>
            </div>
            <Input
              type="date"
              value={form.visitDate}
              onChange={v => setForm(f => ({ ...f, visitDate: v }))}
              className="w-36 text-xs"
            />
          </div>
        </div>
        {form.visitKind === 'followup' && carriedFrom ? (
          <p className="mt-2 text-xs text-teal-800 bg-teal-50 border border-teal-100 rounded-lg px-3 py-2">
            前回（{carriedFrom.visitDate}・{carriedFrom.visitNumber}回目）から部位・NRS・施術・自宅運動・目標を引き継いでいます。変わったところだけ直して保存してください。
            終わった部位は「軽快・終了」に、新しいケガは「＋部位・疾患を追加」で足せます。
          </p>
        ) : form.visitKind === 'followup' ? (
          <p className="mt-2 text-xs text-gray-500">前回のカルテがないため、空から書きます。</p>
        ) : null}
        {/* タブ */}
        <div className="flex gap-1 mt-3">
          {tabs.map(tab => (
            <button
              key={tab.key}
              type="button"
              onClick={() => setActiveTab(tab.key)}
              className={`px-4 py-2 text-sm font-medium rounded-lg transition-colors max-lg:min-h-10 ${
                activeTab === tab.key
                  ? `${tab.color} text-white`
                  : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        {/* 音声から：施術中の会話 → 患者さんの情報だけを S/O/A/P に振り分けて欄に入れる */}
        <VoiceKarteCapture mode="soap" patientId={patientId} onSoap={applyVoice} />

        {/* S: Subjective */}
        {activeTab === 'S' && (
          <div className="space-y-4">
            {/* 複数部位・疾患ごとのNRS・症状 */}
            <div>
              <FormLabel>部位別NRS・症状（複数疾患対応）</FormLabel>
              <div className="mt-1">
                <MultiComplaintInput
                  value={form.complaints}
                  onChange={v => setForm(f => ({ ...f, complaints: v }))}
                  previousNrs={previousNrs}
                  visitDate={form.visitDate}
                />
              </div>
              {form.complaints.length === 0 && (
                <p className="text-xs text-gray-500 mt-1">
                  部位を追加すると、それぞれのNRS・症状を個別に記録できます
                </p>
              )}
            </div>

            {/* 部位なしの場合のみ全体NRSを表示 */}
            {form.complaints.length === 0 && (
              <NRSInput value={form.painToday} onChange={v => setForm(f => ({ ...f, painToday: v }))} label="本日の痛み強度（全体NRS）" />
            )}

            <div>
              <FormLabel>本日の痛み部位（人体図）</FormLabel>
              <div className="mt-1">
                <BodyMap
                  selected={form.painLocations}
                  onChange={v => setForm(f => ({ ...f, painLocations: v }))}
                  marks={form.bodyMarks}
                  onMarksChange={m => setForm(f => ({ ...f, bodyMarks: m }))}
                />
              </div>
            </div>

            {/* 人体図で押した関節の解剖図（向き・層を切り替えて細かい部位を押す） */}
            {selectedJoints.length > 0 && (
              <div className="space-y-4">
                <FormLabel>痛みの場所（解剖図）</FormLabel>
                <p className="text-xs text-gray-500 -mt-1">人体図で押した関節のイラストです。痛む部位を押すか、「ペン」「×印」で直接描いてください。</p>
                {selectedJoints.map(({ joint, side }) => (
                  <div key={joint}>
                    <AnatomyMap
                      joint={joint}
                      side={side}
                      selected={form.jointDetailLocations[joint] ?? []}
                      onChange={regions => setForm(f => ({
                        ...f,
                        jointDetailLocations: { ...f.jointDetailLocations, [joint]: regions },
                      }))}
                      marks={form.anatomyMarks[joint]}
                      onMarksChange={m => setForm(f => ({ ...f, anatomyMarks: { ...f.anatomyMarks, [joint]: m } }))}
                    />
                  </div>
                ))}
              </div>
            )}

            <SoapPhraseField label="前回からの変化" {...phrase('changeFromLast')}>
              <div className="flex gap-1.5 mt-1 mb-1.5">
                {(Object.keys(TREND_LABELS) as Array<keyof typeof TREND_LABELS>).map(t => (
                  <button key={t} type="button" onClick={() => setForm(f => ({ ...f, trend: f.trend === t ? undefined : t }))}
                    className={`px-3 py-1 text-xs rounded-full border font-medium max-lg:min-h-10 ${form.trend === t
                      ? t === 'better' ? 'bg-emerald-700 text-white border-emerald-700' : t === 'worse' ? 'bg-red-600 text-white border-red-600' : 'bg-slate-600 text-white border-slate-600'
                      : 'bg-white text-gray-600 border-gray-200'}`}>
                    {TREND_LABELS[t]}
                  </button>
                ))}
              </div>
              <Textarea value={form.changeFromLast} onChange={v => setForm(f => ({ ...f, changeFromLast: v }))}
                placeholder="例：階段が少し楽になった。朝の痛みが減った。" rows={2} />
            </SoapPhraseField>
            <SoapPhraseField label="生活上困ったこと" {...phrase('adlDifficulty')}>
              <Textarea value={form.adlDifficulty} onChange={v => setForm(f => ({ ...f, adlDifficulty: v }))}
                placeholder="例：長時間の歩行が辛い" rows={2} />
            </SoapPhraseField>

            <div>
              <FormLabel>自宅運動の実施状況</FormLabel>
              <div className="flex flex-wrap gap-x-3 gap-y-1 mt-1">
                {ADHERENCE_OPTIONS.map(o => (
                  <label key={o.value} className="flex items-center gap-1.5 cursor-pointer max-lg:min-h-10">
                    <input type="radio" value={o.value} checked={form.homeExerciseAdherence === o.value}
                      onChange={() => setForm(f => ({ ...f, homeExerciseAdherence: o.value }))}
                      className="accent-teal-600" />
                    <span className="text-sm">{o.form}</span>
                  </label>
                ))}
              </div>
              {/* 未実施・一部実施のときだけ、理由をタップで（運動内容を見直す手がかりにする。これだけで危ない方とは決めない） */}
              {needsReason(form.homeExerciseAdherence) && (
                <div className="mt-2 space-y-2 rounded-lg bg-gray-50 p-3">
                  <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="できなかった理由">
                    <span className="text-xs font-bold text-gray-600">理由</span>
                    {ADHERENCE_REASONS.map(r => {
                      const on = form.homeExerciseReasons.includes(r)
                      return (
                        <button key={r} type="button" aria-pressed={on}
                          onClick={() => setForm(f => ({
                            ...f,
                            homeExerciseReasons: on ? f.homeExerciseReasons.filter(x => x !== r) : [...f.homeExerciseReasons, r],
                          }))}
                          className={`rounded-full border px-2.5 py-1 text-xs font-medium transition-colors max-lg:min-h-10 ${
                            on ? 'border-teal-700 bg-teal-700 text-white' : 'border-gray-200 bg-white text-gray-700 hover:border-teal-300'
                          }`}>
                          {r}
                        </button>
                      )
                    })}
                  </div>
                  <Input value={form.homeExerciseNote} onChange={v => setForm(f => ({ ...f, homeExerciseNote: v }))}
                    placeholder="ひとこと（任意）例：朝は時間がない。夜なら5分できそう" />
                  {adherenceReviewHints(form.homeExerciseReasons).length > 0 && (
                    <ul className="list-disc space-y-0.5 pl-5 text-xs text-gray-700">
                      {adherenceReviewHints(form.homeExerciseReasons).map(h => <li key={h}>{h}</li>)}
                    </ul>
                  )}
                </div>
              )}
            </div>

            <SoapPhraseField label="患者様の不安" {...phrase('patientConcern')}>
              <Textarea value={form.patientConcern} onChange={v => setForm(f => ({ ...f, patientConcern: v }))}
                placeholder="例：いつ治るか不安。仕事に戻れるか心配。" rows={2} />
            </SoapPhraseField>
            <SoapPhraseField label="今日の希望・目標" {...phrase('patientGoalToday')}>
              <Input value={form.patientGoalToday} onChange={v => setForm(f => ({ ...f, patientGoalToday: v }))}
                placeholder="例：階段を楽に降りたい" />
            </SoapPhraseField>
          </div>
        )}

        {/* O: Objective */}
        {activeTab === 'O' && (
          <div className="space-y-4">
            <div>
              <FormLabel>施術部位（人体図）</FormLabel>
              <div className="mt-1">
                <BodyMap
                  selected={form.treatmentAreas}
                  onChange={v => setForm(f => ({ ...f, treatmentAreas: v }))}
                />
              </div>
            </div>
            <SoapPhraseField label="ROM所見" {...phrase('romFindings')}>
              <Textarea value={form.romFindings} onChange={v => setForm(f => ({ ...f, romFindings: v }))}
                placeholder="例：膝屈曲 右125度 / 左140度" rows={2} />
            </SoapPhraseField>
            <SoapPhraseField label="筋力所見" {...phrase('strengthFindings')}>
              <Textarea value={form.strengthFindings} onChange={v => setForm(f => ({ ...f, strengthFindings: v }))}
                placeholder="例：大腿四頭筋 右MMT4、左5" rows={2} />
            </SoapPhraseField>
            <div>
              <FormLabel>スペシャルテスト（関節別）</FormLabel>
              <div className="mt-1">
                <SpecialTestPicker
                  value={form.soapSpecialTests}
                  onChange={v => setForm(f => ({ ...f, soapSpecialTests: v }))}
                />
              </div>
            </div>
            <SoapPhraseField label="スペシャルテスト補足メモ" {...phrase('specialTestFindings')}>
              <Textarea value={form.specialTestFindings} onChange={v => setForm(f => ({ ...f, specialTestFindings: v }))}
                placeholder="例：再現性低い、疼痛回避あり" rows={2} />
            </SoapPhraseField>
            <SoapPhraseField label="圧痛" {...phrase('tenderness')}>
              <Input value={form.tenderness} onChange={v => setForm(f => ({ ...f, tenderness: v }))}
                placeholder="例：関節裂隙前内側（+）" />
            </SoapPhraseField>
            <div className="flex gap-6">
              <ToggleSwitch label="腫脹あり" value={form.swelling} onChange={v => setForm(f => ({ ...f, swelling: v }))} />
              <ToggleSwitch label="熱感あり" value={form.heat} onChange={v => setForm(f => ({ ...f, heat: v }))} />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <SoapPhraseField label="歩行所見" {...phrase('gait')}>
                <Input value={form.gait} onChange={v => setForm(f => ({ ...f, gait: v }))} placeholder="例：右膝屈曲制限あり" />
              </SoapPhraseField>
              <SoapPhraseField label="片脚立位" {...phrase('singleLegStance')}>
                <Input value={form.singleLegStance} onChange={v => setForm(f => ({ ...f, singleLegStance: v }))} placeholder="例：右10秒" />
              </SoapPhraseField>
            </div>
            <BeightonField
              value={form.beighton}
              onChange={v => setForm(f => ({ ...f, beighton: v }))}
              previous={prevBeighton}
              birthDate={birthDate}
              date={form.visitDate}
            />
            <SoapPhraseField label="動作観察・施術者メモ" {...phrase('therapistObservation')}>
              <Textarea value={form.therapistObservation} onChange={v => setForm(f => ({ ...f, therapistObservation: v }))}
                placeholder="例：スクワット時の膝valgusが改善傾向" rows={3} />
            </SoapPhraseField>
          </div>
        )}

        {/* A: Assessment */}
        {activeTab === 'A' && (
          <div className="space-y-4">
            <SoapPhraseField label="改善している点" {...phrase('improvements')}>
              <Textarea value={form.improvements} onChange={v => setForm(f => ({ ...f, improvements: v }))}
                placeholder="例：ROM改善、腫脹消退、痛みNRS減少" rows={2} />
            </SoapPhraseField>
            <SoapPhraseField label="残っている問題" {...phrase('remainingIssues')}>
              <Textarea value={form.remainingIssues} onChange={v => setForm(f => ({ ...f, remainingIssues: v }))}
                placeholder="例：大腿四頭筋筋力低下、深屈曲制限" rows={2} />
            </SoapPhraseField>
            <SoapPhraseField label="優先課題" {...phrase('priorityIssue')}>
              <Input value={form.priorityIssue} onChange={v => setForm(f => ({ ...f, priorityIssue: v }))}
                placeholder="例：筋力強化と動的安定性の向上" />
            </SoapPhraseField>

            <div>
              <FormLabel required>現在フェーズ</FormLabel>
              <div className="flex flex-wrap gap-2 mt-1">
                {PHASES.map(p => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setForm(f => ({ ...f, currentPhase: p }))}
                    className={`px-3 py-1.5 text-xs rounded-lg border transition-colors max-lg:min-h-10 ${
                      form.currentPhase === p
                        ? 'bg-teal-700 text-white border-teal-700'
                        : 'bg-white text-gray-600 border-gray-200 hover:border-teal-300'
                    }`}
                  >
                    Phase {p}: {PHASE_SHORT_LABELS[p]}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2">
              <ToggleSwitch label="通院頻度は妥当" value={form.visitFrequencyAppropriate}
                onChange={v => setForm(f => ({ ...f, visitFrequencyAppropriate: v }))} />
              <ToggleSwitch label="運動負荷は妥当" value={form.exerciseLoadAppropriate}
                onChange={v => setForm(f => ({ ...f, exerciseLoadAppropriate: v }))} />
              <ToggleSwitch label="医師相談が必要" value={form.physicianReferralNeeded}
                onChange={v => setForm(f => ({ ...f, physicianReferralNeeded: v }))} />
            </div>
          </div>
        )}

        {/* P: Plan */}
        {activeTab === 'P' && (
          <div className="space-y-4">
            <SoapPhraseField label="本日の施術内容" {...phrase('treatmentToday')}>
              <Textarea value={form.treatmentToday} onChange={v => setForm(f => ({ ...f, treatmentToday: v }))}
                placeholder="例：膝周囲ストレッチ、スクワット練習、階段降段練習" rows={2} />
            </SoapPhraseField>
            <SoapPhraseField label="次回までの目標" {...phrase('nextGoal')}>
              <Textarea value={form.nextGoal} onChange={v => setForm(f => ({ ...f, nextGoal: v }))}
                placeholder="例：片脚スクワット安定、階段降段の痛み軽減" rows={2} />
            </SoapPhraseField>
            <SoapPhraseField label="自宅運動" {...phrase('homeExercise')}>
              <Textarea value={form.homeExercise} onChange={v => setForm(f => ({ ...f, homeExercise: v }))}
                placeholder="例：スクワット15回×3セット、カーフレイズ20回×3セット" rows={2} />
            </SoapPhraseField>
            <SoapPhraseField label="禁止動作" {...phrase('forbiddenMovements')}>
              <Input value={form.forbiddenMovements} onChange={v => setForm(f => ({ ...f, forbiddenMovements: v }))}
                placeholder="例：深屈曲（130度以上）" />
            </SoapPhraseField>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <SoapPhraseField label="通院目安" {...phrase('recommendedFrequency')}>
                <Input value={form.recommendedFrequency} onChange={v => setForm(f => ({ ...f, recommendedFrequency: v }))}
                  placeholder="例：週2回" />
              </SoapPhraseField>
              <div>
                <FormLabel>再評価予定</FormLabel>
                <Input type="date" value={form.nextReassessment} onChange={v => setForm(f => ({ ...f, nextReassessment: v }))} />
              </div>
            </div>
          </div>
        )}

        {/* ナビゲーション + 保存 */}
        <div className="flex items-center justify-between pt-2 border-t border-gray-100">
          <div className="flex gap-2">
            {tabs.map((tab, i) => {
              const prev = tabs[i - 1]?.key
              const next = tabs[i + 1]?.key
              if (tab.key !== activeTab) return null
              return (
                <div key={tab.key} className="flex gap-2">
                  {prev && (
                    <button type="button" onClick={() => setActiveTab(prev)}
                      className="px-3 py-1.5 text-sm text-gray-600 border border-gray-200 rounded-lg hover:bg-gray-50 max-lg:min-h-10">
                      ← 前へ
                    </button>
                  )}
                  {next && (
                    <button type="button" onClick={() => setActiveTab(next)}
                      className="px-3 py-1.5 text-sm text-teal-700 border border-teal-300 rounded-lg hover:bg-teal-50 max-lg:min-h-10">
                      次へ →
                    </button>
                  )}
                </div>
              )
            })}
          </div>
          <div className="flex items-center gap-3">
            {saved && <span className="text-teal-700 text-sm">✓ 保存しました{coverNotice ? `（${coverNotice}）` : ''}</span>}
            <SaveButton onClick={handleSave} label="カルテを保存" />
          </div>
        </div>
      </CardContent>
    </Card>
  )
}
