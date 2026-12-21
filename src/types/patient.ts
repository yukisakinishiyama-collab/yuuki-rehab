import type { AnatomyMarks, AnatomyViewMarks } from '@/lib/anatomy/types'
// ──────────────────────────────────────────────
// リハビリ患者管理システム - 型定義
// ──────────────────────────────────────────────

export type Gender = 'male' | 'female' | 'other'
export type PatientStatus = 'active' | 'inactive' | 'discharged' | 'referral'
export type RehabPhase = 1 | 2 | 3 | 4 | 5 | 6
export type RiskLevel = 'low' | 'medium' | 'high'
export type BodyRegion =
  | 'hip' | 'knee' | 'ankle' | 'shoulder' | 'elbow' | 'wrist'
  | 'cervical' | 'lumbar' | 'thoracic' | 'other' | 'functional'
export type Side = 'right' | 'left' | 'bilateral' | 'na'
export type MMTGrade = 0 | 1 | 2 | 3 | '4-' | 4 | '4+' | '5-' | 5
export type StrengthUnit = 'kg' | 'N' | 'Nm' | 'bw_ratio' | 'contra_ratio'
export type SpecialTestResult = 'positive' | 'negative' | 'suspicious' | 'unable'
export type EndFeel = 'bony' | 'soft' | 'firm' | 'springy' | 'empty' | 'spasm'
export type SOAPVisitStatus = 'completed' | 'cancelled' | 'no_show'

// SOAPカルテ内のスペシャルテスト記録
export interface SOAPSpecialTest {
  joint: string
  testName: string
  result: SpecialTestResult
}

// ──────────────────────────────────────────────
// 複数疾患・部位ごとの愁訴エントリ
// ──────────────────────────────────────────────
export const COMPLAINT_SYMPTOMS = [
  '腫脹', '熱感', 'しびれ', '脱力', '夜間痛', '安静時痛', '動作時痛', '可動域制限',
] as const
export type ComplaintSymptom = typeof COMPLAINT_SYMPTOMS[number]

export interface ComplaintEntry {
  id: string
  bodyRegion: BodyRegion
  side: Side
  diagnosisLabel: string
  nrs: number
  symptoms: ComplaintSymptom[]
  /** 経過中／軽快・終了（省略＝経過中）。終了した部位は次回のカルテに引き継がない */
  status?: 'active' | 'resolved'
  /** この部位の記録を始めた日（経過のカルテに引き継ぐとき、同じ id のまま持ち越す） */
  startedAt?: string
  resolvedAt?: string
}

// ──────────────────────────────────────────────
// 患者
// ──────────────────────────────────────────────
export interface Patient {
  id: string
  name: string
  kana: string
  birthDate: string
  gender: Gender
  phone: string
  emergencyContact: string
  mainComplaint: string
  bodyRegion: BodyRegion
  diagnosisLabel: string
  onsetDate: string
  firstVisitDate: string
  status: PatientStatus
  therapistNotes: string
  createdAt: string
  updatedAt: string
  // ── ここから下は NOAH（レセコン）からの取り込みで入る項目（手で作ったカルテには無いことがある） ──
  postalCode?: string
  address?: string
  email?: string
  occupation?: string
  /** 保険証の情報（NOAHから写したもの。自費カルテの参考。保険の請求には使わない） */
  insurance?: PatientInsurance
  /** NOAHのどの受診者番号から作ったか（同じ方の番号はまとめる）・来院の期間と回数 */
  noah?: NoahLink
  /** 予約（お名前・ふりがな・電話）から自動で作ったカルテ（2026-11-02〜。カルテが無い方を開いたとき） */
  autoCreatedFrom?: 'reservation'
}

/** 保険証の情報（NOAHの「受診者入力」「ハガキ・名簿」から） */
export interface PatientInsurance {
  /** 区分（通常・被爆・母子家庭・交通事故 など） */
  category?: string
  /** 種別（社会保険・組合保険・一般国保・後期高齢者 など） */
  kind?: string
  insurerNumber?: string
  insurerName?: string
  /** 記号・番号（取り込み後に受診者入力の画面から足す） */
  symbol?: string
  number?: string
  /** 負担割合（例 '3割'） */
  burdenRatio?: string
  validUntil?: string
  /** 続柄（本人・家族） */
  relation?: string
  insuredName?: string
  insuredKana?: string
  insuredBirthDate?: string
  /** いつの時点の情報か（取り込んだ日） */
  asOf?: string
}

