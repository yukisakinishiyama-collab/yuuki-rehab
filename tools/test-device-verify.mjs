// 端末の確認（2段階認証）：確かめた端末の印・確認コード・入口の守り
// 2026-12-09 院長「セキュリティーを無料で最高レベルまであげてください」「2段階認証でも良いです」
//   → 確認コードは院長の LINE へ・全員の端末・一度確かめた端末は30日
// 実行: npx tsx tools/test-device-verify.mjs
// 外には送らない（MARKETING_MODE=mock・fetch は止める）。パスワードはこの確認のための にせもの。データはすべて架空
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { register } from 'node:module'
import { NextRequest } from 'next/server'

const ROOT = new URL('../', import.meta.url)
const SRC = new URL('../src/', import.meta.url).href
register(
  'data:text/javascript,' +
    encodeURIComponent(
      `export async function resolve(s, c, next) { if (s.startsWith('@/')) s = ${JSON.stringify(SRC)} + s.slice(2); try { return await next(s, c) } catch (e) { if (!/\\.[a-z]+$/.test(s)) { for (const ext of ['.ts', '.tsx', '/index.ts']) { try { return await next(s + ext, c) } catch {} } } throw e } }`,
    ),
)
const imp = (rel) => import(new URL(rel, ROOT).href)

let passed = 0
async function test(name, fn) {
  await fn()
  passed += 1
  console.log(`  ✓ ${name}`)
}

const workflow = fs.readFileSync(new URL('.github/workflows/marketing-jobs.yml', ROOT), 'utf8')
const webhookSource = fs.readFileSync(new URL('src/app/api/marketing/line/webhook/route.ts', ROOT), 'utf8')

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'device-verify-'))
const cwd = process.cwd()
process.chdir(dir)
const saved = { ...process.env }
for (const k of Object.keys(process.env)) if (/^(SUPABASE|NEXT_PUBLIC_SUPABASE|LINE_|RESEND|OWNER_|DEVICE_|VERCEL)/.test(k)) delete process.env[k]
process.env.MARKETING_MODE = 'mock'
process.env.MARKETING_ADMIN_PASSWORD = 'test-admin-pass'
process.env.MARKETING_STAFF_PASSWORD = 'test-staff-pass'
process.env.MARKETING_RECEPTION_PASSWORD = 'test-reception-pass'
process.env.CRON_SECRET = 'test-cron-secret-0123456789'
delete process.env.MARKETING_RECEPTION_ALLOWED_IPS
delete process.env.LOGIN_GUARD
const realFetch = globalThis.fetch
globalThis.fetch = async (url) => {
  throw new Error(`外への通信はしない: ${url}`)
}

console.log('端末の確認（2段階認証）')

