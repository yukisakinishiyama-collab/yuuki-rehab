// 経営方針（90日計画）の自動の提案：候補 → 実働できる形 → 院長の承認 → 実行
// 2026-12-18 院長「アプリの経営政策から実働できるように自動化の流れを作成してください」
// 「解決策の候補をだして実働できる段階まで自動で行い最終承認の確認だけは私に連絡」
// 実行: npx tsx tools/test-strategy-actions.mjs
// 外には送らない（fetch を差しかえて LINE の返事をまねる）。KV は一時フォルダのファイル。AI は使わない。データはすべて架空
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { register } from 'node:module'

const SRC = new URL('../src/', import.meta.url).href
register(
  'data:text/javascript,' +
    encodeURIComponent(
      `export async function resolve(s, c, next) { if (s.startsWith('@/')) s = ${JSON.stringify(SRC)} + s.slice(2); try { return await next(s, c) } catch (e) { if (!/\\.[a-z]+$/.test(s.split('?')[0])) return next(s + '.ts', c); throw e } }`,
    ),
)
const root = new URL('../', import.meta.url)
const imp = (p) => import(new URL(p, root).href)
const read = (p) => fs.readFileSync(new URL(p, root), 'utf8')

let passed = 0
async function test(name, fn) {
  await fn()
  passed += 1
  console.log(`  ✓ ${name}`)
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'strategy-actions-'))
const cwd = process.cwd()
process.chdir(dir)
const realFetch = globalThis.fetch
const saved = { ...process.env }
for (const k of Object.keys(process.env)) if (/^(SUPABASE|NEXT_PUBLIC_SUPABASE|LINE_API_BASE_URL|MARKETING_|ANTHROPIC|OWNER_EMAIL|RESEND|STRATEGY_ACTIONS|RESERVATION_)/.test(k)) delete process.env[k]
process.env.LINE_CHANNEL_ACCESS_TOKEN = 'line-token'
process.env.RESERVATION_NOTIFY_LINE_USER_ID = 'U00000000000000000000000000000000'

const pushed = []
globalThis.fetch = async (url, init = {}) => {
  const u = String(url)
  if (u.includes('/v2/bot/message/push')) {
    pushed.push(JSON.parse(init.body))
    return new Response('{}', { status: 200 })
  }
  if (u.includes('/v2/bot/message/quota/consumption')) return new Response(JSON.stringify({ totalUsage: 10 }), { status: 200 })
  if (u.includes('/v2/bot/message/quota')) return new Response(JSON.stringify({ type: 'limited', value: 200 }), { status: 200 })
  return new Response('not found', { status: 404 })
}