export interface NoahLink {
  /** NOAHの受診者番号（保険証が変わると番号が増えるので複数） */
  ids: string[]
  firstVisit?: string
  lastVisit?: string
  visitCount?: number
  importedAt: string
}

// ──────────────────────────────────────────────
// 初回評価
// ──────────────────────────────────────────────
export interface RedFlag {
  cauda_equina: boolean
  fracture_risk: boolean
  cancer: boolean
  infection: boolean
  vascular: boolean
  severe_neuro: boolean
  other: string
}

export type PainDuration = 'acute' | 'subacute' | 'chronic'

export const PAIN_DURATION_LABELS: Record<PainDuration, string> = {
  acute: '急性（4週以内）',
  subacute: '亜急性（1〜3ヶ月）',
  chronic: '慢性（3ヶ月以上）',
}

export interface Evaluation {
  id: string
  patientId: string
  evaluationDate: string
  // 痛み部位（人体図）
  painLocations?: string[]
  // 関節別詳細部位
  jointDetailLocations?: Record<string, string[]>
  // 痛みの経過
  painDuration?: PainDuration
  // 痛み
  painNrs: number
  restPain: boolean
  nightPain: boolean
  weightBearingPain: boolean
  movementPain: boolean
  // 慢性痛スクリーニング
  spreadingPain?: boolean
  centralSensitization?: boolean
  sleepDisturbance?: boolean
  fatigueNrs?: number
  catastrophizing?: boolean
  kinesophobia?: boolean
  // 症状
  swelling: boolean
  heat: boolean
  numbness: boolean
  weakness: boolean
  // 詳細
  injuryMechanism: string
  functionalLimitations: string
  adlDifficulties: string
  sportType: string
  returnToSportDate: string
  physicianConsult: boolean
  imaging: boolean
  contraindications: string
  // レッドフラッグ
  redFlags: RedFlag
  // メモ
  therapistNotes: string
  createdAt: string
}

// ──────────────────────────────────────────────
// ROM記録
// ──────────────────────────────────────────────
export interface ROMRecord {
  id: string
  patientId: string
  evaluationId?: string
  measuredDate: string
  bodyRegion: BodyRegion
  joint: string
  movement: string
  side: Side
  activeRom: number | null
  passiveRom: number | null
  normalValue: number
  unit: 'deg' | 'cm'
  pain: boolean
  painLocation: string
  endFeel: EndFeel | ''
  limitationFactor: string
  memo: string
  createdAt: string
}

// ──────────────────────────────────────────────
// 筋力記録
// ──────────────────────────────────────────────
export interface StrengthRecord {
  id: string
  patientId: string
  evaluationId?: string
  measuredDate: string
  bodyRegion: BodyRegion
  muscleGroup: string
  movement: string
  side: Side
  mmt: MMTGrade | null
  hhdValue: number | null
  unit: StrengthUnit
  bodyWeightRatio: number | null
  contralateralRatio: number | null
  pain: boolean
  compensation: string
  testPosition: string
  memo: string
  createdAt: string
}

// ──────────────────────────────────────────────
// スペシャルテスト記録
// ──────────────────────────────────────────────
export interface SpecialTestRecord {
  id: string
  patientId: string
  evaluationId?: string
  measuredDate: string
  bodyRegion: BodyRegion
  testName: string
  rightResult: SpecialTestResult
  leftResult: SpecialTestResult
  result: SpecialTestResult
  painLocation: string
  apprehension: boolean
  clickSound: boolean
  limitation: boolean
  memo: string
  patientFriendlyExplanation: string
  faberDistanceRight?: number
  faberDistanceLeft?: number
  createdAt: string
}

// ──────────────────────────────────────────────
// 全身関節弛緩性（Beighton score。9点。項目と文献は src/data/beighton.ts、計算は src/lib/karte/beighton.ts）
// ──────────────────────────────────────────────
/** 採点の9か所（右・左の小指・親指・肘・膝と、前屈）。カルテの保存値なので変えない */
export type BeightonItemKey =
  | 'pinky_r' | 'pinky_l'
  | 'thumb_r' | 'thumb_l'
  | 'elbow_r' | 'elbow_l'
  | 'knee_r' | 'knee_l'
  | 'trunk'
