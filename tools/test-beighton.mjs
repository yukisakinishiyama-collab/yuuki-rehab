// 全身関節弛緩性（Beighton score）の試験：点数・目安（大人 5点・子ども 6点）・保存の形・まとめの文・AI相談の要約（データはすべて架空）
// 実行: npx tsx tools/test-beighton.mjs
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { register } from 'node:module'
const SRC = new URL('../src/', import.meta.url).href
register(
  'data:text/javascript,' +
    encodeURIComponent(
      `export async function resolve(s, c, next) { if (s.startsWith('@/')) s = ${JSON.stringify(SRC)} + s.slice(2); try { return await next(s, c) } catch (e) { if (!/\\.[a-z]+$/.test(s.split('?')[0])) return next(s + '.ts', c); throw e } }`,
    ),
)

const root = new URL('../', import.meta.url)
const D = await import(new URL('src/data/beighton.ts', root).href)
const B = await import(new URL('src/lib/karte/beighton.ts', root).href)
const C = await import(new URL('src/lib/karte/consult-context.ts', root).href)
const F = await import(new URL('src/lib/karte/followup.ts', root).href)

let passed = 0
function test(name, fn) {
  fn()
  passed += 1
  console.log(`  ✓ ${name}`)
}

/** 該当の所だけを書いた記録を作る（ほかは「該当しない」） */
function rec(yes = [], na = [], note) {
  const r = B.emptyBeighton()
  for (const k of yes) r.items[k] = 'yes'
  for (const k of na) r.items[k] = 'na'
  if (note !== undefined) r.note = note
  return r
}
const ADULT = { birthDate: '1990-05-05', date: '2026-12-21' }
const CHILD = { birthDate: '2014-04-01', date: '2026-12-21' }
const NOAGE = { birthDate: '', date: '2026-12-21' }

test('9か所（右・左の小指・親指・肘・膝と前屈）。key はカルテの保存値で、この順', () => {
  assert.deepEqual(D.BEIGHTON_ITEM_KEYS, ['pinky_r', 'pinky_l', 'thumb_r', 'thumb_l', 'elbow_r', 'elbow_l', 'knee_r', 'knee_l', 'trunk'])
  assert.deepEqual(D.BEIGHTON_MANEUVERS.map((m) => m.items.length), [2, 2, 2, 2, 1])
  for (const k of D.BEIGHTON_ITEM_KEYS) assert.ok(D.BEIGHTON_ITEM_LABELS[k], k)
})

test('区切りは大人 5点・子ども 6点（Juul-Kristensen 2017）。18歳から大人', () => {
  assert.deepEqual({ ...D.BEIGHTON_CUTOFF }, { adult: 5, child: 6 })
  assert.equal(D.BEIGHTON_ADULT_AGE, 18)
  const jk = D.BEIGHTON_SOURCES.find((s) => s.pmid === '28306223')
  assert.ok(jk && /5点/.test(jk.found) && /6点/.test(jk.found), '区切りの出どころの文献に、5点・6点が書いてある')
})

test('文献：PMID・DOI・確かめた範囲があり、確かめられないことも出す', () => {
  assert.ok(D.BEIGHTON_SOURCES.length >= 3)
  for (const s of D.BEIGHTON_SOURCES) {
    assert.match(s.pmid, /^\d+$/)
    assert.match(s.doi, /^10\./)
    assert.ok(['fulltext', 'abstract'].includes(s.checked), s.label)
    assert.ok(s.found.length > 20, s.label)
  }
  assert.ok(D.BEIGHTON_UNVERIFIED.length > 0)
  assert.ok(D.BEIGHTON_UNVERIFIED.some((t) => /10°/.test(t)), '肘・膝の 10° は確かめられていないと書く')
})

test('言い方：診断・陽性と決めつけない、治ることを約束しない', () => {
  const words = [
    ...D.BEIGHTON_MANEUVERS.flatMap((m) => [m.label, m.how]),
    ...D.BEIGHTON_NOTES,
  ].join('\n')
  for (const ng of ['陽性', '診断', '治り', '治る', '改善します', '必ず']) assert.ok(!words.includes(ng), ng)
  const texts = [B.beightonVerdict(rec(), ADULT).text, B.beightonVerdict(rec(D.BEIGHTON_ITEM_KEYS), ADULT).text]
  for (const t of texts) assert.ok(!/陽性|陰性|診断/.test(t), t)
})

test('測り始めは全部「該当しない」（0点）。押すたびに − → ✓ → 測れず → −', () => {
  const r = B.emptyBeighton()
  assert.equal(r.v, 1)
  assert.equal(B.beightonScore(r).score, 0)
  assert.equal(B.nextMark('no'), 'yes')
  assert.equal(B.nextMark('yes'), 'na')
  assert.equal(B.nextMark('na'), 'no')
})

