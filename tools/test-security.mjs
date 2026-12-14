// 院内アプリの守りを強くしたところの確認（2026-12-08 院長「セキュリティーレベルを上げて下さい」）
// 実行: npx tsx tools/test-security.mjs   （外には送らない。パスワードは、この確認のための にせもの）
// - パスワードの読み方・比べ方（「:」入り・日本語）
// - まちがったパスワードが続いた相手を、しばらく止める（lib/marketing/login-guard.ts）
// - ほかのサイトからの書きこみを断る
// - 本番で院長のパスワードの設定が外れていたら閉じる
// - 受付のパスワードを、決めた IP アドレスからだけにする（lib/marketing/ip-rules.ts）
// - 応答ヘッダー（next.config.ts）
import assert from 'node:assert/strict'
import { NextRequest } from 'next/server'

process.env.MARKETING_ADMIN_PASSWORD = 'test-admin-pass'
process.env.MARKETING_STAFF_PASSWORD = 'test-staff:pass:with:colons'
process.env.MARKETING_RECEPTION_PASSWORD = 'うけつけ-パスワード-2030'
delete process.env.MARKETING_RECEPTION_ALLOWED_IPS
delete process.env.LOGIN_GUARD
delete process.env.VERCEL_ENV
const { proxy } = await import('../src/proxy.ts')
const A = await import('../src/lib/marketing/auth.ts')
const G = await import('../src/lib/marketing/login-guard.ts')
const IP = await import('../src/lib/marketing/ip-rules.ts')

let passed = 0
async function test(name, fn) {
  await fn()
  passed += 1
  console.log(`  ✓ ${name}`)
}

const APP = 'https://yuuki-rehab.vercel.app'
const basic = (pass, user = 'clinic') => `Basic ${Buffer.from(`${user}:${pass}`, 'utf8').toString('base64')}`
/** ip … 相手の IP アドレス（Vercel が付けるヘッダー）。テストごとに変えて、見はりの数え方が混ざらないようにする */
const open = (path, { pass, ip = '198.51.100.1', method = 'GET', headers = {} } = {}) =>
  proxy(new NextRequest(`${APP}${path}`, { method, headers: { accept: 'text/html', 'x-real-ip': ip, ...(pass !== undefined ? { authorization: basic(pass) } : {}), ...headers } }))
const roleGiven = (res) => res.headers.get('x-middleware-request-x-marketing-role')

await test('パスワードの読み方：「:」が入っていてもよい・日本語でもよい・ユーザー名は見ない。読めないものは空', () => {
  assert.deepEqual(A.basicPasswords(basic('abc')), ['abc'])
  assert.deepEqual(A.basicPasswords(basic('a:b:c')), ['a:b:c'])
  assert.deepEqual(A.basicPasswords(basic('a:b', 'us:er')), ['er:a:b'])
  assert.equal(A.basicPasswords(basic('うけつけ-パスワード-2030'))[0], 'うけつけ-パスワード-2030')
  assert.deepEqual(A.basicPasswords(basic('')), [''])
  for (const bad of [null, undefined, '', 'Basic', 'Basic !!!', 'Bearer abc', `Basic ${Buffer.from('nocolon').toString('base64')}`, `Basic ${'A'.repeat(4000)}`]) {
    assert.deepEqual(A.basicPasswords(bad), [], String(bad).slice(0, 20))
  }
  assert.equal(A.roleFromBasicHeader(basic('test-admin-pass')), 'admin')
  assert.equal(A.roleFromBasicHeader(basic('test-staff:pass:with:colons')), 'staff')
  assert.equal(A.roleFromBasicHeader(basic('うけつけ-パスワード-2030')), 'reception')
  // 途中まで合っていても通さない（前は2つ目の「:」で切って「test-staff」だけを比べていた）
  for (const near of ['test-staff', 'test-staff:pass', 'test-admin-pas', 'test-admin-pass ', 'TEST-ADMIN-PASS', '']) assert.equal(A.roleFromPassword(near), null, near)
})