/** yes＝該当（1点）・no＝該当しない・na＝測れなかった（けが・痛みなど） */
export type BeightonMark = 'yes' | 'no' | 'na'
export interface BeightonRecord {
  /** 記録の形の版 */
  v: 1
  items: Record<BeightonItemKey, BeightonMark>
  /** ひとこと（任意。例：右膝は術後のため測らず） */
  note?: string
}

// ──────────────────────────────────────────────
// SOAPカルテ
// ──────────────────────────────────────────────
export interface SOAPNote {
  id: string
  patientId: string
  visitDate: string
  visitNumber: number
  /** 初診（空から書く）か経過（前回から引き継いで変わったところだけ直す）か。省略＝従来 */
  visitKind?: 'first' | 'followup'
  /** 前回からの変化のひとこと（改善・不変・悪化）。changeFromLast の文章とは別に持つ */
  trend?: 'better' | 'same' | 'worse'
  // S: Subjective
  complaints?: ComplaintEntry[]           // 部位別NRS・症状（複数対応）
  painLocations?: string[]   // この日の痛み部位（人体図）
  jointDetailLocations?: Record<string, string[]>  // 関節別詳細部位
  anatomyMarks?: Record<string, AnatomyMarks>     // 解剖図に直接描いたマーク（関節ごと）
  bodyMarks?: Partial<Record<'front' | 'back', AnatomyViewMarks>>  // 人体図に直接描いたマーク（前面・背面）
  /** 図の左右の決まりの版（lib/anatomy/layout.ts）。無い記録は、2026-11-18 に左右を直す前の決まりで描いた印（出すときに左右を入れかえる） */
  diagramLayout?: number
  painToday: number
  changeFromLast: string
  adlDifficulty: string
  /** 自宅運動の実施状況。unknown＝未確認（聞いていない）。2026-11-18 に足した（それより前の記録には無い） */
  homeExerciseAdherence: 'done' | 'partial' | 'not_done' | 'unknown'
  /** 未実施・一部実施の理由（タップで残す。lib/karte/adherence.ts の ADHERENCE_REASONS） */
  homeExerciseReasons?: string[]
  /** 自宅運動についての一言（理由の補足など） */
  homeExerciseNote?: string
  patientConcern: string
  patientGoalToday: string
  // O: Objective
  treatmentAreas?: string[]  // 施術部位（人体図）
  soapSpecialTests?: SOAPSpecialTest[]  // 関節別スペシャルテスト
  romFindings: string
  strengthFindings: string
  specialTestFindings: string
  tenderness: string
  swelling: boolean
  heat: boolean
  gait: string
  singleLegStance: string
  squat: string
  therapistObservation: string
  /** 全身関節弛緩性（Beighton score）。測った日だけ持つ（前回の分は引き継がない）。2026-12-21 に足した */
  beighton?: BeightonRecord
  // A: Assessment
  improvements: string
  remainingIssues: string
  priorityIssue: string
  currentPhase: RehabPhase
  visitFrequencyAppropriate: boolean
  exerciseLoadAppropriate: boolean
  physicianReferralNeeded: boolean
  // P: Plan
  treatmentToday: string
  nextGoal: string
  homeExercise: string
  forbiddenMovements: string
  recommendedFrequency: string
  nextReassessment: string
  createdAt: string
}

// ──────────────────────────────────────────────
// リハビリプラン
// ──────────────────────────────────────────────
export interface RehabPlan {
  id: string
  patientId: string
  phase: RehabPhase
  mainProblem: string
  shortTermGoal: string
  midTermGoal: string
  longTermGoal: string
  recommendedFrequency: string
  precautions: string
  createdAt: string
  updatedAt: string
}

// ──────────────────────────────────────────────
// 運動メニュー
// ──────────────────────────────────────────────
export type ExerciseDifficulty = 'easy' | 'medium' | 'hard'

export interface Exercise {
  id: string
  name: string
  bodyRegion: BodyRegion
  purpose: string
  phase: RehabPhase[]
  difficulty: ExerciseDifficulty
  contraindications: string
  reps: string
  sets: number
  frequency: string
  patientInstruction: string
  therapistNote: string
  progressionCriteria: string
  regressionCriteria: string
  svgIllustration: string
  createdAt: string
}

