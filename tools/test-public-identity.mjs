// 院の「公式の案内」は、ホームページ（shimonoseki-yuuki.com）の1つだけ、を守るテスト。
// このアプリ（yuuki-rehab.vercel.app）が、検索や AI に「もう1つの公式サイト」に見えないこと。
// 実行: npx tsx tools/test-public-identity.mjs（外には送らない）
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { CLINIC_DESCRIPTION, HOMEPAGE_URL, SITE_URL, medicalClinicJsonLd } from '@/lib/site/seo'

let n = 0
const ok = (name, fn) => { fn(); n++; console.log('  ok', name) }

ok('ホームページとアプリの URL は別（アプリの URL は計測リンク用に残す）', () => {
  assert.equal(HOMEPAGE_URL, 'https://shimonoseki-yuuki.com')
  assert.equal(SITE_URL, 'https://yuuki-rehab.vercel.app')
})

const ld = medicalClinicJsonLd()
ok('院の構造化データは、ホームページと同じ「院」を指す', () => {
  assert.equal(ld['@id'], 'https://shimonoseki-yuuki.com/#business')
  assert.equal(ld.url, 'https://shimonoseki-yuuki.com/')
  assert.deepEqual(ld['@type'], ['LocalBusiness', 'MedicalBusiness'])
  assert.equal(ld.description, CLINIC_DESCRIPTION)
  assert.ok(!JSON.stringify(ld).includes('yuuki-rehab.vercel.app/#'), 'アプリの URL を院の ID にしない')
  assert.equal(ld.address.postalCode, '750-0075')
  assert.ok(String(ld.address.streetAddress).includes('彦島江の浦町'))
})

ok('受付時間は 月〜金 10-13・15-20／土 10-15（過ぎた日の特別な時間は持たない）', () => {
  const h = ld.openingHoursSpecification
  assert.equal(h.length, 3)
  assert.deepEqual(h.map((x) => `${x.opens}-${x.closes}`), ['10:00-13:00', '15:00-20:00', '10:00-15:00'])
  assert.equal(ld.specialOpeningHoursSpecification, undefined)
})

// 広告の決まり：「専門」「特化」「No.1」などを、院の説明・題名に入れない
const NG = ['専門', '特化', 'No.1', 'ナンバーワン', '絶対', '必ず治']
ok('院の説明文に、言ってはいけない言い方が無い', () => {
  for (const w of NG) assert.ok(!CLINIC_DESCRIPTION.includes(w), w)
  assert.ok(CLINIC_DESCRIPTION.includes('下関市彦島'))
})
ok('公開ページの題名・説明に「専門」「特化」が無い', () => {
  for (const f of ['src/app/layout.tsx', 'src/app/(website)/layout.tsx']) {
    const s = readFileSync(f, 'utf8')
    // 説明のための行（// …）は見ない（「絶対URL」などの言葉があるため）
    const meta = s.slice(s.indexOf('export const metadata'), s.indexOf('export default')).split('\n').filter((l) => !l.trim().startsWith('//')).join('\n')
    for (const w of NG) assert.ok(!meta.includes(w), `${f}: ${w}`)
  }
})

ok('AI 向けの案内（llms.txt）はホームページの1つだけ＝アプリのものは消して、ホームページへ送る', () => {
  assert.ok(!existsSync('src/app/llms.txt'), 'src/app/llms.txt は消してある')
  const cfg = readFileSync('next.config.ts', 'utf8')
  assert.ok(cfg.includes("['/llms.txt', '/llms.txt']"))
  assert.ok(cfg.includes("['/first-visit', '/first-visit']"), 'はじめての方へ → ホームページの同じページ')
  assert.ok(!cfg.includes("['/first-visit', '/about']"))
})

console.log(`\npublic-identity: ${n} 件 OK`)