await test('proxy：「:」入り・日本語のパスワードでも入れる。Cookie は https のときだけ送る印が付く', async () => {
  assert.equal(roleGiven(open('/dashboard', { pass: 'test-staff:pass:with:colons', ip: '198.51.100.2' })), 'staff')
  assert.equal(roleGiven(open('/uketsuke', { pass: 'うけつけ-パスワード-2030', ip: '198.51.100.2' })), 'reception')
  const res = open('/dashboard', { pass: 'test-admin-pass', ip: '198.51.100.2' })
  assert.equal(roleGiven(res), 'admin')
  assert.match(res.headers.get('set-cookie') ?? '', /mk_role=admin; Path=\/; Secure; SameSite=lax/i)
  // 定期実行の通り道の「院長のパスワードで今すぐ実行」も、同じ読み方
  process.env.CRON_SECRET = 'cron-secret'
  const cron = (authorization) => A.cronOrAdmin(new NextRequest(`${APP}/api/marketing/jobs/run`, { headers: { authorization } }))
  assert.equal(cron('Bearer cron-secret'), true)
  assert.equal(cron('Bearer cron-secre'), false)
  assert.equal(cron(basic('test-admin-pass')), true)
  assert.equal(cron(basic('test-staff:pass:with:colons')), false)
  delete process.env.CRON_SECRET
})

const MAX = G.MAX_DISTINCT

await test(`見はり（単体）：ちがうまちがいが${MAX}種類つづいたら止める。同じまちがいのくり返しは1つと数える。時間がたてば解ける`, () => {
  const g = G.createLoginGuard()
  const t0 = 1_000_000
  // 古いパスワードを覚えたままの端末が、同じまちがいを何度も送ってくる（15秒ごと）：止めない
  for (let i = 0; i < 200; i += 1) assert.equal(g.noteWrong('clinic', 'old-pass', t0 + i * 15_000), false)
  assert.equal(g.blockedFor('clinic', 'x', t0 + 200 * 15_000), 0)
  // 総当たり：MAX-1 種類までは止めない、MAX 種類めで止める
  assert.equal(MAX, 20)
  for (let i = 0; i < MAX - 1; i += 1) assert.equal(g.noteWrong('attacker', `guess-${i}`, t0 + i), false)
  assert.equal(g.blockedFor('attacker', 'guess-new', t0 + 100), 0)
  assert.equal(g.noteWrong('attacker', 'guess-last', t0 + 100), true)
  assert.equal(g.blockedFor('attacker', 'guess-new', t0 + 101), G.LOCK_MS - 1)
  // 止めているあいだに届いても、時間はのびない。ほかの相手は止まらない
  assert.equal(g.noteWrong('attacker', 'guess-more', t0 + 60_000), true)
  assert.equal(g.blockedFor('attacker', 'guess-new', t0 + 60_001), G.LOCK_MS - 60_001 + 100)
  assert.equal(g.blockedFor('someone-else', 'guess-new', t0 + 60_001), 0)
  // 時間がたてば解けて、数え直し
  assert.equal(g.blockedFor('attacker', 'guess-new', t0 + 100 + G.LOCK_MS), 0)
  assert.equal(g.noteWrong('attacker', 'guess-again', t0 + 101 + G.LOCK_MS), false)
  // 数える時間（15分）をまたいだまちがいは、足さない
  const slow = G.createLoginGuard()
  for (let i = 0; i < MAX * 3; i += 1) assert.equal(slow.noteWrong('slow', `guess-${i}`, t0 + i * (G.WINDOW_MS / (MAX / 2))), false)
})