export interface PatientExercise {
  id: string
  patientId: string
  exerciseId: string
  assignedDate: string
  status: 'active' | 'paused' | 'completed'
  adherenceRate: number
  painAfterExercise: number | null
  memo: string
}

// ──────────────────────────────────────────────
// 進捗記録
// ──────────────────────────────────────────────
export interface ProgressRecord {
  id: string
  patientId: string
  recordDate: string
  painNrs: number
  functionScore: number
  patientReportedImprovement: number
  homeExerciseAdherence: number
  romImprovementScore: number
  strengthImprovementScore: number
  specialTestScore: number
  improvementScore: number
  phase: RehabPhase
  createdAt: string
}

// ──────────────────────────────────────────────
// 簡易メモ
// ──────────────────────────────────────────────
export interface QuickMemo {
  id: string
  patientId: string
  memoDate: string
  content: string
  /** 記録の種類（省略＝ふつうのメモ）。説明・同意など、あとで探したい記録に付ける（lib/karte/memo-kinds.ts） */
  kind?: QuickMemoKind
  createdAt: string
}

/** 簡易メモの種類（治療方針の説明・同意、自主トレの合意、中断の申し出 など）。2026-11-18 に足した */
export type QuickMemoKind = 'explain' | 'home_plan' | 'stop_request' | 'self_resume' | 'plan_change' | 'caution' | 'wish'

// ──────────────────────────────────────────────
// 疑問メモ・AI相談
// 患者さんについて「疑問に思ったこと」を残し、必要なときにAIへ相談できる。
// AIにはお名前などの個人を特定できる情報は送らない（consult-context.ts）。判断は院長。
// ──────────────────────────────────────────────
export type KarteQuestionStatus = 'open' | 'resolved'

export interface KarteConsult {
  id: string
  askedAt: string
  /** 送った情報の種類（画面で見せる用。中身は入れない） */
  sentItems: string[]
  answer: string
  model?: string
}

export interface KarteQuestion {
  id: string
  patientId: string
  /** 疑問に思った日（yyyy-MM-dd） */
  questionDate: string
  question: string
  status: KarteQuestionStatus
  /** 解決したときの結論・メモ */
  resolution?: string
  resolvedAt?: string
  consults: KarteConsult[]
  createdAt: string
  updatedAt: string
}

// ──────────────────────────────────────────────
// 画像レポート（CDのDICOMを院のパソコンで読影して作った、画像所見レポート＝参考意見）
// PDF はクラウド（Supabase Storage の非公開バケット karte-imaging）に置き、ここには要点と場所だけを持つ。
// ──────────────────────────────────────────────
export interface ImagingEstimate {
  condition: string
  /** 読影者（AI）の主観的な見積もり（%）。統計値ではない */
  percent: number
  basis: string
}

export interface ImagingReport {
  id: string
  patientId: string
  /** 撮影日（yyyy-MM-dd。DICOMから。無ければ空） */
  studyDate: string
  /** 部位（例：右足関節） */
  region: string
  /** 検査の種類（例：['単純X線', 'MRI']） */
  modalities: string[]
  /** 種類ごとの枚数 */
  imageCounts?: Record<string, number>
  /** 撮影した施設（DICOMから） */
  institution?: string
  /** 一覧に出す一行 */
  headline: string
  /** 総括（段落ごと。**…** は強調） */
  summary: string[]
  estimates: ImagingEstimate[]
  /** 読影のときに伝えた主訴 */
  complaint: string
  /** クラウド上の場所（patientId/id.pdf） */
  storagePath: string
  /** 保存するときのファイル名 */
  fileName: string
  bytes: number
  /** 読影した者（例：Claude（AI）） */
  author: string
  /** カルテに提出した日時・提出した人 */
  submittedAt: string
  submittedBy?: string
  /** 院長が気づいたことを、AIに原画像で見直してもらった記録（古い順） */
  consults?: ImagingConsult[]
}

/** AIの見直しの見立て：気づいた所見を確認／一部を確認／確認できず／この画像では判断できない */
export type ImagingConsultVerdict = 'seen' | 'partly' | 'not_seen' | 'cannot_judge'