test('点数＝該当の数。測れなかった所は点に入れず、別に数える', () => {
  const s = B.beightonScore(rec(['trunk', 'pinky_l', 'pinky_r'], ['knee_r']))
  assert.equal(s.score, 3)
  assert.equal(s.na, 1)
  assert.deepEqual(s.positives, ['pinky_r', 'pinky_l', 'trunk'], '並びは右小指 → … → 前屈')
  assert.deepEqual(s.missing, ['knee_r'])
})

test('年齢は測った日の満年齢（誕生日の前日までは1つ下）', () => {
  assert.equal(B.ageOn('2008-12-22', '2026-12-21'), 17)
  assert.equal(B.ageOn('2008-12-21', '2026-12-21'), 18)
  assert.equal(B.ageOn('', '2026-12-21'), null)
  assert.equal(B.ageOn('1990/05/05', '2026-12-21'), null)
  assert.equal(B.ageOn('2030-01-01', '2026-12-21'), null, '測った日より後の生年月日は分からない扱い')
})

test('大人：5点以上で目安以上、4点で目安未満', () => {
  const five = B.beightonVerdict(rec(['pinky_r', 'pinky_l', 'thumb_r', 'thumb_l', 'trunk']), ADULT)
  assert.equal(five.level, 'meets')
  assert.equal(five.group, 'adult')
  assert.equal(five.cutoff, 5)
  assert.match(five.text, /大人 5点）以上/)
  assert.equal(B.beightonVerdict(rec(['pinky_r', 'pinky_l', 'thumb_r', 'thumb_l']), ADULT).level, 'below')
})

test('子ども（18歳未満）：6点以上で目安以上、5点は目安未満。18歳の誕生日から大人の区切り', () => {
  const five = rec(['pinky_r', 'pinky_l', 'thumb_r', 'thumb_l', 'trunk'])
  const six = rec(['pinky_r', 'pinky_l', 'thumb_r', 'thumb_l', 'elbow_r', 'trunk'])
  assert.equal(B.beightonVerdict(five, CHILD).level, 'below')
  assert.equal(B.beightonVerdict(six, CHILD).level, 'meets')
  assert.equal(B.beightonVerdict(five, CHILD).group, 'child')
  assert.equal(B.beightonVerdict(five, { birthDate: '2008-12-22', date: '2026-12-21' }).level, 'below', '17歳は子どもの区切り')
  assert.equal(B.beightonVerdict(five, { birthDate: '2008-12-21', date: '2026-12-21' }).level, 'meets', '18歳の誕生日から大人の区切り')
})

test('測れなかった所があって、まだ届くかもしれないときは「決められない」。全部該当でも届かなければ「目安未満」', () => {
  const four1 = rec(['pinky_r', 'pinky_l', 'thumb_r', 'thumb_l'], ['knee_r'])
  assert.equal(B.beightonVerdict(four1, ADULT).level, 'undetermined')
  assert.match(B.beightonVerdict(four1, ADULT).text, /決められない/)
  const three1 = rec(['pinky_r', 'pinky_l', 'thumb_r'], ['knee_r'])
  assert.equal(B.beightonVerdict(three1, ADULT).level, 'below')
  const five1 = rec(['pinky_r', 'pinky_l', 'thumb_r', 'thumb_l', 'trunk'], ['knee_r'])
  assert.equal(B.beightonVerdict(five1, ADULT).level, 'meets', 'すでに届いていれば、測れない所があっても目安以上')
})

test('生年月日が分からないとき：大人・子どもの両方で同じ答えのときだけ決める', () => {
  assert.equal(B.beightonVerdict(rec(['pinky_r', 'pinky_l', 'thumb_r', 'thumb_l', 'elbow_r', 'trunk']), NOAGE).level, 'meets')
  assert.equal(B.beightonVerdict(rec(['pinky_r', 'pinky_l', 'thumb_r', 'thumb_l']), NOAGE).level, 'below')
  const five = B.beightonVerdict(rec(['pinky_r', 'pinky_l', 'thumb_r', 'thumb_l', 'trunk']), NOAGE)
  assert.equal(five.level, 'undetermined')
  assert.equal(five.group, null)
  assert.match(five.text, /生年月日/)
})