await test('見はり（単体）：止める前に通ったことのあるパスワードは、止めているあいだも通す。当てずっぽうで当たっても、止めているあいだは通さない', () => {
  const g = G.createLoginGuard()
  const t0 = 2_000_000
  // 院の端末（同じ IP）が、ふだんから院長・受付のパスワードで使っている
  g.noteGood('clinic', 'admin-mark', t0)
  g.noteGood('clinic', 'reception-mark', t0)
  // 同じ IP のだれかが、まちがいを続けて止まった
  for (let i = 0; i < MAX; i += 1) g.noteWrong('clinic', `guess-${i}`, t0 + 1000 + i)
  assert.ok(g.blockedFor('clinic', 'guess-x', t0 + 2000) > 0)
  // 使えていた端末は止まらない
  assert.equal(g.blockedFor('clinic', 'admin-mark', t0 + 2000), 0)
  assert.equal(g.blockedFor('clinic', 'reception-mark', t0 + 2000), 0)
  // 外の相手（別の IP）は「通ったことがある」が無いので、止めているあいだは正しいパスワードでも通らない
  for (let i = 0; i < MAX; i += 1) g.noteWrong('outside', `guess-${i}`, t0 + i)
  assert.ok(g.blockedFor('outside', 'admin-mark', t0 + 20) > 0)
  // 正しく入れても、まちがいの数は消えない（合間に受付で入り直して、数え直させない）
  const h = G.createLoginGuard()
  for (let i = 0; i < MAX - 1; i += 1) h.noteWrong('ex-staff', `guess-${i}`, t0 + i)
  h.noteGood('ex-staff', 'reception-mark', t0 + 100)
  assert.equal(h.noteWrong('ex-staff', 'guess-last', t0 + 101), true)
  assert.ok(h.blockedFor('ex-staff', 'admin-mark', t0 + 102) > 0)
  assert.equal(h.blockedFor('ex-staff', 'reception-mark', t0 + 102), 0)
  // 覚える相手の数には上限がある（古いものから捨てる）
  const small = G.createLoginGuard({ maxClients: 3 })
  for (let i = 0; i < 10; i += 1) small.noteWrong(`ip-${i}`, 'g', t0)
  assert.equal(small.size(), 3)
})

await test(`proxy：外からパスワードを次々に試すと、${MAX}種類めから 429。その相手は、正しいパスワードでも しばらく通らない。ほかの相手は今までどおり`, async () => {
  const ip = '203.0.113.50'
  for (let i = 0; i < MAX - 1; i += 1) assert.equal(open('/dashboard', { pass: `guess-${i}`, ip }).status, 401, `guess-${i}`)
  const last = open('/dashboard', { pass: 'guess-last', ip })
  assert.equal(last.status, 429)
  assert.equal(last.headers.get('www-authenticate'), null) // パスワードの入力画面を出し直さない
  assert.ok(Number(last.headers.get('retry-after')) > 60)
  assert.match(await last.text(), /しばらく開けません/)
  // 止めているあいだ：当たっても通さない（中身を確かめない）
  assert.equal(open('/dashboard', { pass: 'test-admin-pass', ip }).status, 429)
  assert.equal(open('/api/sync', { pass: 'test-admin-pass', ip, headers: { accept: 'application/json' } }).status, 429)
  assert.deepEqual(await open('/api/sync', { pass: 'guess-x', ip, headers: { accept: 'application/json' } }).json(), { error: 'しばらく開けません' })
  // パスワードを付けていない通信には、今までどおり 401（入力画面）
  assert.equal(open('/dashboard', { ip }).status, 401)
  // ほかの相手は今までどおり
  assert.equal(open('/dashboard', { pass: 'test-admin-pass', ip: '203.0.113.51' }).status, 200)
  // 外から呼ばれる通り道（LINE の通知など）は、止めている相手からでも今までどおり
  assert.equal(open('/api/marketing/line/webhook', { pass: 'guess-x', ip, method: 'POST' }).status, 200)
})

await test('proxy：院の端末（ふだん使えている）は、同じ IP のだれかがまちがいを続けても止まらない。同じまちがいのくり返しでは止まらない', async () => {
  const ip = '203.0.113.60'
  assert.equal(open('/patients', { pass: 'test-admin-pass', ip }).status, 200)
  assert.equal(open('/uketsuke', { pass: 'うけつけ-パスワード-2030', ip }).status, 200)
  // 古いパスワードを覚えた端末が、同じまちがいを送りつづける：止まらない
  for (let i = 0; i < 50; i += 1) assert.equal(open('/api/sync', { pass: 'old-password', ip, headers: { accept: 'application/json' } }).status, 401)
  assert.equal(open('/patients', { pass: 'test-staff:pass:with:colons', ip }).status, 200)
  // 同じ IP のだれかが、ちがうパスワードを次々に試す：止まる
  for (let i = 0; i < MAX; i += 1) open('/dashboard', { pass: `try-${i}`, ip })
  assert.equal(open('/dashboard', { pass: 'try-99', ip }).status, 429)
  // 使えていた院長・受付・スタッフの端末は、そのまま使える
  assert.equal(open('/patients', { pass: 'test-admin-pass', ip }).status, 200)
  assert.equal(open('/uketsuke', { pass: 'うけつけ-パスワード-2030', ip }).status, 200)
  assert.equal(open('/patients', { pass: 'test-staff:pass:with:colons', ip }).status, 200)
  // 受付は、止めているあいだも受付のまま（カルテは開けない）
  assert.equal(open('/patients', { pass: 'うけつけ-パスワード-2030', ip }).status, 307)
})