/**
 * 画像レポートについての相談（2026-11-23 院長の依頼）。
 * 院長が気づいたことを、院のパソコンの読影プログラムがCDを読み直し、AIが原画像のその場所を見直して答えたもの（参考意見）。
 * PDF は画像レポートと同じクラウドの非公開の場所（patientId/id.pdf）。
 */
export interface ImagingConsult {
  id: string
  /** 院長が気づいたこと */
  observation: string
  /** 場所（シリーズ・スライス・部位。任意） */
  location?: string
  verdict: ImagingConsultVerdict
  /** 一行 */
  headline: string
  /** 答え（段落ごと。**…** は強調） */
  answer: string[]
  /** 次に確かめること */
  next: string[]
  storagePath: string
  fileName: string
  bytes: number
  /** 見直した者（例：Claude（AI）） */
  author: string
  /** カルテに残した日時・残した人 */
  askedAt: string
  askedBy?: string
}

// ──────────────────────────────────────────────
// 患部の写真
// 写真そのものはクラウド（Supabase Storage の非公開バケット）に置き、ここには場所と説明だけを持つ。
// 表示・削除は院内アプリの API 経由（Basic 認証の内側）。
// ──────────────────────────────────────────────
export interface KartePhoto {
  id: string
  patientId: string
  /** 撮った日（yyyy-MM-dd） */
  takenDate: string
  /** クラウド上の場所（patientId/id.jpg） */
  storagePath: string
  /** 部位・状態などの説明（任意） */
  caption: string
  bodyRegion?: BodyRegion
  width: number
  height: number
  bytes: number
  createdAt: string
}

// ──────────────────────────────────────────────
// 来院記録
// ──────────────────────────────────────────────
export interface AttendanceRecord {
  id: string
  patientId: string
  visitDate: string
  status: 'visited' | 'cancelled' | 'no_show'
  cancelReason: string
  nextAppointmentDate: string
}

// ──────────────────────────────────────────────
// キャンセル記録
// 「予約日前」「当日」「無断」の3区分で記録し、患者ごとの累計を出す。
// ──────────────────────────────────────────────
export type CancellationKind = 'advance' | 'same_day' | 'no_show'

export const CANCELLATION_KINDS: CancellationKind[] = ['advance', 'same_day', 'no_show']

export const CANCELLATION_LABELS: Record<CancellationKind, string> = {
  advance: '予約日前キャンセル',
  same_day: '当日キャンセル',
  no_show: '無断キャンセル',
}

export const CANCELLATION_SHORT_LABELS: Record<CancellationKind, string> = {
  advance: '予約日前',
  same_day: '当日',
  no_show: '無断',
}

export const CANCELLATION_DESCRIPTIONS: Record<CancellationKind, string> = {
  advance: '予約日より前に連絡があった',
  same_day: '予約当日に連絡があった',
  no_show: '連絡なく来院されなかった',
}

/**
 * 患者さんのキャンセル回数に数えない理由。
 * こちら側の都合で「キャンセル扱い」になってしまった記録を、
 * 患者さんの実際のキャンセルと区別するために使う。
 */
export type CancellationExclusion = 'input_error' | 'clinic'

/** 表示順を固定するための一覧（理由を増やすときはここにも追加する） */
export const CANCELLATION_EXCLUSIONS: CancellationExclusion[] = ['input_error', 'clinic']

export const CANCELLATION_EXCLUSION_LABELS: Record<CancellationExclusion, string> = {
  input_error: '入力ミス',
  clinic: '院側の都合',
}

export const CANCELLATION_EXCLUSION_DESCRIPTIONS: Record<CancellationExclusion, string> = {
  input_error: '予約の入力間違い・重複登録など',
  clinic: '休診・時間変更など、院側の都合による取り消し',
}

