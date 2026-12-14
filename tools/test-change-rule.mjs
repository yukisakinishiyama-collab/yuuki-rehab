// ネットでの「日時の変更・キャンセル」の締め切り（ご予約日の2日前まで）の確認
// 実行: npx tsx tools/test-change-rule.mjs
import assert from 'node:assert/strict'
import {
  CHANGE_CLOSE_DAYS,
  changeClosedPeriodLabel,
  changeLastDay,
  changeLastDayLabel,
  changeRuleLabel,
  jstToday,
  onlineChangeOpen,
} from '../src/lib/reservation-change-rule.ts'

let passed = 0
function test(name, fn) {
  fn()
  passed += 1
  console.log(`  ✓ ${name}`)
}

/** 日本時間の日付と時刻 */
const jst = (ymd, hm = '12:00') => new Date(`${ymd}T${hm}:00+09:00`)

test('決まりは「ご予約日の2日前まで」（予約システムの changeCloseDays と同じ値）', () => {
  assert.equal(CHANGE_CLOSE_DAYS, 2)
  assert.equal(changeRuleLabel(), 'ご予約日の2日前まで')
  assert.equal(changeClosedPeriodLabel(), '前日と当日')
})

test('最後の日：予約日の2日前。月・年をまたいでも正しい', () => {
  assert.equal(changeLastDay('2030-01-11'), '2030-01-09')
  assert.equal(changeLastDay('2030-03-01'), '2030-02-27')
  assert.equal(changeLastDay('2028-03-01'), '2028-02-28', 'うるう年')
  assert.equal(changeLastDay('2030-01-01'), '2029-12-30')
  assert.equal(changeLastDay('2030-01-02'), '2029-12-31')
})

test('2日前の 23:59 までは開いている。前日の 0:00 から、前日・当日・過ぎた日は閉じている', () => {
  const date = '2030-01-11'
  assert.equal(onlineChangeOpen(date, jst('2030-01-01')), true, 'ずっと先')
  assert.equal(onlineChangeOpen(date, jst('2030-01-08', '09:00')), true, '3日前')
  assert.equal(onlineChangeOpen(date, jst('2030-01-09', '00:00')), true, '2日前の朝')
  assert.equal(onlineChangeOpen(date, jst('2030-01-09', '23:59')), true, '2日前の夜')
  assert.equal(onlineChangeOpen(date, jst('2030-01-10', '00:00')), false, '前日になった瞬間')
  assert.equal(onlineChangeOpen(date, jst('2030-01-10', '08:00')), false, '前日のお知らせの時刻')
  assert.equal(onlineChangeOpen(date, jst('2030-01-11', '09:00')), false, '当日')
  assert.equal(onlineChangeOpen(date, jst('2030-01-12')), false, '過ぎた日')
})

test('日にちは日本時間で数える（サーバーの時刻が UTC でも、日本の日付で切りかわる）', () => {
  // UTC では 1/9 の 15:00 ＝ 日本では 1/10 の 0:00
  assert.equal(jstToday(new Date('2030-01-09T14:59:59Z')), '2030-01-09')
  assert.equal(jstToday(new Date('2030-01-09T15:00:00Z')), '2030-01-10')
  assert.equal(onlineChangeOpen('2030-01-11', new Date('2030-01-09T14:59:59Z')), true)
  assert.equal(onlineChangeOpen('2030-01-11', new Date('2030-01-09T15:00:00Z')), false)
})

test('言い方：最後の日が今日なら「本日」、ほかは「1月9日（水）」', () => {
  assert.equal(changeLastDayLabel('2030-01-11', jst('2030-01-05')), '1月9日（水）')
  assert.equal(changeLastDayLabel('2030-01-11', jst('2030-01-09', '07:00')), '本日')
  assert.equal(changeLastDayLabel('2030-01-13', jst('2030-01-05')), '1月11日（金）')
  assert.equal(changeLastDayLabel('2030-01-02', jst('2029-12-20')), '12月31日（月）')
})

test('予約日が読めないとき：開いていない扱い（リンクを出さず、お電話の案内の側へ）', () => {
  for (const bad of ['', undefined, '1月11日', '2030/01/11', '2030-1-11', '2030-02-31', '2030-13-01', 'abc']) {
    assert.equal(changeLastDay(bad), '', String(bad))
    assert.equal(changeLastDayLabel(bad, jst('2030-01-05')), '', String(bad))
    assert.equal(onlineChangeOpen(bad, jst('2030-01-05')), false, String(bad))
  }
})

console.log(`\n${passed} 件 OK`)