await test('proxy：見はりは LOGIN_GUARD=off で止められる（まちがいで院が締め出されたときの逃げ道）', async () => {
  const ip = '203.0.113.70'
  process.env.LOGIN_GUARD = 'off'
  for (let i = 0; i < MAX * 2; i += 1) assert.equal(open('/dashboard', { pass: `guess-${i}`, ip }).status, 401)
  assert.equal(open('/dashboard', { pass: 'test-admin-pass', ip }).status, 200)
  delete process.env.LOGIN_GUARD
  assert.equal(G.loginGuardEnabled(), true)
})

await test('proxy：ほかのサイトのページから送られてきた書きこみ（POST など）は断る。院内アプリ自身からの書きこみ・読むだけは今までどおり', async () => {
  const ip = '198.51.100.80'
  const admin = 'test-admin-pass'
  const post = (path, headers, pass = admin) => open(path, { pass, ip, method: 'POST', headers: { accept: 'application/json', ...headers } })
  // ほかのサイトから（ブラウザが覚えているパスワードが付いてくる）
  for (const headers of [{ 'sec-fetch-site': 'cross-site' }, { 'sec-fetch-site': 'same-site' }, { origin: 'https://evil.example' }, { origin: 'null' }, { origin: 'https://yuuki-rehab.vercel.app.evil.example' }]) {
    for (const path of ['/api/marketing/jobs', '/api/sync', '/api/line-link/visit-plan', '/api/reception/visit-plans', '/api/karte/photos', '/patients']) {
      const res = post(path, headers)
      assert.equal(res.status, 403, `${path} ${JSON.stringify(headers)}`)
      assert.equal(roleGiven(res), null)
    }
  }
  assert.deepEqual(await post('/api/sync', { 'sec-fetch-site': 'cross-site' }).json(), { error: 'ほかのサイトからの操作は受けつけません' })
  for (const method of ['PUT', 'PATCH', 'DELETE']) assert.equal(open('/api/marketing/jobs', { pass: admin, ip, method, headers: { 'sec-fetch-site': 'cross-site' } }).status, 403, method)
  // 院内アプリ自身から
  for (const headers of [{ 'sec-fetch-site': 'same-origin' }, { 'sec-fetch-site': 'same-origin', origin: APP }, { origin: APP }, { 'sec-fetch-site': 'none' }, {}]) {
    assert.equal(roleGiven(post('/api/marketing/jobs', headers)), 'admin', JSON.stringify(headers))
  }
  assert.equal(roleGiven(post('/api/reception/visit-plans', { 'sec-fetch-site': 'same-origin' }, 'うけつけ-パスワード-2030')), 'reception')
  // 読むだけ（LINE のお知らせ・ブックマークから画面を開く）は、ほかのサイトからでも今までどおり
  assert.equal(roleGiven(open('/marketing/autopilot?week=2030-01-07', { pass: admin, ip, headers: { 'sec-fetch-site': 'cross-site' } })), 'admin')
  assert.equal(open('/dashboard', { ip, headers: { 'sec-fetch-site': 'cross-site' } }).status, 401)
  // 外から呼ばれる通り道（LINE・予約システム・定期実行・動画の保存完了の通知）は、今までどおり
  for (const path of ['/api/marketing/line/webhook', '/api/marketing/reservation-notify', '/api/marketing/jobs/run', '/api/backup/monthly']) {
    assert.equal(open(path, { ip, method: 'POST', headers: { 'sec-fetch-site': 'cross-site', origin: 'https://example.com' } }).status, 200, path)
  }
  assert.equal(open('/api/upload', { ip, method: 'POST', headers: { 'x-vercel-signature': 'sig', origin: 'https://blob.vercel-storage.com' } }).status, 200)
})