export interface CancellationRecord {
  id: string
  patientId: string
  kind: CancellationKind
  /** 予約されていた日（yyyy-MM-dd） */
  appointmentDate: string
  /** 連絡を受けた日（無断キャンセルは空欄） */
  contactedDate: string
  reason: string
  memo: string
  createdAt: string
  /** 記録の由来。'yoyaku' は予約システム連携（省略時は手動入力） */
  source?: 'manual' | 'yoyaku'
  /**
   * 予約システム由来の記録の作られ方。
   * 'auto' … 自動取り込み（予約側でキャンセルが取り消されたら自動で取り下げる）
   * 'confirmed' … 院長が確認して記録した（同期で勝手に消さない）
   */
  origin?: 'auto' | 'confirmed'
  /** 自動取り込み元の予約番号。二重取り込みの防止と、予約側の変更への追従に使う */
  sourceReservationNo?: string
  /** 予約時間（自動取り込み時に記録。表示の手がかり用） */
  appointmentTime?: string
  /**
   * 設定するとキャンセル回数に数えない（患者さんの責任ではない記録）。
   * 未設定＝患者さんの実際のキャンセルとして数える。
   */
  excludedAs?: CancellationExclusion
}

export interface CancellationSummary {
  total: number
  advance: number
  same_day: number
  no_show: number
  /** 直近90日の件数（傾向を見るため） */
  recent90: number
  /** 最終キャンセル日（yyyy-MM-dd／無ければ空） */
  lastDate: string
  /** カウント対象外にした記録の件数（入力ミス・院側都合。totalには含めない） */
  excluded: number
}

// ──────────────────────────────────────────────
// 目標二層（本人の目標／臨床目標）— NextGen v2.0
// 患者説明モードでは「本人の目標」を最上部に置き、
// 臨床目標はその達成につながる道筋として表示する。
// ──────────────────────────────────────────────
export interface ClinicalGoal {
  id: string
  /** 例: 膝の曲がり140°、太もも筋力 反対側の90% */
  label: string
  achieved: boolean
  achievedDate?: string
}

export interface PatientGoals {
  patientId: string
  /** 本人の言葉のままの目標。例: 「サッカーの試合に出たい」「孫と旅行に行きたい」 */
  patientGoal: string
  /** 目標時期（任意・断定的な予後予測には使わない）。例: 「12月の県大会まで」 */
  targetNote: string
  /**
   * 患者さんの希望・配慮してほしいこと（任意。2026-11-02〜 カルテの上に表示）。
   * 例: 「強い刺激は苦手」「土曜の午前に通いたい」「テーピングでかぶれやすい」
   */
  patientWishes?: string
  clinicalGoals: ClinicalGoal[]
  /**
   * 次回来院時に一緒に確認すること（患者説明モードに表示される・患者向けの文で書く）。
   * SOAPカルテの自由記述はスタッフ向けのため患者画面には出さず、必ずこの欄を使う。
   */
  nextVisitNote?: string
  /**
   * 患者説明モードに表示する実写画像の選択（画像統合指示書§9「最終選択は施術者」）。
   * 未設定=診断・部位からの推奨を表示 / 'none'=画像を表示しない /
   * それ以外= condition-images.ts の conditionId
   */
  explanationImageId?: string
  updatedAt: string
}

// ──────────────────────────────────────────────
// 問題リスト（Clinical Problem List）— NextGen v2.0
// 診断名ではなく「今、何が問題か」で患者を管理する。
// ──────────────────────────────────────────────
export type ProblemStatus = 'active' | 'improving' | 'resolved' | 'monitor'

export const PROBLEM_STATUS_LABELS: Record<ProblemStatus, string> = {
  active: '要対応',
  improving: '改善中',
  resolved: '解決',
  monitor: '経過観察',
}

/** 患者説明モードで使う、患者向けのやさしい呼び方 */
export const PROBLEM_STATUS_PATIENT_LABELS: Record<ProblemStatus, string> = {
  active: 'これから取り組むところ',
  improving: '良くなってきているところ',
  resolved: '良くなったところ',
  monitor: '様子を見ているところ',
}

export interface ClinicalProblem {
  id: string
  patientId: string
  /** 例: 大腿四頭筋の筋力低下、着地動作の不安定さ、再受傷への不安 */
  label: string
  status: ProblemStatus
  note: string
  createdAt: string
  updatedAt: string
}

// ──────────────────────────────────────────────
// 患者説明書 上書き設定
// ──────────────────────────────────────────────
export interface ExplanationOverride {
  id: string
  patientId: string
  customStatusMessage: string  // 「現在の状態」の上書き（空欄なら自動生成メッセージを使用）
  customEncouragement: string  // スタッフからの応援メッセージ（空欄なら自動生成メッセージを使用）
  customNextGoal: string       // 「次の目標」の上書き（空欄ならSOAPカルテ/自動生成を使用）
  customNote: string           // 追加の一言（任意）
  updatedAt: string
}

