// 受付（予約管理だけ）のパスワードの確認：受付で開けるもの・開けないもの
// （2026-12-08 院長「受付を新たに雇用するので、予約管理画面のみでカルテや他のサイトにはアクセスできないように」）
// 実行: npx tsx tools/test-reception.mjs   （外には送らない。パスワードは、この確認のための にせもの）
import assert from 'node:assert/strict'
import { existsSync, readFileSync, statSync } from 'node:fs'
import { NextRequest } from 'next/server'

process.env.MARKETING_ADMIN_PASSWORD = 'test-admin-pass'
process.env.MARKETING_STAFF_PASSWORD = 'test-staff-pass'
process.env.MARKETING_RECEPTION_PASSWORD = 'test-reception-pass'
const { proxy, config } = await import('../src/proxy.ts')
const { roleFromPassword, requireAdmin, cronOrAdmin } = await import('../src/lib/marketing/auth.ts')
const { isReservationOrigin } = await import('../src/lib/yoyaku-preload.ts')

let passed = 0
async function test(name, fn) {
  await fn()
  passed += 1
  console.log(`  ✓ ${name}`)
}

const APP = 'https://yuuki-rehab.vercel.app'
const basic = (pass) => `Basic ${Buffer.from(`uketsuke:${pass}`).toString('base64')}`
const open = (path, pass, init = {}) =>
  proxy(new NextRequest(`${APP}${path}`, { ...init, headers: { accept: 'text/html', ...(pass ? { authorization: basic(pass) } : {}), ...(init.headers ?? {}) } }))
const RECEPTION = 'test-reception-pass'
// proxy が「この役割で通した」と中のルートへ渡す印
const roleGiven = (res) => res.headers.get('x-middleware-request-x-marketing-role')
const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')

// 院内アプリの画面（受付では開けない）
const PAGES = [
  '/dashboard', '/dashboard/price-video',
  '/patients', '/patients/abc123', '/patients/abc123?tab=contract', '/patients/scan', '/patients/sign?t=x', '/patients/duplicates', '/patients/import',
  '/yoyaku', '/yoyaku/daily', '/yoyaku/daily?date=2026-12-08',
  '/marketing', '/marketing/sales', '/marketing/sales/patients', '/marketing/line', '/marketing/line/followup', '/marketing/settings',
  '/login', '/login?qr=abc',
]
// 院内アプリの API（受付には中身を返さない）
const APIS = [
  '/api/sync', '/api/sync?since=1',
  '/api/karte/photos', '/api/karte/docs', '/api/karte/contracts', '/api/karte/imaging', '/api/karte/consult', '/api/karte/handoff', '/api/karte/intake-scan', '/api/karte/method-images',
  '/api/line-link', '/api/line-link/qr', '/api/line-link/reservation', '/api/line-link/visit-plan', '/api/line-link/remind-mode',
  '/api/yoyaku/feed?key=x&days=2', '/api/yoyaku', '/api/yoyaku/admin-url-x', '/api/yoyaku/admin-urls',
  '/api/marketing/jobs', '/api/marketing/line/contacts', '/api/marketing/cancel-stats', '/api/marketing/noah/daily', '/api/marketing/line/followup', '/api/marketing/goal',
  '/api/backup', '/api/upload', '/api/voice/transcribe', '/api/voice/organize', '/api/intake-analysis', '/api/referral-generate',
]

await test('受付のパスワードで開けるのは、受付の画面と、予約管理画面を開くためのURL、受付用の API（来院予定だけ・いまのログイン）だけ', async () => {
  for (const path of ['/uketsuke', '/api/yoyaku/admin-url', '/api/reception/visit-plans', '/api/reception/whoami']) {
    const res = open(path, RECEPTION)
    assert.equal(res.status, 200, path)
    assert.equal(roleGiven(res), 'reception', path)
    assert.match(res.headers.get('set-cookie') ?? '', /mk_role=reception/, path)
  }
})