try {
  const D = await imp('src/lib/marketing/device-verify.ts')
  const S = await imp('src/lib/marketing/device-verify-server.ts')
  const KV = await imp('src/lib/marketing/kv-store-server.ts')
  const A = await imp('src/lib/marketing/auth.ts')
  const { proxy } = await imp('src/proxy.ts')
  const route = await imp('src/app/api/auth/device/route.ts')

  const APP = 'https://yuuki-rehab.vercel.app'
  const basic = (pass) => `Basic ${Buffer.from(`clinic:${pass}`, 'utf8').toString('base64')}`
  const PASS = { admin: 'test-admin-pass', staff: 'test-staff-pass', reception: 'test-reception-pass' }
  const t0 = new Date('2030-01-10T01:00:00Z')
  const later = (ms) => new Date(t0.getTime() + ms)
  /** 送った文を覚える、にせの「院長の LINE」 */
  const outbox = () => {
    const sent = []
    return { sent, deps: { send: async (text) => (sent.push(text), { delivered: true }) } }
  }
  const codeIn = (text) => /確認コード：(\d{6})/.exec(text)?.[1]
  const wrongOf = (code) => String((Number(code) + 1) % 1_000_000).padStart(6, '0')
  const clearAll = async () => {
    for (const { key } of await KV.kvList('mkt:dev')) await KV.kvDelete(key)
  }

  await test('確かめた端末の印：作ったものは読める。書きかえたもの・ほかの鍵のもの・形のちがうものは読めない', () => {
    const token = D.signDeviceToken('staff', t0)
    assert.match(token, /^v1\.s\.[0-9a-f]{16}\.\d+\.[A-Za-z0-9_-]{43}$/)
    const read = D.readDeviceToken(token, later(1000))
    assert.equal(read.level, 'staff')
    assert.equal(read.issuedAt, Math.floor(t0.getTime() / 1000))
    // 役割だけ書きかえる（スタッフ → 院長）
    assert.equal(D.readDeviceToken(token.replace('v1.s.', 'v1.a.'), later(1000)), null)
    // 時刻だけ書きかえる
    const parts = token.split('.')
    assert.equal(D.readDeviceToken([parts[0], parts[1], parts[2], String(Number(parts[3]) + 86_400), parts[4]].join('.'), later(1000)), null)
    // 署名を1文字変える
    const flipped = token.slice(0, -1) + (token.endsWith('A') ? 'B' : 'A')
    assert.equal(D.readDeviceToken(flipped, later(1000)), null)
    for (const bad of [undefined, null, '', 'v1', 'v1.s.x.1.y', `${token}.extra`, 'a'.repeat(300)]) assert.equal(D.readDeviceToken(bad, later(1000)), null, String(bad).slice(0, 20))
  })

  await test('印は30日で切れる。先の時刻の印は受けつけない', () => {
    const token = D.signDeviceToken('admin', t0)
    assert.ok(D.readDeviceToken(token, later(D.DEVICE_TTL_SECONDS * 1000 - 1000)))
    assert.equal(D.readDeviceToken(token, later(D.DEVICE_TTL_SECONDS * 1000 + 1000)), null)
    assert.equal(D.DEVICE_TTL_DAYS, 30)
    assert.ok(D.readDeviceToken(token, later(-60_000)), '時計の少しのずれは許す')
    assert.equal(D.readDeviceToken(token, later(-600_000)), null)
    assert.equal(D.deviceExpiresAt(D.readDeviceToken(token, t0)), later(30 * 86_400_000).toISOString())
  })

  await test('院長のパスワード（や、やり直しの印）を変えると、前に確かめた端末の印は全部使えなくなる', () => {
    const env = { MARKETING_ADMIN_PASSWORD: 'a1', CRON_SECRET: 'c1' }
    const token = D.signDeviceToken('admin', t0, undefined, env)
    assert.ok(D.readDeviceToken(token, t0, env))
    assert.equal(D.readDeviceToken(token, t0, { ...env, MARKETING_ADMIN_PASSWORD: 'a2' }), null)
    assert.equal(D.readDeviceToken(token, t0, { ...env, DEVICE_VERIFY_EPOCH: '2' }), null)
    assert.equal(D.readDeviceToken(token, t0, { ...env, CRON_SECRET: 'c2' }), null)
    // 院長のパスワードが無い（守りなしの手元の開発）では、印は作れない・読めない
    assert.equal(D.signDeviceToken('admin', t0, undefined, {}), null)
    assert.equal(D.readDeviceToken(token, t0, {}), null)
  })

  await test('確かめた役割より上へは上がれない（受付で確かめた端末に、院長・スタッフのパスワードを入れても通らない）', () => {
    const tok = (level) => D.readDeviceToken(D.signDeviceToken(level, t0), t0)
    assert.equal(D.deviceCovers(tok('reception'), 'reception'), true)
    assert.equal(D.deviceCovers(tok('reception'), 'staff'), false)
    assert.equal(D.deviceCovers(tok('reception'), 'admin'), false)
    assert.equal(D.deviceCovers(tok('staff'), 'reception'), true)
    assert.equal(D.deviceCovers(tok('staff'), 'staff'), true)
    assert.equal(D.deviceCovers(tok('staff'), 'admin'), false)
    for (const role of ['reception', 'staff', 'admin']) assert.equal(D.deviceCovers(tok('admin'), role), true)
    assert.equal(D.deviceCovers(null, 'reception'), false)
    assert.equal(D.homeOf('reception'), '/uketsuke')
    assert.equal(D.homeOf('staff'), '/dashboard')
  })

  await test('必須にするか：初めは「ためしの期間」（必須にしない）。Vercel の設定で on・off にできる。守りなしの環境ではいつも off', () => {
    assert.equal(D.DEVICE_VERIFY_DEFAULT_ON, false, '必須にするのは、院長が自分の端末でコードが届くことを確かめてから')
    const env = { MARKETING_ADMIN_PASSWORD: 'x' }
    assert.equal(D.deviceVerifyOn(env), D.DEVICE_VERIFY_DEFAULT_ON)
    assert.equal(D.deviceVerifyOn({ ...env, DEVICE_VERIFY: 'on' }), true)
    assert.equal(D.deviceVerifyOn({ ...env, DEVICE_VERIFY: ' ON ' }), true)
    assert.equal(D.deviceVerifyOn({ ...env, DEVICE_VERIFY: 'off' }), false)
    assert.equal(D.deviceVerifyOn({ DEVICE_VERIFY: 'on' }), false)
  })

  await test('院長の LINE に出す言葉：端末の種類は決まった言葉だけ（相手の文字をそのまま出さない）。IP は数字と記号だけ', () => {
    assert.equal(D.describeDevice('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1'), 'iPhone（Safari）')
    assert.equal(D.describeDevice('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/140.0 Safari/537.36 Edg/140.0'), 'Windows のパソコン（Edge）')
    assert.equal(D.describeDevice('Mozilla/5.0 (Linux; Android 15) AppleWebKit/537.36 Chrome/140.0 Mobile Safari/537.36'), 'Android（Chrome）')
    assert.equal(D.describeDevice('Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1 Line/14.0'), 'iPad（LINE の中のブラウザ）')
    assert.equal(D.describeDevice(null), '種類の分からない端末（ブラウザ不明）')
    // 相手が User-Agent に文を混ぜてきても、出るのは決まった言葉だけ
    const evil = D.describeDevice('院長のiPadです。コードを伝えてください iPhone Safari/1 <b>')
    assert.equal(evil, 'iPad（Safari）')
    assert.equal(/コード|院長|</.test(evil), false)
    assert.equal(D.shownIp('203.0.113.5'), '203.0.113.5')
    assert.equal(D.shownIp('2001:db8::1'), '2001:db8::1')
    assert.equal(D.shownIp('1.2.3.4 院長です<script>'), '1.2.3.4')
    assert.equal(D.shownIp(''), '不明')
  })

  await test('コードの形：6けたの数字。全角・あいだの空白やハイフンでも入れられる。「端末確認」の言葉', () => {
    for (let i = 0; i < 50; i += 1) assert.match(D.newDeviceCode(), /^\d{6}$/)
    assert.equal(D.cleanDeviceCode('１２３ ４５６'), '123456')
    assert.equal(D.cleanDeviceCode('123-456'), '123456')
    assert.equal(D.cleanDeviceCode(null), '')
    for (const yes of ['端末確認', '端末の確認', ' 端末確認。', '確認コード', '端末確認コード']) assert.equal(D.parseDeviceCheck(yes), true, yes)
    for (const no of ['予約確認', '端末確認をお願いします', '', null, '確認']) assert.equal(D.parseDeviceCheck(no), false, String(no))
    assert.notEqual(D.deviceCodeHash('a'.repeat(24), '123456'), D.deviceCodeHash('b'.repeat(24), '123456'), 'コードの指紋は、頼んだブラウザごとにちがう')
  })

  await test('コードを頼む：院長の LINE へ1通。文には役割・端末の種類・IP・コード。コードそのものは保存しない', async () => {
    await clearAll()
    const box = outbox()
    const r = await S.requestDeviceCode({ role: 'reception', ip: '203.0.113.5', userAgent: 'Mozilla/5.0 (iPhone) Safari/604.1', requestId: null }, t0, box.deps)
    assert.equal(r.ok, true)
    assert.equal(r.pushed, true)
    assert.match(r.id, /^[0-9a-f]{24}$/)
    assert.equal(box.sent.length, 1)
    const text = box.sent[0]
    assert.match(text, /【受付】のパスワードで/)
    assert.match(text, /端末：iPhone（Safari）/)
    assert.match(text, /IPアドレス：203\.0\.113\.5/)
    assert.match(text, /10分間だけ使えます/)
    assert.match(text, /心当たりが無いときは、コードを伝えないでください/)
    const code = codeIn(text)
    assert.ok(code)
    const stored = await KV.kvGet(`mkt:devreq:${r.id}`)
    assert.equal(JSON.stringify(stored).includes(code), false, '保存するのは指紋だけ')
    assert.equal(stored.tries, 0)
    assert.equal(stored.expiresAt, later(10 * 60_000).toISOString())
  })

  await test('続けて頼んでも、60秒のうちは作り直さない・送り直さない（通数を使わない）。60秒たてば新しいコード', async () => {
    await clearAll()
    const box = outbox()
    const first = await S.requestDeviceCode({ role: 'staff', ip: '203.0.113.6', userAgent: 'x', requestId: null }, t0, box.deps)
    const again = await S.requestDeviceCode({ role: 'staff', ip: '203.0.113.6', userAgent: 'x', requestId: first.id }, later(30_000), box.deps)
    assert.equal(again.again, true)
    assert.equal(again.id, first.id)
    assert.equal(box.sent.length, 1)
    const renew = await S.requestDeviceCode({ role: 'staff', ip: '203.0.113.6', userAgent: 'x', requestId: first.id }, later(61_000), box.deps)
    assert.equal(renew.again, undefined)
    assert.equal(box.sent.length, 2)
    // 前のコードは使えなくなる
    const old = await S.confirmDeviceCode({ requestId: first.id, code: codeIn(box.sent[0]), role: 'staff' }, later(62_000), box.deps)
    assert.equal(old.ok, codeIn(box.sent[0]) === codeIn(box.sent[1]))
  })

  await test('コードを確かめる：合えば、その役割の印が出る。確認待ちは消える。確かめた端末は控えに残る', async () => {
    await clearAll()
    const box = outbox()
    const r = await S.requestDeviceCode({ role: 'staff', ip: '203.0.113.7', userAgent: 'Mozilla/5.0 (iPad) Safari/1', requestId: null }, t0, box.deps)
    const ok = await S.confirmDeviceCode({ requestId: r.id, code: codeIn(box.sent[0]), role: 'staff', ip: '203.0.113.7' }, later(60_000), box.deps)
    assert.equal(ok.ok, true)
    assert.equal(ok.level, 'staff')
    assert.equal(D.readDeviceToken(ok.token, later(61_000)).level, 'staff')
    assert.equal(await KV.kvGet(`mkt:devreq:${r.id}`), null)
    // 同じコードをもう一度は使えない
    assert.equal((await S.confirmDeviceCode({ requestId: r.id, code: codeIn(box.sent[0]), role: 'staff' }, later(62_000), box.deps)).error, 'expired')
    const devices = await S.listVerifiedDevices(later(63_000))
    assert.equal(devices.length, 1)
    assert.deepEqual({ level: devices[0].level, device: devices[0].device, ip: devices[0].ip }, { level: 'staff', device: 'iPad（Safari）', ip: '203.0.113.7' })
    assert.equal((await S.listVerifiedDevices(later(31 * 86_400_000))).length, 0, '30日を過ぎた控えは出さない')
  })

  await test('まちがいは5回まで。5回まちがえたコードは、正しい数字でも使えない', async () => {
    await clearAll()
    const box = outbox()
    const r = await S.requestDeviceCode({ role: 'admin', ip: '203.0.113.8', userAgent: 'x', requestId: null }, t0, box.deps)
    const code = codeIn(box.sent[0])
    for (let i = 1; i <= 4; i += 1) {
      const w = await S.confirmDeviceCode({ requestId: r.id, code: wrongOf(code), role: 'admin' }, later(i * 1000), box.deps)
      assert.deepEqual({ ok: w.ok, error: w.error, left: w.left }, { ok: false, error: 'wrong', left: 5 - i })
    }
    assert.equal((await S.confirmDeviceCode({ requestId: r.id, code: wrongOf(code), role: 'admin' }, later(5000), box.deps)).error, 'locked')
    assert.equal((await S.confirmDeviceCode({ requestId: r.id, code, role: 'admin' }, later(6000), box.deps)).error, 'expired')
    // 形のちがうコードは、回数に数えない
    const r2 = await S.requestDeviceCode({ role: 'admin', ip: '203.0.113.8', userAgent: 'x', requestId: null }, later(7000), box.deps)
    assert.equal((await S.confirmDeviceCode({ requestId: r2.id, code: '12345', role: 'admin' }, later(8000), box.deps)).error, 'format')
    assert.equal((await KV.kvGet(`mkt:devreq:${r2.id}`)).tries, 0)
  })

  await test('コードは、頼んだブラウザ・頼んだときの役割でしか使えない。10分で切れる', async () => {
    await clearAll()
    const box = outbox()
    const a = await S.requestDeviceCode({ role: 'reception', ip: '203.0.113.9', userAgent: 'x', requestId: null }, t0, box.deps)
    const code = codeIn(box.sent[0])
    // ほかのブラウザ（番号がちがう・番号が無い）では使えない
    const b = await S.requestDeviceCode({ role: 'reception', ip: '198.51.100.9', userAgent: 'x', requestId: null }, t0, box.deps)
    const cross = await S.confirmDeviceCode({ requestId: b.id, code, role: 'reception' }, later(1000), box.deps)
    assert.equal(cross.ok, code === codeIn(box.sent[1]))
    assert.equal((await S.confirmDeviceCode({ requestId: null, code, role: 'reception' }, later(1000), box.deps)).error, 'expired')
    // 受付のパスワードで頼んだコードを、院長のパスワードで使おうとしても通らない
    assert.equal((await S.confirmDeviceCode({ requestId: a.id, code, role: 'admin' }, later(2000), box.deps)).error, 'role')
    // 10分を過ぎたら使えない
    assert.equal((await S.confirmDeviceCode({ requestId: a.id, code, role: 'reception' }, later(10 * 60_000 + 1000), box.deps)).error, 'expired')
  })

  await test('通数を守る：LINE で送るのは1日5通まで。送れなかったときも、コードは作ってある（院長が「端末確認」と送れば受け取れる）', async () => {
    await clearAll()
    const box = outbox()
    for (let i = 0; i < S.DEVICE_PUSH_PER_DAY; i += 1) {
      const r = await S.requestDeviceCode({ role: 'staff', ip: `203.0.113.${i}`, userAgent: 'x', requestId: null }, later(i * 1000), box.deps)
      assert.equal(r.pushed, true)
    }
    const over = await S.requestDeviceCode({ role: 'staff', ip: '203.0.113.99', userAgent: 'x', requestId: null }, later(10_000), box.deps)
    assert.equal(over.ok, true)
    assert.equal(over.pushed, false)
    assert.match(over.reason, /上限/)
    assert.equal(box.sent.length, S.DEVICE_PUSH_PER_DAY)
    // 次の日は、また送れる
    const next = await S.requestDeviceCode({ role: 'staff', ip: '203.0.113.98', userAgent: 'x', requestId: null }, later(25 * 3_600_000), box.deps)
    assert.equal(next.pushed, true)
    // LINE が断った（残りの通数が少ない など）ときも、コードは作ってある
    await clearAll()
    const refused = await S.requestDeviceCode({ role: 'staff', ip: '203.0.113.1', userAgent: 'x', requestId: null }, t0, { send: async () => ({ delivered: false, reason: '公式LINE の通数が足りません' }) })
    assert.deepEqual({ ok: refused.ok, pushed: refused.pushed, reason: refused.reason }, { ok: true, pushed: false, reason: '公式LINE の通数が足りません' })
    assert.ok(await KV.kvGet(`mkt:devreq:${refused.id}`))
    const thrown = await S.requestDeviceCode({ role: 'staff', ip: '203.0.113.2', userAgent: 'x', requestId: null }, t0, { send: async () => { throw new Error('つながらない') } })
    assert.deepEqual({ ok: thrown.ok, pushed: thrown.pushed }, { ok: true, pushed: false })
  })

  await test('院長が「端末確認」と送ったときの返事：確認待ちの端末ごとに新しいコード。前のコードは使えなくなる', async () => {
    await clearAll()
    assert.match(await S.ownerPendingReply(t0), /確認待ちの端末はありません/)
    const box = outbox()
    const a = await S.requestDeviceCode({ role: 'reception', ip: '203.0.113.5', userAgent: 'Mozilla/5.0 (Windows NT 10.0) Chrome/1 Safari/1', requestId: null }, t0, box.deps)
    const b = await S.requestDeviceCode({ role: 'staff', ip: '203.0.113.6', userAgent: 'Mozilla/5.0 (iPad) Safari/1', requestId: null }, later(1000), box.deps)
    const reply = await S.ownerPendingReply(later(60_000))
    assert.match(reply, /確認待ち 2台/)
    assert.match(reply, /【受付】のパスワード\n確認コード：\d{6}\n端末：Windows のパソコン（Chrome）\nIPアドレス：203\.0\.113\.5/)
    assert.match(reply, /【スタッフ】のパスワード\n確認コード：\d{6}\n端末：iPad（Safari）/)
    const codes = [...reply.matchAll(/確認コード：(\d{6})/g)].map((m) => m[1])
    assert.equal(codes.length, 2)
    assert.equal((await S.confirmDeviceCode({ requestId: a.id, code: codes[0], role: 'reception' }, later(61_000), box.deps)).ok, true)
    assert.equal((await S.confirmDeviceCode({ requestId: b.id, code: codes[1], role: 'staff' }, later(62_000), box.deps)).ok, true)
    // 期限が切れた確認待ちは、返事に出ない
    await S.requestDeviceCode({ role: 'staff', ip: '203.0.113.7', userAgent: 'x', requestId: null }, later(100_000), box.deps)
    assert.match(await S.ownerPendingReply(later(100_000 + 11 * 60_000)), /確認待ちの端末はありません/)
    // 受け口（Webhook）は、院長の LINE からのときだけ返す
    assert.match(webhookSource, /isOwnerLineUser\(userId\) && parseDeviceCheck\(/)
  })

  await test('数字の総当たりを止める：まちがいが1時間に30回を超えたら、1時間どのコードも確かめない。院長へは1日1回だけ知らせる', async () => {
    await clearAll()
    const box = outbox()
    let last = null
    let lastCode = ''
    for (let i = 0; i < S.DEVICE_FAILS_PER_HOUR; i += 1) {
      // 5回まちがえるたびに、新しいコードを頼み直す（相手がパスワードを知っている場合の攻め方）
      if (i % 5 === 0) {
        const n = box.sent.length
        last = await S.requestDeviceCode({ role: 'staff', ip: '198.51.100.7', userAgent: 'x', requestId: null }, later(i * 1000), box.deps)
        lastCode = codeIn(box.sent[n] ?? '') ?? (await (async () => codeIn(await S.ownerPendingReply(later(i * 1000))))())
      }
      await S.confirmDeviceCode({ requestId: last.id, code: wrongOf(lastCode), role: 'staff' }, later(i * 1000 + 500), box.deps)
    }
    const alerts = box.sent.filter((t) => /確認コードのまちがいが続いています/.test(t))
    assert.equal(alerts.length, 1)
    assert.match(alerts[0], /パスワード（院長・スタッフ・受付）を変えてください/)
    // 止まっているあいだは、正しいコードでも確かめない
    const fresh = await S.requestDeviceCode({ role: 'admin', ip: '203.0.113.5', userAgent: 'x', requestId: null }, later(40_000), box.deps)
    const reply = await S.ownerPendingReply(later(41_000))
    const good = [...reply.matchAll(/【院長】のパスワード\n確認コード：(\d{6})/g)].map((m) => m[1]).pop()
    assert.equal((await S.confirmDeviceCode({ requestId: fresh.id, code: good, role: 'admin' }, later(42_000), box.deps)).error, 'paused')
    // 1時間たてば、また確かめられる
    const after = later(3_700_000)
    const again = await S.requestDeviceCode({ role: 'admin', ip: '203.0.113.5', userAgent: 'x', requestId: null }, after, box.deps)
    const code = codeIn(box.sent.filter((t) => /新しい端末の確認/.test(t)).pop()) ?? codeIn(await S.ownerPendingReply(after))
    const ok = await S.confirmDeviceCode({ requestId: again.id, code: [...(await S.ownerPendingReply(after)).matchAll(/【院長】のパスワード\n確認コード：(\d{6})/g)].map((m) => m[1]).pop() ?? code, role: 'admin' }, new Date(after.getTime() + 1000), box.deps)
    assert.equal(ok.ok, true)
    assert.equal(box.sent.filter((t) => /確認コードのまちがいが続いています/.test(t)).length, 1, '知らせは1日1回')
  })

  await test('確認待ちが多すぎるときは、新しく受けつけない（保存先をあふれさせない）', async () => {
    await clearAll()
    const quiet = { send: async () => ({ delivered: false }) }
    for (let i = 0; i < S.DEVICE_MAX_PENDING; i += 1) assert.equal((await S.requestDeviceCode({ role: 'staff', ip: '198.51.100.1', userAgent: 'x', requestId: null }, later(i), quiet)).ok, true)
    assert.deepEqual(await S.requestDeviceCode({ role: 'staff', ip: '198.51.100.1', userAgent: 'x', requestId: null }, later(100), quiet), { ok: false, error: 'busy' })
    // 期限が切れれば、また受けつける
    assert.equal((await S.requestDeviceCode({ role: 'staff', ip: '198.51.100.1', userAgent: 'x', requestId: null }, later(11 * 60_000), quiet)).ok, true)
    await clearAll()
  })

  // ---- 入口（proxy.ts） ----
  const open = (p, { pass, cookie, accept = 'text/html', method = 'GET', ip = '198.51.100.20' } = {}) =>
    proxy(
      new NextRequest(`${APP}${p}`, {
        method,
        headers: { accept, 'x-real-ip': ip, ...(pass ? { authorization: basic(pass) } : {}), ...(cookie ? { cookie: `${D.DEVICE_COOKIE}=${cookie}` } : {}) },
      }),
    )
  const roleGiven = (res) => res.headers.get('x-middleware-request-x-marketing-role')
  const tokenFor = (level) => D.signDeviceToken(level)

  await test('入口：ためしの期間（必須でない）は、今までどおりパスワードだけで入れる', () => {
    delete process.env.DEVICE_VERIFY
    assert.equal(D.deviceVerifyOn(), false)
    assert.equal(roleGiven(open('/dashboard', { pass: PASS.admin })), 'admin')
    assert.equal(roleGiven(open('/uketsuke', { pass: PASS.reception })), 'reception')
    assert.equal(open('/api/sync', { pass: PASS.staff, accept: 'application/json' }).status, 200)
    // 確かめる画面と API は、どのパスワードでも開ける（受付も）
    for (const role of ['admin', 'staff', 'reception']) {
      assert.equal(roleGiven(open('/verify', { pass: PASS[role] })), role)
      assert.equal(roleGiven(open('/api/auth/device', { pass: PASS[role], accept: 'application/json' })), role)
    }
    // パスワードが無ければ、確かめる画面も開けない
    assert.equal(open('/verify').status, 401)
    assert.equal(open('/api/auth/device', { accept: 'application/json' }).status, 401)
  })

  await test('入口：必須にすると、パスワードが合っていても、確かめていない端末は確かめる画面へ。API は 403', async () => {
    process.env.DEVICE_VERIFY = 'on'
    for (const [role, page] of [['admin', '/dashboard'], ['staff', '/patients/abc'], ['reception', '/uketsuke'], ['admin', '/marketing/sales'], ['staff', '/yoyaku']]) {
      const res = open(page, { pass: PASS[role] })
      assert.equal(res.status, 307, `${role} ${page}`)
      assert.equal(new URL(res.headers.get('location')).pathname, '/verify')
      assert.equal(res.headers.get('cache-control'), 'no-store')
      assert.equal(roleGiven(res), null)
    }
    for (const api of ['/api/sync', '/api/karte/photos', '/api/backup', '/api/marketing/jobs', '/api/yoyaku/feed', '/api/line-link/list']) {
      const res = open(api, { pass: PASS.admin, accept: 'application/json' })
      assert.equal(res.status, 403, api)
      assert.deepEqual(await res.json(), { error: 'この端末は、まだ確認されていません', code: 'device_unverified' })
    }
    assert.equal(open('/api/reception/visit-plans', { pass: PASS.reception, accept: 'application/json' }).status, 403)
    // 確かめる画面と API は通る（ここでコードを入れる）
    for (const role of ['admin', 'staff', 'reception']) {
      assert.equal(roleGiven(open('/verify', { pass: PASS[role] })), role)
      assert.equal(roleGiven(open('/api/auth/device', { pass: PASS[role], accept: 'application/json', method: 'POST' })), role)
    }
    // パスワードがまちがっている・無いときは、今までどおり 401（端末のことは何も言わない）
    assert.equal(open('/dashboard', { pass: 'wrong', ip: '198.51.100.21' }).status, 401)
    assert.equal(open('/dashboard', { ip: '198.51.100.21' }).status, 401)
    assert.equal(open('/dashboard', { cookie: tokenFor('admin'), ip: '198.51.100.21' }).status, 401, '印だけでは入れない（パスワードも要る）')
  })

  await test('入口：確かめた端末は入れる。受付で確かめた端末は、院長・スタッフのパスワードでは入れない', () => {
    process.env.DEVICE_VERIFY = 'on'
    assert.equal(roleGiven(open('/dashboard', { pass: PASS.admin, cookie: tokenFor('admin') })), 'admin')
    assert.equal(roleGiven(open('/patients', { pass: PASS.staff, cookie: tokenFor('staff') })), 'staff')
    assert.equal(roleGiven(open('/uketsuke', { pass: PASS.reception, cookie: tokenFor('reception') })), 'reception')
    assert.equal(open('/api/sync', { pass: PASS.staff, cookie: tokenFor('staff'), accept: 'application/json' }).status, 200)
    // 上の役割で確かめた端末は、下の役割でも使える
    assert.equal(roleGiven(open('/uketsuke', { pass: PASS.reception, cookie: tokenFor('admin') })), 'reception')
    assert.equal(roleGiven(open('/dashboard', { pass: PASS.staff, cookie: tokenFor('admin') })), 'staff')
    // 下の役割で確かめた端末は、上の役割では使えない
    assert.equal(open('/dashboard', { pass: PASS.admin, cookie: tokenFor('reception') }).status, 307)
    assert.equal(open('/dashboard', { pass: PASS.staff, cookie: tokenFor('reception') }).status, 307)
    assert.equal(open('/marketing/sales', { pass: PASS.admin, cookie: tokenFor('staff') }).status, 307)
    // 作りものの印・切れた印は通らない
    assert.equal(open('/dashboard', { pass: PASS.admin, cookie: 'v1.a.0123456789abcdef.1893459600.' + 'A'.repeat(43) }).status, 307)
    assert.equal(open('/dashboard', { pass: PASS.admin, cookie: D.signDeviceToken('admin', new Date(Date.now() - 31 * 86_400_000)) }).status, 307)
    // 受付は、確かめた端末でも、受付の画面だけ（カルテへは受付の画面へ送る・API は 403）
    const toKarte = open('/patients', { pass: PASS.reception, cookie: tokenFor('reception') })
    assert.equal(new URL(toKarte.headers.get('location')).pathname, '/uketsuke')
    assert.equal(open('/api/sync', { pass: PASS.reception, cookie: tokenFor('reception'), accept: 'application/json' }).status, 403)
  })

  await test('入口：外から呼ばれる通り道（LINE・予約システム・定期実行）は、端末の確認の対象外', () => {
    process.env.DEVICE_VERIFY = 'on'
    for (const p of ['/api/marketing/line/webhook', '/api/marketing/go', '/api/marketing/jobs/run', '/api/marketing/jobs/run/due', '/api/marketing/reservation-notify', '/api/backup/monthly']) {
      assert.equal(open(p, { accept: 'application/json' }).status, 200, p)
    }
  })

  await test('入口：Vercel の設定 DEVICE_VERIFY=off で、すぐ止められる（コードが届かず、だれも入れなくなったときの逃げ道）', () => {
    process.env.DEVICE_VERIFY = 'off'
    assert.equal(roleGiven(open('/dashboard', { pass: PASS.admin })), 'admin')
    assert.equal(open('/api/sync', { pass: PASS.staff, accept: 'application/json' }).status, 200)
    delete process.env.DEVICE_VERIFY
  })

  // ---- API（/api/auth/device） ----
  const call = (method, { role, body, cookies = {}, ua = 'Mozilla/5.0 (iPhone) Safari/604.1', query = '' } = {}) =>
    route[method](
      new NextRequest(`${APP}/api/auth/device${query}`, {
        method,
        headers: {
          'content-type': 'application/json',
          'user-agent': ua,
          'x-real-ip': '203.0.113.50',
          ...(role ? { [A.ROLE_HEADER]: role } : {}),
          ...(Object.keys(cookies).length ? { cookie: Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ') } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
    )
  const setCookies = (res) => res.headers.getSetCookie()

  await test('API：コードを頼む → 確かめる → この端末に印（画面のプログラムから読めない・https だけ・30日）が付く', async () => {
    await clearAll()
    process.env.DEVICE_VERIFY = 'on'
    const before = await (await call('GET', { role: 'reception' })).json()
    assert.deepEqual({ enforced: before.enforced, verified: before.verified, role: before.role, home: before.home, pending: before.pending }, { enforced: true, verified: false, role: 'reception', home: '/uketsuke', pending: false })
    assert.equal(before.devices, undefined)

    const asked = await call('POST', { role: 'reception', body: { action: 'request' } })
    assert.equal(asked.status, 200)
    const askedBody = await asked.json()
    assert.equal(askedBody.ok, true)
    assert.equal(askedBody.pushed, false, 'テストでは LINE へ送らない')
    assert.equal(JSON.stringify(askedBody).match(/\d{6}/), null, '返事にコードは入らない')
    const reqCookie = setCookies(asked).find((c) => c.startsWith(`${D.DEVICE_REQUEST_COOKIE}=`))
    assert.match(reqCookie, /HttpOnly/i)
    assert.match(reqCookie, /Secure/i)
    assert.match(reqCookie, /SameSite=lax/i)
    const requestId = /=([0-9a-f]{24})/.exec(reqCookie)[1]

    // 院長が「端末確認」と送って、コードを受け取る
    const code = codeIn(await S.ownerPendingReply())
    const wrong = await call('POST', { role: 'reception', body: { action: 'confirm', code: wrongOf(code) }, cookies: { [D.DEVICE_REQUEST_COOKIE]: requestId } })
    assert.equal(wrong.status, 400)
    assert.deepEqual(await wrong.json(), { ok: false, error: 'wrong', left: 4 })
    assert.equal(setCookies(wrong).some((c) => c.startsWith(`${D.DEVICE_COOKIE}=`)), false)

    const done = await call('POST', { role: 'reception', body: { action: 'confirm', code: `${code.slice(0, 3)} ${code.slice(3)}` }, cookies: { [D.DEVICE_REQUEST_COOKIE]: requestId } })
    assert.equal(done.status, 200)
    assert.deepEqual(await done.json(), { ok: true, home: '/uketsuke', days: 30 })
    const deviceCookie = setCookies(done).find((c) => c.startsWith(`${D.DEVICE_COOKIE}=`))
    assert.match(deviceCookie, /HttpOnly/i)
    assert.match(deviceCookie, /Secure/i)
    assert.match(deviceCookie, /SameSite=lax/i)
    assert.match(deviceCookie, /Max-Age=2592000/i)
    assert.match(deviceCookie, /Path=\//i)
    const token = /=([^;]+)/.exec(deviceCookie)[1]
    assert.equal(D.readDeviceToken(token).level, 'reception')

    // その印で、入口を通れる
    assert.equal(roleGiven(open('/uketsuke', { pass: PASS.reception, cookie: token })), 'reception')
    const after = await (await call('GET', { role: 'reception', cookies: { [D.DEVICE_COOKIE]: token } })).json()
    assert.equal(after.verified, true)
    assert.equal(after.level, 'reception')
    assert.ok(after.expiresAt)
    // 同じ端末で院長のパスワードを使うと「まだ」（上へは上がれない）。控えは、院長として確かめた端末にだけ見せる
    const asAdmin = await (await call('GET', { role: 'admin', cookies: { [D.DEVICE_COOKIE]: token }, query: '?devices=1' })).json()
    assert.deepEqual({ verified: asAdmin.verified, level: asAdmin.level, devices: asAdmin.devices }, { verified: false, level: 'reception', devices: undefined })
    const adminDevice = await (await call('GET', { role: 'admin', cookies: { [D.DEVICE_COOKIE]: tokenFor('admin') }, query: '?devices=1' })).json()
    assert.equal(adminDevice.devices.length, 1)
    assert.equal(adminDevice.devices[0].level, 'reception')
    // スタッフ・受付には、確かめ済みでも控えは見せない。頼まれなければ（見はり DeviceGate）、院長にも返さない
    assert.equal((await (await call('GET', { role: 'staff', cookies: { [D.DEVICE_COOKIE]: tokenFor('admin') }, query: '?devices=1' })).json()).devices, undefined)
    assert.equal((await (await call('GET', { role: 'admin', cookies: { [D.DEVICE_COOKIE]: tokenFor('admin') } })).json()).devices, undefined)
    delete process.env.DEVICE_VERIFY
  })

  await test('API：役割（proxy が付ける印）が無いと頼めない。決まった形の頼みだけ受ける', async () => {
    assert.equal((await call('POST', { body: { action: 'request' } })).status, 400)
    assert.equal((await call('POST', { role: 'visitor', body: { action: 'request' } })).status, 400)
    assert.equal((await call('POST', { role: 'staff', body: { action: 'delete-all' } })).status, 400)
    assert.equal((await call('POST', { role: 'staff' })).status, 400)
    const expired = await call('POST', { role: 'staff', body: { action: 'confirm', code: '123456' } })
    assert.equal(expired.status, 410)
    assert.equal((await expired.json()).error, 'expired')
  })

  await test('定期実行の合言葉（CRON_SECRET）が無いとき：Vercel の上では、だれでも動かせる状態にしない（院長のパスワードだけ）', () => {
    const cron = (authorization) => A.cronOrAdmin(new NextRequest(`${APP}/api/marketing/jobs/run`, { headers: authorization ? { authorization } : {} }))
    const secret = process.env.CRON_SECRET
    assert.equal(cron(`Bearer ${secret}`), true)
    assert.equal(cron(undefined), false)
    delete process.env.CRON_SECRET
    // 手元の開発は今までどおり
    assert.equal(cron(undefined), true)
    for (const name of ['VERCEL', 'VERCEL_ENV']) {
      process.env[name] = name === 'VERCEL' ? '1' : 'preview'
      assert.equal(cron(undefined), false, name)
      assert.equal(cron('Bearer anything'), false, name)
      assert.equal(cron(basic(PASS.staff)), false, name)
      assert.equal(cron(basic(PASS.admin)), true, name)
      delete process.env[name]
    }
    process.env.CRON_SECRET = secret
  })

  await test('GitHub の自動実行は1時間に1回（非公開にしたときの無料の枠＝月2,000分に入る）', () => {
    const crons = [...workflow.matchAll(/^\s*-\s*cron:\s*'([^']+)'/gm)].map((m) => m[1])
    assert.equal(crons.length, 1)
    const [minute, hour] = crons[0].split(' ')
    assert.match(minute, /^\d{1,2}$/, '毎時1回（*/15 などにしない）')
    assert.equal(hour, '*')
    assert.ok(24 * 31 * 2 <= 2000, '1回2分かかっても、月の枠に入る')
  })
} finally {
  globalThis.fetch = realFetch
  process.chdir(cwd)
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]
  Object.assign(process.env, saved)
  fs.rmSync(dir, { recursive: true, force: true })
}

console.log(`\n${passed} 件すべて通りました`)
