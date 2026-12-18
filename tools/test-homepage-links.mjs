// 旧ドメイン（yuuki-rehab.vercel.app）に残る公開ページの SEO の決まりを守るテスト（2026-12-18）
// - リンク先の表（lib/site/homepage-links.ts）と、転送の表（next.config.ts の TO_HOMEPAGE）の行き先が同じ
// - ブログの記事は、同じ話題のホームページのページへ（一覧への転送 /blog/:slug* より前に置く）
// - 競技復帰ドリルは自分自身を正規ページにする／og:url に「このアプリのトップ」を書かない
// 実行: npx tsx tools/test-homepage-links.mjs（外には送らない）
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { MOVED_TO_HOMEPAGE, siteHref } from '@/lib/site/homepage-links'
import { HOMEPAGE_URL } from '@/lib/site/seo'
import { drillGroups } from '@/data/drills'

let n = 0
const ok = (name, fn) => { fn(); n++; console.log('  ok', name) }

const cfg = readFileSync('next.config.ts', 'utf8')
const table = cfg.slice(cfg.indexOf('const TO_HOMEPAGE'), cfg.indexOf(']\n\n', cfg.indexOf('const TO_HOMEPAGE')))
const rows = [...table.matchAll(/\['([^']+)',\s*'([^']+)'\]/g)].map((m) => [m[1], m[2]])

ok('転送の表を読めた', () => {
  assert.ok(rows.length >= 20, `TO_HOMEPAGE の行: ${rows.length}`)
})

ok('リンク先の表は、転送の表と同じ行き先', () => {
  const redirect = new Map(rows)
  for (const [from, to] of Object.entries(MOVED_TO_HOMEPAGE)) {
    assert.equal(redirect.get(from), to, `${from} の行き先がちがう`)
  }
})

ok('ホームページへ移したページはホームページの URL、このアプリに残るページは道のまま', () => {
  assert.equal(siteHref('/'), `${HOMEPAGE_URL}/`)
  assert.equal(siteHref('/blog'), `${HOMEPAGE_URL}/column`)
  assert.equal(siteHref('/symptoms/osgood'), `${HOMEPAGE_URL}/sym-osgood`)
  assert.equal(siteHref('/symptoms/unknown-x'), `${HOMEPAGE_URL}/symptoms`)
  assert.equal(siteHref('/drills'), '/drills')
  assert.equal(siteHref('/privacy'), '/privacy')
  assert.ok(!siteHref('/price').includes('vercel.app'))
})

ok('競技復帰ドリルの「症状の詳細」は、どれもホームページの症状のページへ直接', () => {
  for (const g of drillGroups) {
    const href = siteHref(`/symptoms/${g.diseaseSlug}`)
    assert.ok(MOVED_TO_HOMEPAGE[`/symptoms/${g.diseaseSlug}`], `${g.diseaseSlug} が表に無い`)
    assert.ok(href.startsWith(`${HOMEPAGE_URL}/sym-`), `${g.diseaseSlug} → ${href}`)
  }
})

ok('ブログの記事は、同じ話題のページへ（一覧への転送より前）', () => {
  const idx = (from) => rows.findIndex(([f]) => f === from)
  const catchAll = idx('/blog/:slug*')
  assert.ok(catchAll > 0)
  const expected = {
    '/blog/ankle-sprain-police': '/col-firstaid',
    '/blog/acl-return-to-sport': '/col-acl-return',
    '/blog/osgood-continue-sports': '/sym-osgood',
    '/blog/shin-splints-vs-stress-fracture': '/sym-shin',
    '/blog/return-to-sport-criteria': '/col-return',
  }
  for (const [from, to] of Object.entries(expected)) {
    const i = idx(from)
    assert.ok(i >= 0 && i < catchAll, `${from} は /blog/:slug* より前に`)
    assert.equal(rows[i][1], to)
  }
})

ok('転送は恒久的（permanent: true＝308）', () => {
  assert.ok(cfg.includes('...TO_HOMEPAGE.map(([source, path]) => ({ source, destination: `${HOMEPAGE}${path}`, permanent: true }))'))
})

ok('競技復帰ドリルは自分自身を正規ページにする', () => {
  const s = readFileSync('src/app/(website)/drills/page.tsx', 'utf8')
  assert.ok(s.includes("alternates: { canonical: '/drills' }"))
})

ok('公開ページの og:url に「このアプリのトップ」を書かない', () => {
  const s = readFileSync('src/app/(website)/layout.tsx', 'utf8')
  const meta = s.slice(s.indexOf('export const metadata'), s.indexOf('export default')).split('\n').filter((l) => !l.trim().startsWith('//')).join('\n')
  assert.ok(!/url:\s*'https:\/\/yuuki-rehab\.vercel\.app'/.test(meta))
})

console.log(`\nhomepage-links: ${n} 件 OK`)
