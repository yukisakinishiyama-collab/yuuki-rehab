// 毎週月曜の「今週の集客の数字」（院長の LINE だけ・数字だけ。2026-11-30）
// 実行: npx tsx tools/marketing/test-weekly-numbers.mjs
import assert from 'node:assert/strict'
import fs from 'node:fs'

const W = await import('../../src/lib/marketing/weekly-numbers.ts')
const read = (p) => fs.readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8')
let passed = 0
const test = (name, fn) => {
  fn()
  passed += 1
  console.log(`  ✓ ${name}`)
}

const TODAY = '2026-11-30' // 月曜
const row = (received, source, o = {}) => ({ received, date: received, source, campaign: '', visitType: '2回目以降', status: '確定', ...o })
const rows = [
  // きのうまでの7日（11/23〜11/29）
  row('2026-11-23', 'line'), row('2026-11-24', 'instagram', { visitType: '初めて' }), row('2026-11-26', 'google_profile', { visitType: '初めて' }),
  row('2026-11-28', 'staff'), row('2026-11-29', 'line', { status: 'キャンセル' }),
  // 前の7日（11/16〜11/22）
  row('2026-11-16', 'line'), row('2026-11-18', 'website'), row('2026-11-20', 'direct'), row('2026-11-22', 'line'),
  // 今日・範囲の外は数えない
  row('2026-11-30', 'line'), row('2026-11-10', 'line'),
]

test('予約はきのうまでの7日とその前の7日（受付日で）', () => {
  const w = W.bookingWeek(rows, TODAY)
  assert.deepEqual([w.start, w.end, w.total, w.online, w.first, w.cancelled], ['2026-11-23', '2026-11-29', 5, 4, 2, 1])
  assert.equal(w.bySource[0].source, 'line')
  const p = W.bookingWeek(rows, TODAY, 1)
  assert.deepEqual([p.start, p.end, p.total, p.online], ['2026-11-16', '2026-11-22', 4, 4])
})

test('増減の書き方', () => {
  assert.equal(W.change(5, 3), '5（前 3・+2）')
  assert.equal(W.change(3, 3), '3（前 3・±0）')
  assert.equal(W.change(1, 4), '1（前 4・-3）')
  assert.equal(W.change(2, null), '2')
})

const gsc = { connected: true, current: { start: '2026-10-31', end: '2026-11-27', totals: { clicks: 9, impressions: 80, ctr: 0.1, position: 12 } }, previous: { start: '2026-10-03', end: '2026-10-30', totals: { clicks: 7, impressions: 49, ctr: 0.1, position: 14 } }, queries: [{ key: '下関 整骨院' }, { key: '彦島 整骨院' }] }
const t = (o) => ({ BUSINESS_IMPRESSIONS_MOBILE_SEARCH: 0, BUSINESS_IMPRESSIONS_DESKTOP_SEARCH: 0, BUSINESS_IMPRESSIONS_MOBILE_MAPS: 0, BUSINESS_IMPRESSIONS_DESKTOP_MAPS: 0, CALL_CLICKS: 0, BUSINESS_DIRECTION_REQUESTS: 0, WEBSITE_CLICKS: 0, BUSINESS_BOOKINGS: 0, ...o })
const gbp = { connected: true, current: { start: '2026-10-31', end: '2026-11-27', totals: t({ CALL_CLICKS: 18, BUSINESS_DIRECTION_REQUESTS: 30, WEBSITE_CLICKS: 40 }) }, previous: { start: '2026-10-03', end: '2026-10-30', totals: t({ CALL_CLICKS: 15, BUSINESS_DIRECTION_REQUESTS: 35, WEBSITE_CLICKS: 35 }) } }

test('文：予約・マップ・検索の数字と、一言・集客の効果への案内（お名前などは入らない）', () => {
  const text = W.weeklyNumbersText({ today: TODAY, gsc, gbp, rows })
  assert.match(text, /【今週の集客の数字】11\/30（月）/)
  assert.match(text, /ネットから 4（前 4・±0）／院で登録 1/)
  assert.match(text, /初めての方 2（前 0・\+2）／うちキャンセル 1/)
  assert.match(text, /入口：公式LINE 2・Instagram 1・Googleマップ（予約ボタン） 1/)
  assert.match(text, /電話 18（前 15・\+3）/)
  assert.match(text, /ルート 30（前 35・-5）/)
  assert.match(text, /表示 80（前 49・\+31）・クリック 9（前 7・\+2）/)
  assert.match(text, /よく出た言葉：下関 整骨院／彦島 整骨院/)
  assert.match(text, /→ /)
  assert.match(text, /経営 → 集客の効果/)
  assert.ok(text.length < 1500)
})

test('読めないものは「読めませんでした」と書く（ほかは出す）', () => {
  const text = W.weeklyNumbersText({ today: TODAY, gsc: { connected: false, error: '未接続' }, gbp: null, rows: null })
  assert.match(text, /予約：予約システムから数字を取れませんでした/)
  assert.match(text, /Google マップ：読めませんでした/)
  assert.match(text, /ホームページの検索：読めませんでした（未接続）/)
})