await test('受付では、院内アプリの画面（今日・カルテ・予約・経営・集客）は開けない：受付の画面へ送る', async () => {
  for (const path of PAGES) {
    const res = open(path, RECEPTION)
    assert.equal(res.status, 307, path)
    // 送り先は受付の画面だけ。開こうとしたアドレスの ?…（お名前・電話が入ることがある）は付けない
    assert.equal(res.headers.get('location'), `${APP}/uketsuke`, path)
    assert.equal(roleGiven(res), null, path)
    assert.ok(!(res.headers.get('set-cookie') ?? '').includes('mk_role'), path)
  }
  // 予約画面でお名前を押したときに開くカルテのアドレス（お名前・電話つき）
  const karte = open(`/patients?karte=${encodeURIComponent('山田 太郎')}&tel=09000000000`, RECEPTION)
  assert.equal(karte.status, 307)
  assert.equal(karte.headers.get('location'), `${APP}/uketsuke`)
})

await test('受付では、院内アプリの API は使えない：403 と短い文だけ（カルテ・LINE・売上の中身は返さない）', async () => {
  for (const path of APIS) {
    for (const method of ['GET', 'POST']) {
      const res = open(path, RECEPTION, { method, headers: { accept: 'application/json' } })
      assert.equal(res.status, 403, `${method} ${path}`)
      assert.deepEqual(await res.json(), { error: '受付のログインでは使えません' })
      assert.equal(roleGiven(res), null, `${method} ${path}`)
    }
  }
})

await test('役割の印を自分で付けて送っても、受付は受付のまま（院長・スタッフにはなれない）', async () => {
  for (const fake of ['admin', 'staff']) {
    assert.equal(open('/api/sync', RECEPTION, { headers: { 'x-marketing-role': fake, accept: 'application/json' } }).status, 403)
    assert.equal(open('/patients', RECEPTION, { headers: { 'x-marketing-role': fake } }).status, 307)
    const ok = open('/api/yoyaku/admin-url', RECEPTION, { headers: { 'x-marketing-role': fake } })
    assert.equal(roleGiven(ok), 'reception')
  }
  // 院長だけの操作のガード（requireAdmin）も、受付の印では通さない
  const asReception = new NextRequest(`${APP}/api/backup`, { headers: { 'x-marketing-role': 'reception' } })
  assert.equal(requireAdmin(asReception)?.status, 403)
  // 定期実行の通り道（パスワードそのものを確かめる）も、受付のパスワードでは動かない
  process.env.CRON_SECRET = 'test-cron-secret'
  assert.equal(cronOrAdmin(new NextRequest(`${APP}/api/marketing/jobs/run`, { headers: { authorization: basic(RECEPTION) } })), false)
  assert.equal(cronOrAdmin(new NextRequest(`${APP}/api/marketing/jobs/run`, { headers: { authorization: basic('test-admin-pass') } })), true)
  delete process.env.CRON_SECRET
})

await test('proxy が守っている通り道は、受付に通すと決めたもののほかは、受付に1つも通さない（あとから足した通り道も）', async () => {
  // /api/reception は、その下ぜんぶが受付用（来院予定だけ・いまのログイン）
  // /verify・/api/auth/device は、端末の確認（2段階認証）の画面と API（確認コードを頼む・入れるだけ。カルテなどの中身は返さない。2026-12-09）
  const ALLOWED = new Set(['/uketsuke', '/api/yoyaku/admin-url', '/api/reception', '/verify'])
  assert.ok(config.matcher.includes('/uketsuke/:path*'))
  assert.ok(config.matcher.includes('/api/reception/:path*'))
  for (const pattern of config.matcher) {
    const base = pattern.replace('/:path*', '')
    for (const path of [base, `${base}/x`, `${base}/x/y`]) {
      const res = open(path, RECEPTION, { headers: { accept: 'application/json' } })
      const publicPath = roleGiven(res) === null && res.status === 200 // 外から呼ばれる通り道（だれでも通る。役割は付かない）
      if (ALLOWED.has(path)) assert.equal(res.status, 200, path)
      else if (ALLOWED.has(base) && path !== base) assert.equal(roleGiven(res), 'reception', path) // 受付の画面の下（いまは何も無い）
      else assert.ok(res.status === 403 || res.status === 307 || publicPath, `${path} → ${res.status}`)
    }
  }
  // /api/auth の下で受付に通すのは、端末の確認（/api/auth/device）だけ
  assert.equal(roleGiven(open('/api/auth/device', RECEPTION, { headers: { accept: 'application/json' } })), 'reception')
  assert.equal(open('/api/auth/devices', RECEPTION, { headers: { accept: 'application/json' } }).status, 403)
  assert.equal(open('/api/auth/other', RECEPTION, { headers: { accept: 'application/json' } }).status, 403)
})