// ──────────────────────────────────────────────
// 離脱リスク
// ──────────────────────────────────────────────
export interface RetentionRisk {
  id: string
  patientId: string
  riskLevel: RiskLevel
  riskReasons: string[]
  recommendedAction: string
  createdAt: string
}

// ──────────────────────────────────────────────
// アルゴリズム結果型
// ──────────────────────────────────────────────
export interface ImprovementScoreResult {
  total: number
  painScore: number
  romScore: number
  strengthScore: number
  specialTestScore: number
  functionalScore: number
  adherenceScore: number
  label: string
}

export interface RehabRecommendation {
  phase: RehabPhase
  priorityIssues: string[]
  recommendedExercises: string[]
  purpose: string[]
  reps: string
  frequency: string
  precautions: string[]
  stopCriteria: string[]
  nextROMAssessment: string[]
  nextStrengthAssessment: string[]
  nextSpecialTests: string[]
  therapistNote: string
  confidence: 'high' | 'medium' | 'low'
}

// フェーズラベル
export const PHASE_LABELS: Record<RehabPhase, string> = {
  1: 'Phase 1：痛みを落ち着かせる',
  2: 'Phase 2：動きを取り戻す',
  3: 'Phase 3：筋力を戻す',
  4: 'Phase 4：日常動作を安定させる',
  5: 'Phase 5：スポーツ・仕事復帰',
  6: 'Phase 6：再発予防・メンテナンス',
}

export const PHASE_SHORT_LABELS: Record<RehabPhase, string> = {
  1: '痛みを落ち着かせる',
  2: '動きを取り戻す',
  3: '筋力を戻す',
  4: '日常動作を安定させる',
  5: 'スポーツ・仕事復帰',
  6: '再発予防',
}

export const BODY_REGION_LABELS: Record<BodyRegion, string> = {
  hip: '股関節',
  knee: '膝関節',
  ankle: '足関節',
  shoulder: '肩関節',
  elbow: '肘関節',
  wrist: '手関節',
  cervical: '頚部',
  lumbar: '腰部',
  thoracic: '胸部',
  other: 'その他',
  functional: '機能評価・復帰テスト',
}

export const RISK_LABELS: Record<RiskLevel, string> = {
  low: '低',
  medium: '中',
  high: '高',
}

// ──────────────────────────────────────────────
// 問診票
// ──────────────────────────────────────────────
export interface Intake {
  id: string
  patientId: string
  intakeDate: string
  isNewInjury: boolean        // 既存患者の新しいけが

  // 主訴・経緯
  chiefComplaint: string
  injuryDate: string
  injuryMechanism: string
  firstTimeSymptoм: boolean
  previousSameInjury: boolean
  previousTreatment: string

  // 痛み（複数部位対応）
  complaints?: ComplaintEntry[]                  // 部位別NRS・症状
  painLocations: string[]                       // 全体人体図
  jointDetailLocations: Record<string, string[]> // 関節別詳細部位
  painNrs: number
  painCharacter: string[]     // 鈍痛・鋭痛・burning・しびれ・重だるい
  painTiming: string[]        // 安静時・動作時・夜間・朝方
  worseFactor: string
  betterFactor: string

  // 生活・活動
  adlDifficulty: string[]     // 歩行・階段・正座・しゃがみ・挙上 etc
  occupation: string
  sportsActivity: string
  importantGoal: string       // 患者が最も取り戻したい動作

  // 既往歴
  pastMedicalHistory: string
  currentMedications: string
  imagingResults: string

  // AI分析結果（API呼び出し後に格納）
  aiSuggestedTests?: string[]
  aiDifferentials?: string[]
  aiProtocol?: string
  aiReasoning?: string

  // 問診フローチャート結果（関節別）
  flowchartResults?: Record<string, {
    path: { question: string; answer: string }[]
    redFlag: boolean
    diagnosis: string[]
    recommendedTests: string[]
    advice: string
  }>

  // 施術者入力
  suspectedDiagnosis: string
  therapistNotes: string

  createdAt: string
}