test('保存の形：ほかの端末からの値をそろえる（知らない印は外す・足りない所は「該当しない」・形が合わなければ持たない）', () => {
  assert.equal(B.normalizeBeighton(undefined), null)
  assert.equal(B.normalizeBeighton('6/9'), null)
  assert.equal(B.normalizeBeighton({ items: {} }), null)
  assert.equal(B.normalizeBeighton({ items: { pinky_r: 'positive' } }), null)
  const n = B.normalizeBeighton({ v: 1, items: { pinky_r: 'yes', knee_l: 'na', elbow_r: 'maybe' }, note: '  角度計を使用  ' })
  assert.equal(n.items.pinky_r, 'yes')
  assert.equal(n.items.knee_l, 'na')
  assert.equal(n.items.elbow_r, 'no')
  assert.equal(n.items.trunk, 'no')
  assert.equal(n.note, '角度計を使用')
  assert.equal(B.normalizeBeighton({ items: { trunk: 'no' }, note: 'あ'.repeat(500) }).note.length, B.BEIGHTON_NOTE_MAX)
  assert.equal(B.beightonForSave(null), undefined, '「やめる」にしたら記録に持たない')
  const saved = B.beightonForSave(rec([], [], '   '))
  assert.ok(saved && !('note' in saved), '空のひとことは持たない')
  assert.equal(B.beightonScore(saved).score, 0, '全部「該当しない」も 0点の記録として残る')
})

test('まとめの文：点数・所・測れず・目安・ひとこと', () => {
  const r = rec(['pinky_r', 'pinky_l', 'elbow_r', 'elbow_l', 'knee_r', 'trunk'], ['knee_l'], '右膝は角度計')
  assert.equal(B.beightonScoreText(r), 'Beighton 6/9（右小指・左小指・右肘・左肘・右膝・前屈）　測れず：左膝')
  const s = B.beightonSummary(r, ADULT)
  assert.match(s, /^Beighton 6\/9/)
  assert.match(s, /目安（大人 5点）以上/)
  assert.match(s, /右膝は角度計$/)
  assert.equal(B.beightonScoreText(rec()), 'Beighton 0/9')
})

test('前回の記録：日付がいちばん新しい Beighton（測っていない日・形の合わない値は飛ばす）', () => {
  const notes = [
    { visitDate: '2026-12-01', createdAt: '2026-12-01T01:00:00Z', beighton: rec(['trunk']) },
    { visitDate: '2026-12-10', createdAt: '2026-12-10T01:00:00Z', beighton: rec(['pinky_r', 'pinky_l']) },
    { visitDate: '2026-12-15', createdAt: '2026-12-15T01:00:00Z' },
    { visitDate: '2026-12-20', createdAt: '2026-12-20T01:00:00Z', beighton: { items: 'x' } },
  ]
  const last = B.latestBeighton(notes)
  assert.equal(last.date, '2026-12-10')
  assert.equal(B.beightonScore(last.record).score, 2)
  assert.equal(B.latestBeighton([{ visitDate: '2026-12-15', createdAt: '' }]), null)
})

const baseNote = {
  id: 's1', patientId: 'p1', visitDate: '2026-12-21', visitNumber: 1, painToday: 3, changeFromLast: '', adlDifficulty: '',
  homeExerciseAdherence: 'unknown', patientConcern: '', patientGoalToday: '', romFindings: '', strengthFindings: '', specialTestFindings: '',
  tenderness: '', swelling: false, heat: false, gait: '', singleLegStance: '', squat: '', therapistObservation: '', improvements: '',
  remainingIssues: '', priorityIssue: '', currentPhase: 2, visitFrequencyAppropriate: true, exerciseLoadAppropriate: true,
  physicianReferralNeeded: false, treatmentToday: '', nextGoal: '', homeExercise: '', forbiddenMovements: '', recommendedFrequency: '',
  nextReassessment: '', createdAt: '2026-12-21T01:00:00Z',
}

test('AI相談の要約：O に点数と所だけ（ひとことは送らない）。測っていない日は出さない', () => {
  const withB = { ...baseNote, beighton: rec(['pinky_r', 'trunk'], [], '架空のひとこと') }
  const item = C.soapItem([withB])
  assert.match(item.text, /O 全身関節弛緩性: Beighton 2\/9（右小指・前屈）/)
  assert.ok(!item.text.includes('架空のひとこと'))
  assert.ok(!C.soapItem([baseNote]).text.includes('全身関節弛緩性'))
})

test('経過（前回から）にしても、前回の Beighton は引き継がない（測った日だけ記録）', () => {
  const c = F.carryForward({ ...baseNote, beighton: rec(['trunk']) })
  assert.ok(!('beighton' in c))
  const form = readFileSync(new URL('src/components/rehab-management/SOAPForm.tsx', root), 'utf8')
  assert.match(form, /beighton: null,/, '初めの値は「測らない」')
  assert.match(form, /beighton: beightonForSave\(form\.beighton\)/, '保存は形をそろえてから')
})

test('紹介状の下書きにも、測った日だけ点数と所を1行（ひとことは送らない）', () => {
  const route = readFileSync(new URL('src/app/api/referral-generate/route.ts', root), 'utf8')
  assert.match(route, /beightonLine\(s\.beighton\)/)
  assert.match(route, /beightonScoreText\(r\)/)
  assert.ok(!/r\.note/.test(route))
})

console.log(`\n${passed} 件すべて通過`)
