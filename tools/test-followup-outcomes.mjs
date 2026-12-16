// ご来院が空いている方へのご連絡：そのあと、ご予約・ご来院があったか（2026-12-15。ご連絡が効いているかを数える）
// 実行: npx tsx tools/test-followup-outcomes.mjs
// 外には送らない。データはすべて架空
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { register } from 'node:module'

const SRC = new URL('../src/', import.meta.url).href
register(
  'data:text/javascript,' +
    encodeURIComponent(
      `export async function resolve(s, c, next) { if (s.startsWith('@/')) s = ${JSON.stringify(SRC)} + s.slice(2); try { return await next(s, c) } catch (e) { if (!/\\.[a-z]+$/.test(s.split('?')[0])) return next(s + '.ts', c); throw e } }`,
    ),
)
const read = (p) => fs.readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

let passed = 0
async function test(name, fn) {
  await fn()
  passed += 1
  console.log(`  ✓ ${name}`)
}

const F = await import('../src/lib/followup-line.ts')

console.log('ご連絡のあと')

const TODAY = '2026-12-15'
const people = [
  { id: 'p-a', name: '架空 一郎', phone: '090-1111-0001', lastVisit: '2026-10-20' },
  { id: 'p-b', name: '架空 花子', phone: '09011110002', lastVisit: '2026-10-01' },
  { id: 'p-c', name: '架空 次郎', phone: '', lastVisit: '2026-11-01' },
  { id: 'p-d', name: '架空 三郎', phone: '090-1111-0004', lastVisit: '2026-09-15' },
  { id: 'p-e', name: '架空 四郎', phone: '090-1111-0005', lastVisit: '2026-12-08' },
  { id: 'p-f', name: '架空 五郎', phone: '090-1111-0006', lastVisit: '2026-08-01' },
]
const sentOn = {
  'p-a': '2026-12-01', // そのあと予約（これからの予約）
  'p-b': '2026-12-01', // 予約はキャンセル → まだ
  'p-c': '2026-12-10', // 5日前に送った・まだ何も無い → 様子を見ている
  'p-d': '2026-11-20', // 来院予定（来院した）
  'p-e': '2026-12-05', // カルテの最後のご来院が送った日より後
  'p-f': '2026-09-01', // 60日より前に送った → 数えない
  'p-x': '2026-12-01', // この端末にカルテが無い → 数えない
}
const rows = [
  { date: '2026-12-18', name: '架空　一郎', phone: '09011110001', status: '確定' },
  { date: '2026-11-25', name: '架空 一郎', phone: '09011110001', status: '来院済み' }, // 送る前 → 数えない
  { date: '2026-12-09', name: '架空 花子', phone: '090-1111-0002', status: 'キャンセル' },
  { date: '2026-12-12', name: '架空 花子', phone: '090-9999-9999', status: '確定' }, // 電話がちがう → 別の方
]
const plans = [
  { patientId: 'p-d', name: '架空 三郎', date: '2026-11-28', status: 'visited' },
  { name: '架空 次郎', date: '2026-12-20', status: 'no_show' }, // 来なかった → 数えない
]

await test('送った方ごとに、そのあとのいちばん早いご予約・ご来院の日', () => {
  const r = F.followupOutcomes(sentOn, people, rows, plans, TODAY)
  const by = Object.fromEntries(r.list.map((o) => [o.patientId, o]))
  assert.equal(by['p-a'].nextOn, '2026-12-18')
  assert.equal(by['p-b'].nextOn, null)
  assert.equal(by['p-b'].waiting, false)
  assert.equal(by['p-c'].nextOn, null)
  assert.equal(by['p-c'].waiting, true)
  assert.equal(by['p-d'].nextOn, '2026-11-28')
  assert.equal(by['p-e'].nextOn, '2026-12-08')
  assert.ok(!('p-f' in by))
  assert.ok(!('p-x' in by))
})

await test('数：送った方・あった方・様子を見ている方・まだの方', () => {
  const r = F.followupOutcomes(sentOn, people, rows, plans, TODAY)
  assert.deepEqual([r.total, r.returned, r.waiting, r.notYet], [5, 3, 1, 1])
  // 新しく送った順
  assert.equal(r.list[0].patientId, 'p-c')
})

await test('何も無いとき・日付が読めないときは数えない', () => {
  assert.deepEqual(F.followupOutcomes({}, people, rows, plans, TODAY).total, 0)
  assert.deepEqual(F.followupOutcomes({ 'p-a': '12/1' }, people, rows, plans, TODAY).total, 0)
  assert.deepEqual(F.followupOutcomes({ 'p-a': '2026-12-20' }, people, rows, plans, TODAY).total, 0)
})

await test('つなぎ：API はカルテの ID ごとのご連絡の日を返し、画面は「ご連絡のあと」を出す（予約の表は13日先まで読む）', () => {
  assert.match(read('src/app/api/marketing/line/followup/route.ts'), /sentOn: Object\.fromEntries/)
  const page = read('src/app/(app)/marketing/line/followup/page.tsx')
  assert.match(page, /followupOutcomes\(sentOn, base\.people, feedRows, getVisitPlans\(\), today\)/)
  assert.match(page, /days=14&back=60/)
  assert.match(page, /ご連絡のあと（この\{FOLLOWUP_OUTCOME_DAYS\}日に送った方）/)
})

console.log(`\n${passed} 件 OK`)
