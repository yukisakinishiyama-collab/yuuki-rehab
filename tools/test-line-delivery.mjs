// 公式LINE のお知らせが、ほんとうに届いているかの見張り（2026-12-15）
// 12/11〜12/14 に月の通数を使い切っていて、前日のお知らせが LINE で1件も届かず、だれも気づけなかった
// 実行: npx tsx tools/test-line-delivery.mjs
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

const D = await import('../src/lib/line-delivery.ts')

console.log('公式LINE のお知らせの見張り')

const LIMIT_ERR = 'HTTP 429 {"message":"You have reached your monthly limit."}'

await test('LINE の「今月の通数を使い切った」を見分ける', () => {
  assert.equal(D.isMonthlyLimitError(LIMIT_ERR), true)
  assert.equal(D.isMonthlyLimitError('HTTP 400 {"message":"The request body has 1 error(s)"}'), false)
  assert.equal(D.isMonthlyLimitError(undefined), false)
})

await test('1回分の結果を、その日の記録に足す（LINE 連携の方だけ・同じお知らせ済みも届いたに数える）', () => {
  let s = D.emptyRemindStat('2026-12-12', '2026-12-11T23:00:00.000Z')
  s = D.addRemindResults(s, [
    { linked: false, delivered: false, result: 'not_linked', note: 'LINE連携していない方' },
    { linked: true, delivered: true, result: 'sent', note: 'sent' },
    { linked: true, delivered: true, result: 'duplicate', note: '同じお知らせは送り済みです' },
    { linked: true, delivered: false, result: 'error', note: LIMIT_ERR },
    { linked: true, delivered: false, result: 'opted_out', note: 'ご本人が予約のお知らせを止めています' },
  ])
  assert.deepEqual([s.linked, s.delivered, s.failed, s.quota], [4, 2, 1, 1])
  // 予約システムは10件ずつ頼むので、同じ日に足していく
  s = D.addRemindResults(s, [{ linked: true, delivered: false, result: 'error', note: 'fetch failed' }])
  assert.deepEqual([s.linked, s.delivered, s.failed, s.quota], [5, 2, 2, 1])
  assert.equal(s.date, '2026-12-12')
})

await test('通数切れ：LINE の数で（上限に届いた）／その日の記録で（ことわられて1件も届かない）', () => {
  const byBudget = D.lineDeliveryProblem({ budget: { limit: 200, used: 200 }, stat: null })
  assert.equal(byBudget?.kind, 'quota')
  assert.match(byBudget.title, /通数を使い切っています/)
  assert.match(byBudget.text, /200通/)
  assert.match(byBudget.text, /利用と請求/)
  const byStat = D.lineDeliveryProblem({ budget: null, stat: { ...D.emptyRemindStat('2026-12-12'), linked: 8, failed: 8, quota: 8 } })
  assert.equal(byStat?.kind, 'quota')
})

await test('プランを上げたあと（上限が増えた）は出さない', () => {
  assert.equal(D.lineDeliveryProblem({ budget: { limit: 5000, used: 215 }, stat: null }), null)
  // 記録に通数切れが残っていても、その日に届いた分があれば出さない
  assert.equal(D.lineDeliveryProblem({ budget: { limit: 5000, used: 215 }, stat: { ...D.emptyRemindStat('2026-12-16'), linked: 8, delivered: 7, failed: 1, quota: 1 } }), null)
})

await test('明日の分が1件も届かない（通数ではない理由）→ 出す。一部だけ・数がわからない → 出さない', () => {
  const all = D.lineDeliveryProblem({ budget: { limit: 5000, used: 100 }, stat: { ...D.emptyRemindStat('2026-12-16'), linked: 5, failed: 5 } })
  assert.equal(all?.kind, 'failed')
  assert.match(all.title, /12月16日のご予約の前日のお知らせ/)
  assert.match(all.text, /5件/)
  assert.equal(D.lineDeliveryProblem({ budget: { limit: 5000, used: 100 }, stat: { ...D.emptyRemindStat('2026-12-16'), linked: 5, delivered: 4, failed: 1 } }), null)
  assert.equal(D.lineDeliveryProblem({ budget: { limit: null, used: null }, stat: null }), null)
  assert.equal(D.lineDeliveryProblem({ budget: null, stat: { ...D.emptyRemindStat('2026-12-16'), linked: 0 } }), null)
})

await test('院長への知らせの文（見出し・本文・画面の案内。お名前などは入らない）', () => {
  const p = D.lineDeliveryProblem({ budget: { limit: 200, used: 200 }, stat: null })
  const text = D.deliveryAlertText(p)
  assert.match(text, /^⚠️ 公式LINE の今月の通数を使い切っています/)
  assert.match(text, /「今日」の画面/)
})

await test('何日分かの合計（毎週の数字に使う）', () => {
  const s = D.sumRemindStats([null, { ...D.emptyRemindStat('2026-12-10'), linked: 3, delivered: 3 }, { ...D.emptyRemindStat('2026-12-11'), linked: 4, failed: 4, quota: 4 }, undefined])
  assert.deepEqual(s, { linked: 7, delivered: 3, failed: 4, quota: 4, days: 2 })
})

await test('つなぎ：毎朝の前日のお知らせで記録・定期実行で見張り・「今日」の画面に出す', () => {
  const server = read('src/lib/marketing/line-reservation-server.ts')
  assert.match(server, /_remindstat:/)
  assert.match(server, /addRemindResults\(prev, results/)
  assert.match(server, /export async function watchLineDelivery/)
  // 院長へ知らせるのは notifyOwner だけ（患者さんへは送らない）
  const watch = server.slice(server.indexOf('export async function watchLineDelivery'), server.indexOf('/** 見張りの知らせを出した日の印'))
  assert.match(watch, /notifyOwner\(\[deliveryAlertText\(problem\)\]\)/)
  assert.ok(!/pushToPatient/.test(watch))
  assert.match(read('src/app/api/marketing/jobs/run/route.ts'), /lineDelivery = await watchLineDelivery\(\)/)
  const route = read('src/app/api/line-link/remind-mode/route.ts')
  assert.match(route, /lineDeliveryStatus\(\)/)
  assert.match(route, /delivery: delivery\.problem/)
  const panel = read('src/components/clinic/ReminderReachPanel.tsx')
  assert.match(panel, /role="alert"/)
  assert.match(panel, /\{delivery\.title\}/)
})

console.log(`\n${passed} 件 OK`)