await test('proxy：受付のパスワードを、決めた IP アドレス（院のネットワーク）からだけにできる。院長・スタッフには掛けない', async () => {
  process.env.MARKETING_RECEPTION_ALLOWED_IPS = '203.0.113.5, 192.0.2.0/24 2001:db8:12:34:*'
  const reception = 'うけつけ-パスワード-2030'
  for (const ip of ['203.0.113.5', '192.0.2.77', '2001:db8:12:34:aaaa:bbbb:cccc:dddd', '::ffff:203.0.113.5']) {
    assert.equal(roleGiven(open('/uketsuke', { pass: reception, ip })), 'reception', ip)
    assert.equal(roleGiven(open('/api/reception/visit-plans', { pass: reception, ip })), 'reception', ip)
  }
  for (const ip of ['203.0.113.6', '192.0.3.1', '2001:db8:12:35::1', '198.51.100.9']) {
    const res = open('/uketsuke', { pass: reception, ip })
    assert.equal(res.status, 403, ip)
    assert.equal(roleGiven(res), null)
    const body = await res.text()
    assert.match(body, /院のネットワークからだけ使えます/)
    assert.ok(body.includes(`この端末の IP アドレス：${ip}`))
    assert.equal(open('/api/reception/visit-plans', { pass: reception, ip, headers: { accept: 'application/json' } }).status, 403)
    assert.equal(open('/api/yoyaku/admin-url', { pass: reception, ip, headers: { accept: 'application/json' } }).status, 403)
    // 院長・スタッフは、どこからでも今までどおり
    assert.equal(roleGiven(open('/dashboard', { pass: 'test-admin-pass', ip })), 'admin')
    assert.equal(roleGiven(open('/uketsuke', { pass: 'test-staff:pass:with:colons', ip })), 'staff')
  }
  // 相手のアドレスに変な文字が入っていても、そのまま画面には出さない
  const odd = await open('/uketsuke', { pass: reception, ip: '<script>alert(1)</script>' }).text()
  assert.ok(!odd.includes('<script>'))
  // 入れていなければ、どこからでも（今までどおり）
  delete process.env.MARKETING_RECEPTION_ALLOWED_IPS
  assert.equal(roleGiven(open('/uketsuke', { pass: reception, ip: '198.51.100.9' })), 'reception')
})

await test('IP アドレスの決まりの読み方', () => {
  assert.deepEqual(IP.parseIpRules(' 203.0.113.5,192.0.2.0/24\n2001:db8:*、198.51.100.1 '), ['203.0.113.5', '192.0.2.0/24', '2001:db8:*', '198.51.100.1'])
  assert.deepEqual(IP.parseIpRules(undefined), [])
  assert.equal(IP.ipAllowed('198.51.100.1', []), true)
  assert.equal(IP.ipMatches('203.0.113.5', '203.0.113.5'), true)
  assert.equal(IP.ipMatches('203.0.113.50', '203.0.113.5'), false)
  assert.equal(IP.ipMatches('192.0.2.255', '192.0.2.0/24'), true)
  assert.equal(IP.ipMatches('192.0.3.0', '192.0.2.0/24'), false)
  assert.equal(IP.ipMatches('192.0.2.130', '192.0.2.128/25'), true)
  assert.equal(IP.ipMatches('192.0.2.127', '192.0.2.128/25'), false)
  assert.equal(IP.ipMatches('203.0.113.5', '203.0.113.5/32'), true)
  assert.equal(IP.ipMatches('2001:DB8:12:34::1', '2001:db8:12:34:*'), true)
  assert.equal(IP.ipMatches('2001:db8:12:35::1', '2001:db8:12:34:*'), false)
  // 「どこからでも」になってしまう書き方は、決まりとして受けつけない（掛けたつもりで掛かっていない、を防ぐ）
  for (const open of ['*', '0.0.0.0/0', '10.0.0.0/4', '2*']) assert.equal(IP.ipMatches('198.51.100.1', open), false, open)
  assert.equal(IP.ipAllowed('198.51.100.1', ['*']), false)
  assert.equal(IP.ipMatches('unknown', '203.0.113.5'), false)
  // Vercel が付けるヘッダーから読む（3つとも同じ値。Vercel 専用のものを先に見る）
  assert.equal(A.clientIp(new Headers({ 'x-vercel-forwarded-for': '203.0.113.5', 'x-forwarded-for': '198.51.100.1', 'x-real-ip': '198.51.100.2' })), '203.0.113.5')
  assert.equal(A.clientIp(new Headers({ 'x-forwarded-for': '198.51.100.1, 10.0.0.1', 'x-real-ip': '198.51.100.2' })), '198.51.100.1')
  assert.equal(A.clientIp(new Headers({ 'x-real-ip': ' 203.0.113.5 ' })), '203.0.113.5')
  assert.equal(A.clientIp(new Headers()), 'unknown')
})