await test('院長・スタッフは今までどおり。受付の画面も開ける（受付に何が見えるかを確かめられる）', async () => {
  for (const [pass, role] of [['test-admin-pass', 'admin'], ['test-staff-pass', 'staff']]) {
    for (const path of ['/dashboard', '/patients/abc123', '/yoyaku', '/yoyaku/daily', '/marketing/sales', '/api/sync', '/api/yoyaku/admin-url', '/api/karte/photos', '/uketsuke']) {
      const res = open(path, pass)
      assert.equal(res.status, 200, `${role} ${path}`)
      assert.equal(roleGiven(res), role, `${role} ${path}`)
    }
  }
})

await test('パスワードが無い・まちがっているときは、受付の画面も開けない', async () => {
  assert.equal(open('/uketsuke').status, 401)
  assert.equal(open('/uketsuke', 'wrong').status, 401)
  assert.equal(open('/uketsuke', '').status, 401)
  assert.equal(open('/api/yoyaku/admin-url', 'test-reception-pas').status, 401)
})

await test('受付のパスワードを院長・スタッフと同じ文字にしてしまったら、狭い方（受付）になる。入れていなければ受付は無い', async () => {
  assert.equal(roleFromPassword('test-reception-pass'), 'reception')
  assert.equal(roleFromPassword('test-admin-pass'), 'admin')
  assert.equal(roleFromPassword('test-staff-pass'), 'staff')
  process.env.MARKETING_RECEPTION_PASSWORD = 'test-staff-pass'
  assert.equal(roleFromPassword('test-staff-pass'), 'reception')
  assert.equal(open('/patients', 'test-staff-pass').status, 307)
  process.env.MARKETING_RECEPTION_PASSWORD = 'test-admin-pass'
  assert.equal(roleFromPassword('test-admin-pass'), 'reception')
  // 入れていない（空）なら、受付のパスワードは無い。空のパスワードで受付にはなれない
  for (const empty of ['', undefined]) {
    if (empty === undefined) delete process.env.MARKETING_RECEPTION_PASSWORD
    else process.env.MARKETING_RECEPTION_PASSWORD = empty
    assert.equal(roleFromPassword(''), null)
    assert.equal(roleFromPassword('test-reception-pass'), null)
    assert.equal(roleFromPassword('test-admin-pass'), 'admin')
    assert.equal(open('/uketsuke', 'test-reception-pass').status, 401)
  }
  process.env.MARKETING_RECEPTION_PASSWORD = 'test-reception-pass'
})

