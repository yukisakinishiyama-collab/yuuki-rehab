// 公式LINE の通数のやりくり（残りが少なくなったら、急ぎでないものを止める／8割で知らせる）
// 2026-11-30 院長「期間が空いた方へのlineが送れませんでした」＝その月の通数を使い切っていた
// 実行: npx tsx tools/test-line-budget.mjs
// 外には送らない。データはすべて架空
import assert from 'node:assert/strict'
import { register } from 'node:module'

const SRC = new URL('../src/', import.meta.url).href
register(
  'data:text/javascript,' +
    encodeURIComponent(
      `export async function resolve(s, c, next) { if (s.startsWith('@/')) s = ${JSON.stringify(SRC)} + s.slice(2); try { return await next(s, c) } catch (e) { if (!/\\.[a-z]+$/.test(s.split('?')[0])) return next(s + '.ts', c); throw e } }`,
    ),
)

let passed = 0
async function test(name, fn) {
  await fn()
  passed += 1
  console.log(`  ✓ ${name}`)
}

const {
  LINE_RESERVE_FOR_ESSENTIAL,
  lineBudgetDecision,
  lineQuotaMonth,
  lineQuotaOverWarn,
  lineQuotaWarnText,
  isEssentialLineKind,
} = await import('../src/lib/line-budget.ts')

console.log('公式LINE の通数のやりくり')

await test('数が分からないときは止めない', () => {
  assert.equal(lineBudgetDecision({ limit: null, used: null }, 'followup').allow, true)
  assert.equal(lineBudgetDecision({ limit: 200, used: null }, 'owner').allow, true)
})

await test('余裕があるときは、どれも送れる', () => {
  const d = lineBudgetDecision({ limit: 200, used: 100 }, 'followup')
  assert.equal(d.allow, true)
  assert.equal(d.remaining, 100)
})

await test('残りが少ないと、ご様子うかがいと院長あては止まる', () => {
  const left = { limit: 200, used: 200 - LINE_RESERVE_FOR_ESSENTIAL }
  assert.equal(lineBudgetDecision(left, 'followup').allow, false)
  assert.equal(lineBudgetDecision(left, 'owner').allow, false)
  assert.match(lineBudgetDecision(left, 'followup').reason ?? '', /予約の確定・前日のお知らせのために残す/)
})

await test('残りが少なくても、予約の確定・前日・来院予定のお知らせは送る', () => {
  const left = { limit: 200, used: 199 }
  for (const kind of ['reservation', 'reminder', 'visit-plan']) {
    assert.equal(lineBudgetDecision(left, kind).allow, true, kind)
    assert.equal(isEssentialLineKind(kind), true, kind)
  }
  assert.equal(isEssentialLineKind('followup'), false)
})

await test('使い切ったら、予約のお知らせも送れない（LINE が受けつけないため）', () => {
  const none = { limit: 200, used: 200 }
  const d = lineBudgetDecision(none, 'reservation')
  assert.equal(d.allow, false)
  assert.equal(d.remaining, 0)
  assert.match(d.reason ?? '', /使い切りました/)
})

await test('8割をこえたら知らせる（それ未満では知らせない）', () => {
  assert.equal(lineQuotaOverWarn({ limit: 200, used: 159 }), false)
  assert.equal(lineQuotaOverWarn({ limit: 200, used: 160 }), true)
  assert.equal(lineQuotaOverWarn({ limit: null, used: 999 }), false)
})

await test('知らせる文に、残りと、通数を使わない送り方が入る', () => {
  const text = lineQuotaWarnText({ limit: 200, used: 170 })
  assert.match(text, /残り 30通/)
  assert.match(text, /30 \/ 200通|170 \/ 200通/)
  assert.match(text, /チャット/)
})

await test('月の印は日本時間で数える', () => {
  // 2026-12-01 00:30（日本時間）＝ 2026-11-30 15:30 UTC
  assert.equal(lineQuotaMonth(new Date('2026-11-30T15:30:00Z')), '2026-12')
  assert.equal(lineQuotaMonth(new Date('2026-11-30T14:30:00Z')), '2026-11')
})

console.log(`\n${passed}件すべて合格`)