await test('proxy：本番で院長のパスワードの設定が外れていたら、開けっぱなしにせず閉じる。手元の開発・プレビューは今までどおり', async () => {
  delete process.env.MARKETING_ADMIN_PASSWORD
  // 手元の開発・プレビュー：何もしない（今までどおり）
  for (const env of [undefined, 'preview', 'development']) {
    if (env) process.env.VERCEL_ENV = env
    else delete process.env.VERCEL_ENV
    assert.equal(open('/patients').status, 200, String(env))
    assert.equal(open('/api/sync', { headers: { accept: 'application/json' } }).status, 200, String(env))
  }
  // 本番：閉じる（カルテも API も）。外から呼ばれる通り道は、それぞれの合言葉で守っているので通す
  process.env.VERCEL_ENV = 'production'
  for (const path of ['/dashboard', '/patients/abc', '/yoyaku', '/marketing/sales', '/uketsuke', '/api/sync', '/api/karte/photos', '/api/backup', '/api/reception/visit-plans']) {
    const res = open(path)
    assert.equal(res.status, 503, path)
    assert.match(await res.text(), /設定を確かめてください/)
  }
  assert.equal(open('/api/sync', { pass: 'anything', headers: { accept: 'application/json' } }).status, 503)
  for (const path of ['/api/marketing/line/webhook', '/api/marketing/go', '/api/marketing/jobs/run']) assert.equal(open(path).status, 200, path)
  assert.equal(open('/api/upload', { method: 'POST', headers: { 'x-vercel-signature': 'sig' } }).status, 200)
  // 設定を入れ直せば、今までどおり
  process.env.MARKETING_ADMIN_PASSWORD = 'test-admin-pass'
  assert.equal(open('/patients', { ip: '198.51.100.90' }).status, 401)
  assert.equal(roleGiven(open('/patients', { pass: 'test-admin-pass', ip: '198.51.100.90' })), 'admin')
  delete process.env.VERCEL_ENV
})

await test('応答ヘッダー：どの応答にも nosniff・Referrer-Policy。院内アプリ・受付の画面と API は、ほかのサイトの枠の中に出させない', async () => {
  const config = (await import('../next.config.ts')).default
  const rules = await config.headers()
  const find = (source) => Object.fromEntries((rules.find((r) => r.source === source)?.headers ?? []).map((h) => [h.key, h.value]))
  assert.deepEqual(find('/:path*'), { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'strict-origin-when-cross-origin' })
  const noFrame = { 'X-Frame-Options': 'SAMEORIGIN', 'Content-Security-Policy': "frame-ancestors 'self'" }
  for (const page of ['/dashboard', '/patients', '/yoyaku', '/marketing', '/uketsuke', '/login']) {
    assert.deepEqual(find(page), noFrame, page)
    assert.deepEqual(find(`${page}/:path*`), noFrame, page)
  }
  assert.deepEqual(find('/api/:path*'), noFrame)
  // 患者さんがホームページ・LINE から開く公開ページには、枠の決まりを掛けない（/yoyaku の決まりが /yoyaku-net に掛からない）
  assert.ok(!rules.some((r) => /yoyaku-net|liff/.test(r.source)))
  assert.ok(!rules.some((r) => r.source === '/yoyaku:path*' || r.source === '/yoyaku(.*)'))
  // 今までの決まり（紹介の動画を検索に出さない）は残っている
  assert.deepEqual(find('/intro/:path*'), { 'X-Robots-Tag': 'noindex, nofollow' })
})

console.log(`\n${passed} 件すべて通過`)