try {
  const D = await imp('src/data/keiei-strategy.ts')
  const PL = await imp('src/data/keiei-strategy-plans.ts')
  const A = await imp('src/lib/marketing/strategy-actions.ts')
  const P = await imp('src/lib/marketing/pdca.ts')
  const C = await imp('src/lib/marketing/compliance.ts')
  const T = await imp('src/lib/marketing/theme-library.ts')
  const AP = await imp('src/lib/marketing/autopilot-planner.ts')

  const allTasks = D.STRATEGY_PHASES.flatMap((p) => p.tasks)
  const base = { visits30: 300, sales30: 1_200_000, selfSales30: 80_000, bookings30: 40, newBookings30: 8, clicks30: 60, follows30: 10, gone: 5 }
  const emptyProgress = { startDate: null, done: {}, reviews: {} }
  const item = (over) => ({
    id: 'item000001',
    createdAt: '2026-11-01T00:00:00.000Z',
    updatedAt: '2026-11-01T00:00:00.000Z',
    status: 'doing',
    title: '架空の施策',
    purpose: '',
    hypothesis: '',
    metric: 'manual',
    target: 3,
    start: '2026-12-01',
    end: '2026-12-31',
    actions: [],
    logs: [],
    manual: [],
    ...over,
  })
  const input = (over = {}) => ({ today: '2026-12-21', progress: emptyProgress, items: [], checks: {}, base, monthSales: null, newBookingsPrev30: null, proposed: {}, ...over })

  console.log('下書き（経営方針のやること → 施策）')
  await test('経営方針のやること10個すべてに、すぐ始められる施策の下書きがある（形・数字・広告の決まり）', () => {
    assert.equal(allTasks.length, 10)
    for (const t of allTasks) {
      const make = PL.TASK_PLANS[t.id]
      assert.ok(make, `下書きが無い：${t.id}`)
      const d = make(base)
      assert.ok(P.isMetricKey(d.metric), t.id)
      assert.ok(d.target > 0 && Number.isInteger(d.target), t.id)
      assert.ok(d.days >= 7 && d.days <= 60, t.id)
      assert.ok(d.actions.length >= 3 && d.actions.length <= 6, t.id)
      assert.ok(d.title.length <= 30, `題が長い：${t.id}`)
      const text = [d.title, d.purpose, d.hypothesis, ...d.actions].join('\n')
      assert.deepEqual(C.findViolations(text), [], `広告の決まり：${t.id}`)
      // 患者さんへ自動で送る「やること」は入れない
      assert.doesNotMatch(text, /一斉配信|全員に送|自動で送/, t.id)
    }
    // 下書きのほうに、方針に無い id が無い
    assert.deepEqual(Object.keys(PL.TASK_PLANS).sort(), allTasks.map((t) => t.id).sort())
  })
  await test('大人・中高年の方に向けた発信の題材は、自動の下書きの題材集にあり、方針のやることにつながる', () => {
    assert.ok(allTasks.some((t) => t.id === PL.CONTENT_FOCUS_TASK))
    const ids = new Set(T.THEME_LIBRARY.map((t) => t.id))
    for (const id of PL.CONTENT_FOCUS_THEMES) assert.ok(ids.has(id), id)
  })

  console.log('課題を選ぶ')
  await test('1日目がまだなら「1日目を決める」（次の月曜）だけを出し、やることは出さない', () => {
    const r = A.pickIssues(input({ today: '2026-12-18' }))
    assert.equal(r.length, 1)
    assert.equal(r[0].kind, 'start')
    assert.equal(r[0].startDate, '2026-12-21')
    assert.equal(A.nextMonday('2026-12-21'), '2026-12-21')
  })
  await test('35日目：遅れている1段階目のやることを先に、3件まで', () => {
    const progress = { startDate: '2026-11-17', done: { 'p1-service': '2026-11-20' }, reviews: {} }
    const r = A.pickIssues(input({ progress }))
    assert.equal(r.length, 3)
    assert.deepEqual(r.map((x) => x.taskId), ['p1-price', 'p1-format', 'p1-web'])
    assert.match(r[0].why, /が過ぎて、まだです（いま35日目）/)
    assert.ok(r.every((x) => x.planStart === '2026-12-21'))
  })
  await test('済んだ・同じやることの施策が進んでいる・見送ってまもないやることは出さない', () => {
    const progress = { startDate: '2026-11-17', done: { 'p1-service': '2026-11-20' }, reviews: {} }
    const items = [item({ strategyTask: 'p1-price' })]
    const r = A.pickIssues(input({ progress, items, proposed: { 'task:p1-format': '2026-12-14' } }))
    assert.deepEqual(r.map((x) => x.taskId), ['p1-web', 'p2-passport', 'p2-content'])
    // 21日たてば、もう一度出す
    const later = A.pickIssues(input({ progress, items, proposed: { 'task:p1-format': '2026-11-30' } }))
    assert.equal(later[0].taskId, 'p1-format')
  })
  await test('期間が終わった施策の振り返りを、やることより先に出す', () => {
    const progress = { startDate: '2026-11-17', done: {}, reviews: {} }
    const ended = item({ id: 'ended00001', title: '初めての方の予約を増やす', end: '2026-12-15', metric: 'newBookings', target: 10 })
    const checks = { ended00001: { actual: 6, progress: 0.6, noData: false } }
    const r = A.pickIssues(input({ progress, items: [ended], checks }))
    assert.equal(r[0].kind, 'review')
    assert.equal(r[0].itemId, 'ended00001')
    assert.match(r[0].why, /6件（目標 10件の60%）/)
    // 見送って7日のうちは出さない
    const again = A.pickIssues(input({ progress, items: [ended], checks, proposed: { 'review:ended00001': '2026-12-18' } }))
    assert.ok(!again.some((x) => x.kind === 'review'))
  })
  await test('進行中の施策が4つ以上なら、新しい施策は出さない（振り返りだけ）', () => {
    const progress = { startDate: '2026-11-17', done: {}, reviews: {} }
    const items = [1, 2, 3, 4].map((n) => item({ id: `run0000${n}0`, title: `進行中${n}` }))
    const r = A.pickIssues(input({ progress, items }))
    assert.equal(r.length, 0)
  })
  await test('始める前の週は、最初の段階のやることを1日目から始める形で出す', () => {
    const progress = { startDate: '2026-12-28', done: {}, reviews: {} }
    const r = A.pickIssues(input({ progress }))
    assert.deepEqual(r.map((x) => x.taskId), ['p1-service', 'p1-price', 'p1-format'])
    assert.ok(r.every((x) => x.planStart === '2026-12-28'))
    // 7日より先なら、まだ出さない
    assert.equal(A.pickIssues(input({ progress: { ...progress, startDate: '2027-01-11' } })).length, 0)
  })
  await test('90日が終わったら、やることは出さない', () => {
    const r = A.pickIssues(input({ progress: { startDate: '2026-09-01', done: {}, reviews: {} } }))
    assert.equal(r.length, 0)
  })
  await test('今月の売上のペースが目標の9割を下回ったら「数字の手当て」（同じ数字の施策が進んでいれば出さない）', () => {
    const progress = { startDate: '2026-11-17', done: Object.fromEntries(allTasks.map((t) => [t.id, '2026-12-01'])), reviews: {} }
    const low = { sales: 500_000, asOf: '2026-12-15' }
    const r = A.pickIssues(input({ progress, monthSales: low }))
    assert.equal(r.length, 1)
    assert.equal(r[0].key, 'kpi:sales')
    assert.match(r[0].why, /月 1,033,333円/)
    assert.deepEqual(A.salesPace({ sales: 100_000, asOf: '2026-12-05' }), null)
    assert.equal(A.pickIssues(input({ progress, monthSales: { sales: 900_000, asOf: '2026-12-15' } })).length, 0)
    assert.equal(A.pickIssues(input({ progress, monthSales: low, items: [item({ metric: 'visits', start: '2026-12-15' })] })).length, 0)
  })
  await test('初めての方の予約が前の30日より2割以上減ったら「数字の手当て」', () => {
    const progress = { startDate: '2026-11-17', done: Object.fromEntries(allTasks.map((t) => [t.id, '2026-12-01'])), reviews: {} }
    const r = A.pickIssues(input({ progress, base: { ...base, newBookings30: 5 }, newBookingsPrev30: 10 }))
    assert.equal(r[0].key, 'kpi:newcomers')
    assert.match(r[0].why, /5件（その前の30日は 10件。50% 減）/)
    assert.equal(A.pickIssues(input({ progress, base: { ...base, newBookings30: 1 }, newBookingsPrev30: 3 })).length, 0)
  })

  console.log('お願い・ボタン・期限')
  await test('毎週のお願いは月曜の9〜12時、その日に1回だけ', () => {
    assert.equal(A.weeklyDue(new Date('2026-12-21T00:30:00Z'), undefined), true)
    assert.equal(A.weeklyDue(new Date('2026-12-21T00:30:00Z'), '2026-12-21'), false)
    assert.equal(A.weeklyDue(new Date('2026-12-20T23:59:00Z'), undefined), false)
    assert.equal(A.weeklyDue(new Date('2026-12-21T03:00:00Z'), undefined), false)
    assert.equal(A.weeklyDue(new Date('2026-12-22T00:30:00Z'), undefined), false)
  })
  await test('ボタンの中身は形を確かめて読む', () => {
    assert.deepEqual(A.parseStrategyPostback(A.strategyPostback('ok', 'abcDEF123_-x', 'all')), { action: 'ok', id: 'abcDEF123_-x', target: 'all' })
    assert.deepEqual(A.parseStrategyPostback('sp:no:abcDEF123_-x:2'), { action: 'no', id: 'abcDEF123_-x', target: 2 })
    assert.equal(A.parseStrategyPostback('sp:ok:short:all'), null)
    assert.equal(A.parseStrategyPostback('fu:ok:abcDEF123_-x:all'), null)
    assert.equal(A.parseStrategyPostback('sp:run:abcDEF123_-x:all'), null)
  })
  await test('承認が遅れたら、承認の日から同じ日数で始める', () => {
    assert.deepEqual(A.shiftPlan({ start: '2026-12-21', end: '2027-01-19' }, '2026-12-18'), { start: '2026-12-21', end: '2027-01-19' })
    assert.deepEqual(A.shiftPlan({ start: '2026-12-21', end: '2027-01-19' }, '2026-12-24'), { start: '2026-12-24', end: '2027-01-22' })
  })

  console.log('サーバー（KV は一時フォルダ・AI なし・LINE はまね）')
  const { kvSet } = await imp('src/lib/marketing/kv-store-server.ts')
  const S = await imp('src/lib/marketing/strategy-actions-server.ts')
  const PS = await imp('src/lib/marketing/pdca-server.ts')
  const KS = await imp('src/lib/marketing/keiei-strategy-server.ts')
  const monday = new Date('2026-12-21T00:30:00Z')

  await kvSet('keiei:strategy', { startDate: '2026-11-17', done: { 'p1-service': '2026-11-20' }, reviews: {} })
  await kvSet('keiei:pdca', {
    items: [item({ id: 'ended00001', title: '評価の項目をそろえる', end: '2026-12-15', strategyTask: 'p1-format', manual: [{ at: '2026-12-10', value: 2 }] })],
  })

  let batchId = ''
  await test('月曜の朝：候補を施策の形に整えて、院長の LINE へ承認のお願いを1通（ボタンつき）', async () => {
    const r = await S.sendWeeklyStrategyProposals(monday)
    assert.equal(r.sent, true, r.reason)
    assert.equal(r.count, 3)
    assert.equal(pushed.length, 1)
    const [msg] = pushed
    assert.equal(msg.to, 'U00000000000000000000000000000000')
    const text = msg.messages[0].text
    assert.match(text, /承認のお願い/)
    assert.match(text, /35日目/)
    assert.match(text, /【振り返り】施策「評価の項目をそろえる」を振り返る/)
    assert.match(text, /【方針のやること】料金体系を決める/)
    assert.match(text, /患者さんへは何も送りません/)
    const card = JSON.stringify(msg.messages[1])
    assert.match(card, /sp:ok:[A-Za-z0-9_-]+:all/)
    assert.match(card, /sp:pick:/)
    assert.match(card, /sp:no:/)
    const store = await S.getActionsStore()
    batchId = store.batches[0].id
    assert.equal(store.batches[0].notified.delivered, true)
    // 計画は、そのまま施策として始められる形
    const plan = store.batches[0].proposals.find((p) => p.kind === 'task').plan
    assert.equal(plan.start, '2026-12-21')
    assert.ok(plan.actions.length >= 3)
  })
  await test('同じ月曜にもう一度動いても、重ねて送らない', async () => {
    const r = await S.sendWeeklyStrategyProposals(new Date('2026-12-21T01:30:00Z'))
    assert.equal(r.sent, false)
    assert.equal(pushed.length, 1)
  })
  await test('「1つずつ選ぶ」は、候補ごとのカードを返す（何も実行しない）', async () => {
    const r = await S.handleStrategyPostback(`sp:pick:${batchId}:all`, monday)
    assert.equal(r.length, 2)
    assert.match(JSON.stringify(r[1]), new RegExp(`sp:ok:${batchId}:0`))
    assert.equal((await PS.listItems()).length, 1)
  })
  await test('全部承認：施策が始まり、振り返りが残り、つながる方針のやることが済みになる', async () => {
    const r = await S.handleStrategyPostback(`sp:ok:${batchId}:all`, monday)
    assert.match(r[0], /✅/)
    const items = await PS.listItems()
    assert.equal(items.length, 3)
    const ended = items.find((i) => i.id === 'ended00001')
    assert.equal(ended.status, 'done')
    assert.ok(ended.review && ended.review.decision)
    const started = items.filter((i) => i.id !== 'ended00001')
    assert.ok(started.every((i) => i.status === 'doing' && i.start === '2026-12-21' && i.strategyTask && i.origin.concern.startsWith('経営方針の自動の提案')))
    const progress = await KS.getStrategyProgress()
    if (ended.review.decision !== 'stop') assert.equal(progress.done['p1-format'], '2026-12-21')
    // もう一度押しても、2回は実行しない
    const again = await S.handleStrategyPostback(`sp:ok:${batchId}:all`, monday)
    assert.match(again[0], /すべて対応済み/)
    assert.equal((await PS.listItems()).length, 3)
  })
  await test('進んでいる施策のやることは、次の候補に出さない。見送ったものは21日出さない', async () => {
    const r = await S.buildBatch('page', new Date('2026-12-22T01:00:00Z'))
    assert.ok(r.batch)
    const keys = r.batch.proposals.map((p) => p.key)
    for (const p of (await PS.listItems()).filter((i) => i.strategyTask)) assert.ok(!keys.includes(`task:${p.strategyTask}`), p.strategyTask)
    const d = await S.decideProposals(r.batch.id, 'no', 0, new Date('2026-12-22T01:05:00Z'))
    assert.equal(d.ok, true)
    assert.equal(d.acted[0].status, 'declined')
    const declinedKey = d.acted[0].key
    // 別の日に作り直しても、見送ったものは出ない（前の承認待ちは期限切れになる）
    const r2 = await S.buildBatch('page', new Date('2026-12-23T01:00:00Z'))
    assert.ok(!r2.batch || !r2.batch.proposals.some((p) => p.key === declinedKey))
    const store = await S.getActionsStore()
    const old = store.batches.find((b) => b.id === r.batch.id)
    assert.ok(old.proposals.every((p) => p.status !== 'pending'))
  })
  await test('7日を過ぎたお願いのボタンでは、何も変えない', async () => {
    const store = await S.getActionsStore()
    const latest = store.batches[0]
    const r = await S.handleStrategyPostback(`sp:ok:${latest.id}:all`, new Date(Date.parse(latest.createdAt) + 8 * 86_400_000))
    assert.match(r[0], /期限が切れています|すべて対応済み/)
  })
  await test('止めるときは STRATEGY_ACTIONS=off（毎週のお願いを出さない）', async () => {
    process.env.STRATEGY_ACTIONS = 'off'
    const r = await S.sendWeeklyStrategyProposals(new Date('2026-12-28T00:30:00Z'))
    assert.equal(r.sent, false)
    assert.equal(r.reason, '止めています')
    delete process.env.STRATEGY_ACTIONS
  })
  await test('「大人・中高年の方に向けた発信」の施策が進む週は、その題材を先に選ぶ', async () => {
    const items = await PS.listItems()
    await PS.saveItems([PS.newPdcaItem({ title: '発信', purpose: '', hypothesis: '', metric: 'newBookings', target: 3, start: '2027-01-04', end: '2027-02-02', actions: ['a'], strategyTask: 'p2-content' }), ...items])
    assert.deepEqual(await S.strategyFocusThemes('2027-01-04'), PL.CONTENT_FOCUS_THEMES)
    assert.deepEqual(await S.strategyFocusThemes('2026-12-21'), [])
    // 題材えらび：まだ使っていない題材のうち、先に選ぶ題材を優先。最近使った題材を、使っていない題材より先にはしない
    const lib = T.THEME_LIBRARY.filter((t) => t.category === 'expertise')
    const pick = (recent, prefer) => AP.pickThemes(lib, ['expertise'], recent, 6, 'seed', prefer)[0].id
    const unusedPreferred = pick([], ['knee-pain'])
    assert.equal(unusedPreferred, 'knee-pain')
    assert.notEqual(pick(['knee-pain'], ['knee-pain']), 'knee-pain')
  })
  await test('PDCA の画面で振り返って完了にしても、つながる方針のやることが済みになる（やめる、のときはならない）', async () => {
    assert.equal(await S.markTaskDoneFromItem({ strategyTask: 'p2-report', status: 'done', review: { decision: 'stop' } }, '2026-12-30'), false)
    assert.equal(await S.markTaskDoneFromItem({ strategyTask: 'p2-report', status: 'done', review: { decision: 'adjust' } }, '2026-12-30'), true)
    assert.equal((await KS.getStrategyProgress()).done['p2-report'], '2026-12-30')
    assert.equal(await S.markTaskDoneFromItem({ strategyTask: 'nope', status: 'done', review: { decision: 'continue' } }, '2026-12-30'), false)
    assert.match(read('src/app/api/marketing/pdca/route.ts'), /markTaskDoneFromItem\(next\)/)
  })

  console.log('つなぎこみ')
  await test('LINE のボタンは院長の LINE からのときだけ処理し、毎時の見回りが毎週のお願いを出す・画面と API は院長だけ', () => {
    const webhook = read('src/app/api/marketing/line/webhook/route.ts')
    const block = webhook.slice(webhook.indexOf('data.startsWith(STRATEGY_POSTBACK_PREFIX)'))
    assert.match(block.slice(0, 400), /isOwnerLineUser\(userId\)/)
    assert.match(read('src/app/api/marketing/jobs/run/route.ts'), /sendWeeklyStrategyProposals\(\)/)
    const route = read('src/app/api/marketing/keiei/strategy/actions/route.ts')
    assert.equal((route.match(/requireAdmin\(request\)/g) ?? []).length, 2)
    assert.doesNotMatch(read('src/proxy.ts').match(/RECEPTION_PATHS[\s\S]*?\]/)?.[0] ?? '', /keiei/)
    assert.match(read('src/app/(app)/marketing/sales/strategy/page.tsx'), /<StrategyProposals /)
    assert.match(read('src/lib/marketing/autopilot-server.ts'), /strategyFocusThemes\(week\)/)
  })

  console.log(`\n${passed} 件 OK`)
} finally {
  globalThis.fetch = realFetch
  process.chdir(cwd)
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]
  Object.assign(process.env, saved)
  fs.rmSync(dir, { recursive: true, force: true })
}