await test('受付の画面は、カルテの記録を読む部品を使わない（たどって行ける部品を全部しらべる）', async () => {
  const page = read('src/app/(reception)/uketsuke/page.tsx')
  const screen = read('src/components/clinic/ReceptionYoyaku.tsx')
  const plansPanel = read('src/components/clinic/ReceptionVisitPlans.tsx')
  // 受付の画面から読みこまれる部品を、たどれるだけたどる（型だけの読みこみは、画面には入らないので数えない）
  const SRC = new URL('../src/', import.meta.url)
  const seen = new Map()
  const resolveFile = (spec, from) => {
    const base = spec.startsWith('@/') ? new URL(spec.slice(2), SRC) : spec.startsWith('.') ? new URL(spec, from) : null
    if (!base) return null // npm の部品
    for (const tail of ['', '.ts', '.tsx', '/index.ts', '/index.tsx']) {
      const url = new URL(base.href + tail)
      if (existsSync(url) && statSync(url).isFile()) return url
    }
    throw new Error(`読みこみ先が見つからない: ${spec}`)
  }
  const walk = (url) => {
    if (seen.has(url.href)) return
    const src = readFileSync(url, 'utf8')
    seen.set(url.href, src)
    for (const m of src.matchAll(/^(?:import|export)\s+(?!type\b)[^'"]*?from\s+'([^']+)'|^import\s+'([^']+)'|import\('([^']+)'\)/gm)) {
      const next = resolveFile(m[1] ?? m[2] ?? m[3], url)
      if (next && /\.tsx?$/.test(next.pathname)) walk(next)
    }
  }
  walk(new URL('../src/app/(reception)/uketsuke/page.tsx', import.meta.url))
  const files = [...seen.keys()].map((h) => decodeURIComponent(h.slice(SRC.href.length)))
  for (const need of ['components/clinic/ReceptionYoyaku.tsx', 'components/clinic/ReceptionVisitPlans.tsx', 'lib/visit-plans.ts', 'lib/yoyaku-lane.ts', 'lib/reeval/schedule.ts']) {
    assert.ok(files.includes(need), `${need} までたどれている`)
  }
  // カルテの記録を端末に置く・クラウドとそろえる部品、院内アプリの枠・カルテの画面、サーバー専用の部品には、たどり着かない
  for (const banned of ['patient-store', 'sync-service', 'sync-merge', 'use-karte-sync', 'karte-link', 'rehab-store', 'VisitPlansPanel', 'VisitPlanDialog', 'YoyakuFrame', 'AppShell', 'ClinicShell', 'rehab-management/', 'line-link', '-server']) {
    assert.deepEqual(files.filter((f) => f.includes(banned)), [], `${banned} を読みこまない`)
  }
  // 端末に置くのは「予約の画面が開くまでの秒数」だけ（カルテの記録 pt_* を読む・書く所は無い）
  const code = (src) => src.replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '')
  const storageUsers = [...seen.entries()].filter(([, src]) => /localStorage|sessionStorage|indexedDB/.test(code(src))).map(([h]) => decodeURIComponent(h.slice(SRC.href.length)))
  assert.deepEqual(storageUsers, ['components/clinic/ReceptionYoyaku.tsx'])
  const storageCalls = [...code(screen).matchAll(/localStorage\.\w+\(([^,)]+)/g)].map((m) => m[1].trim())
  assert.ok(storageCalls.length >= 2 && storageCalls.every((key) => key === 'LOAD_HISTORY_KEY'), storageCalls.join(','))
  // 受付の画面が呼ぶ API は、受付に通しているものだけ
  const calls = new Set([...seen.values()].flatMap((src) => [...src.matchAll(/'(\/api\/[^'?]+)/g)].map((m) => m[1])))
  // （/api/auth/device は、端末の確認の見はり DeviceGate が「この端末が確かめ済みか」だけを読む。2026-12-09）
  assert.deepEqual([...calls].sort(), ['/api/auth/device', '/api/reception/visit-plans', '/api/reception/whoami', '/api/yoyaku/admin-url'])
  // 「時間未定」の欄は、院内アプリの「予約」と同じ返事（visitPlans: true）で出す。渡すのは、来院予定だけの通り道から読んだ分
  assert.ok(/postMessage\(KARTE_HELLO_ACK, \{ targetOrigin: event\.origin \}\)/.test(screen))
  assert.ok(/postMessage\(lanePlansMessage\(date, plansRef\.current\), \{ targetOrigin: target\.origin \}\)/.test(screen))
  assert.ok(/const store = useReceptionPlans\(true\)/.test(screen) && /const API = '\/api\/reception\/visit-plans'/.test(plansPanel))
  // 予約の画面からの合図は、出どころを確かめてから読む。カルテを開く合図では、画面を移さない
  const handler = screen.slice(screen.indexOf('const onMessage'), screen.indexOf("window.addEventListener('message'"))
  assert.ok(handler.indexOf('if (!isReservationOrigin(event.origin)) return') > 0)
  assert.ok(handler.indexOf('if (!isReservationOrigin(event.origin)) return') < handler.indexOf('event.data'))
  assert.ok(!/router|location\.href|window\.open/.test(screen))
  // 検索に出さない
  assert.ok(/robots: \{ index: false, follow: false \}/.test(page))
  assert.ok(read('src/app/robots.ts').includes("'/uketsuke'"))
})

await test('予約の画面からの合図を受けるのは、予約システムのページ（Google の2つの入れ物）からだけ', async () => {
  assert.equal(isReservationOrigin('https://script.google.com'), true)
  assert.equal(isReservationOrigin('https://n-abc123-0lu-script.googleusercontent.com'), true)
  for (const bad of ['https://script.google.com.example.com', 'https://evil.example/script.google.com', 'https://googleusercontent.com', 'https://yuuki-rehab.vercel.app', 'http://script.google.com', '', 'null']) {
    assert.equal(isReservationOrigin(bad), false, bad)
  }
})

console.log(`\n${passed} 件すべて通過`)