test('一言：ネットの予約が減った → 電話が減った → 表示が増えた の順', () => {
  const less = W.bookingWeek([row('2026-11-24', 'line')], TODAY)
  const more = W.bookingWeek([row('2026-11-17', 'line'), row('2026-11-18', 'line'), row('2026-11-19', 'line')], TODAY, 1)
  assert.match(W.weeklyHint({ week: less, prevWeek: more }), /ネットからの予約が前の週より少なめ/)
  assert.match(W.weeklyHint({ gbp: { ...gbp, current: { ...gbp.current, totals: t({ CALL_CLICKS: 10 }) } } }), /電話が前の28日より少なめ/)
  assert.match(W.weeklyHint({ gsc }), /表示が増えています/)
  assert.match(W.weeklyHint({}), /大きな変化はありません/)
})

test('送るのは月曜の9時から・週に1回', () => {
  assert.equal(W.weeklyNumbersDue({ date: TODAY, weekday: 1, hour: 9 }, null), true)
  assert.equal(W.weeklyNumbersDue({ date: TODAY, weekday: 1, hour: 8 }, null), false)
  assert.equal(W.weeklyNumbersDue({ date: TODAY, weekday: 1, hour: 10 }, TODAY), false)
  assert.equal(W.weeklyNumbersDue({ date: '2026-12-01', weekday: 2, hour: 9 }, null), false)
})

test('送り先は院長の LINE だけ（患者さんへは送らない）・止められる・定期実行から', () => {
  const server = read('src/lib/marketing/weekly-numbers-server.ts')
  assert.match(server, /notifyOwner\(/)
  assert.ok(!/pushToPatient|patient-line-push|broadcast/i.test(server))
  assert.match(server, /WEEKLY_NUMBERS === 'off'/)
  assert.match(read('src/app/api/marketing/jobs/run/route.ts'), /sendWeeklyNumbers\(\)/)
})

const line = {
  friends: { followers: 319, blocks: 12, before: { followers: 315, blocks: 11 } },
  budget: { limit: 5000, used: 215 },
  remind: { linked: 40, delivered: 40, failed: 0, quota: 0, days: 6 },
  followup: { line: 2, chat: 1 },
}

test('公式LINE：友だち・ブロック（7日前と）・今月の通数・前日のお知らせ・ご連絡（数だけ）', () => {
  const text = W.weeklyNumbersText({ today: TODAY, gsc, gbp, rows, line })
  assert.match(text, /■ 公式LINE/)
  assert.match(text, /友だち 319（7日前 315・\+4）／ブロック 12（7日前 11・\+1）/)
  assert.match(text, /今月の通数 215 \/ 5,000通（残り 4,785）/)
  assert.match(text, /前日のお知らせ（この7日・LINE 連携の方）：届いた 40件/)
  assert.ok(!/送れなかった/.test(text))
  assert.match(text, /ご来院が空いた方へのご連絡（この7日）：LINE 2人・チャット 1人/)
  assert.ok(text.length < 1500)
  assert.match(W.weeklyNumbersText({ today: TODAY, gsc, gbp, rows, line: null }), /■ 公式LINE：読めませんでした/)
})

test('公式LINE の一言が先：送れなかったお知らせ → ブロックが増えた', () => {
  const failed = { ...line, remind: { linked: 10, delivered: 6, failed: 4, quota: 4, days: 7 } }
  assert.match(W.weeklyNumbersText({ today: TODAY, gsc, gbp, rows, line: failed }), /送れなかった 4件（うち通数切れ 4件）/)
  assert.match(W.weeklyHint({ gsc, line: failed }), /LINE で送れなかった分があります/)
  const blocks = { ...line, friends: { followers: 330, blocks: 15, before: { followers: 320, blocks: 11 } } }
  assert.match(W.weeklyHint({ gsc, line: blocks }), /ブロックが増えています/)
  assert.match(W.weeklyHint({ gsc, line }), /表示が増えています/)
})

test('送れなかった週は、同じ日のうちに1時間あけて、合わせて4回まで送り直す', () => {
  const at = Date.parse('2026-11-30T00:05:00Z') // 9:05
  const state = { date: TODAY, tries: 1, at: new Date(at).toISOString(), delivered: false }
  assert.equal(W.weeklyNumbersRetryDue({ date: TODAY }, state, at + 30 * 60_000), false)
  assert.equal(W.weeklyNumbersRetryDue({ date: TODAY }, state, at + 61 * 60_000), true)
  assert.equal(W.weeklyNumbersRetryDue({ date: TODAY }, { ...state, delivered: true }, at + 61 * 60_000), false)
  assert.equal(W.weeklyNumbersRetryDue({ date: TODAY }, { ...state, tries: 4 }, at + 61 * 60_000), false)
  assert.equal(W.weeklyNumbersRetryDue({ date: '2026-12-01' }, state, at + 24 * 3_600_000), false)
  assert.equal(W.weeklyNumbersRetryDue({ date: TODAY }, null, at), false)
  const server = read('src/lib/marketing/weekly-numbers-server.ts')
  assert.match(server, /weeklyNumbersRetryDue\(jst, tried, now\.getTime\(\)\)/)
  assert.ok(!/pushToPatient|patient-line-push/i.test(server))
})

console.log(`\nweekly-numbers: ${passed} passed`)
