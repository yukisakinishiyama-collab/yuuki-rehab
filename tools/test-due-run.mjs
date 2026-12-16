// 15分ごとの自動実行（時刻のきた投稿だけを出す、軽い実行）と、同じ投稿を2回出さない守り
// 2026-12-09 院長「治してください」＝GitHub Actions の「15分ごと」が実際には1日2回ほどしか動かず、
//   時刻を決めた投稿が1時間ほど遅れていた
// 実行: npx tsx tools/test-due-run.mjs
// 外には送らない（MARKETING_MODE=mock・fetch は止める）。データはすべて架空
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

const vercel = JSON.parse(fs.readFileSync(new URL('vercel.json', ROOT), 'utf8'))

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'due-run-'))
const cwd = process.cwd()
process.chdir(dir)
const saved = { ...process.env }
for (const k of Object.keys(process.env)) if (/^(SUPABASE|NEXT_PUBLIC_SUPABASE|LINE_|RESEND|OWNER_)/.test(k)) delete process.env[k]
process.env.MARKETING_MODE = 'mock'
process.env.CRON_SECRET = 'test-cron-secret-0123456789'
process.env.MARKETING_ADMIN_PASSWORD = 'test-admin-pass'
delete process.env.VERCEL_ENV
const realFetch = globalThis.fetch
globalThis.fetch = async (url) => {
  throw new Error(`外への通信はしない: ${url}`)
}

console.log('15分ごとの自動実行と、二重投稿の守り')

try {
  const KV = await imp('src/lib/marketing/kv-store-server.ts')
  const J = await imp('src/lib/marketing/jobs-store-server.ts')
  const { runOneJob } = await imp('src/lib/marketing/job-runner.ts')
  const { runDueJobs } = await imp('src/lib/marketing/due-jobs-server.ts')
  const B = await imp('src/lib/marketing/run-beat.ts')
  const BS = await imp('src/lib/marketing/run-beat-server.ts')
  const dueRoute = await imp('src/app/api/marketing/jobs/run/due/route.ts')
  const { proxy } = await imp('src/proxy.ts')

  const APP = 'https://yuuki-rehab.vercel.app'
  const content = { title: '架空の投稿', body: 'テストの本文', hashtags: [] }
  /** 日本時間の「いまから minutes 分後」（ジョブの scheduledAt の形） */
  const jstLocal = (minutes) => new Date(Date.now() + 9 * 3_600_000 + minutes * 60_000).toISOString().slice(0, 19)
  let n = 0
  const make = async (minutes, over = {}) => {
    n += 1
    const { job } = await J.createJob({ idempotencyKey: `test:${n}`, projectId: 'test', variantId: `v${n}`, channel: 'x', theme: `架空${n}`, content, scheduledAt: jstLocal(minutes), ...over })
    return job
  }

  await test('保存先：しぼって読む（kvListWhere）は、頭と欄の値が合うものだけ。欄の名前は決まった形だけ', async () => {
    await KV.kvSet('job:a', { status: 'pending', n: 1 })
    await KV.kvSet('job:b', { status: 'published', n: 2 })
    await KV.kvSet('mkt:x', { status: 'pending', n: 3 })
    const rows = await KV.kvListWhere('job:', 'status', 'pending')
    assert.deepEqual(rows.map((r) => r.key), ['job:a'])
    await assert.rejects(() => KV.kvListWhere('job:', 'status;drop', 'pending'), /欄の名前/)
    await assert.rejects(() => KV.kvSetIfField('job:a', {}, 'a->b', 'x'), /欄の名前/)
    for (const k of ['job:a', 'job:b', 'mkt:x']) await KV.kvDelete(k)
  })

  await test('保存先：条件つきの書きこみ（kvSetIfField）は、いまの値が合うときだけ書く', async () => {
    await KV.kvSet('job:c', { status: 'pending', v: 1 })
    assert.equal(await KV.kvSetIfField('job:c', { status: 'processing', v: 2 }, 'status', 'pending'), true)
    assert.equal(await KV.kvSetIfField('job:c', { status: 'processing', v: 3 }, 'status', 'pending'), false)
    assert.equal((await KV.kvGet('job:c')).v, 2)
    assert.equal(await KV.kvSetIfField('job:none', { status: 'processing' }, 'status', 'pending'), false)
    assert.equal(await KV.kvGet('job:none'), null)
    await KV.kvDelete('job:c')
  })

  await test('保存先：条件つきの書きこみ・しぼって読む・欄だけ読むが働いているかの確かめ（定期実行の返事に出す）', async () => {
    assert.deepEqual(await KV.kvStoreSelfCheck(), { conditionalWrite: true, filteredList: true, fieldRead: true })
    assert.deepEqual(await KV.kvGet('mkt:cas-probe'), { state: 'b' })
  })

  await test('時刻のきたジョブ：まだ出していない・時刻を過ぎたものだけ。先の予定・出し終えたもの・やり直し待ちは入らない', async () => {
    const due = await make(-5)
    const future = await make(60)
    const done = await make(-30)
    await J.updateJob(done.id, (j) => { j.status = 'published' })
    const waiting = await make(-30)
    await J.updateJob(waiting.id, (j) => { j.nextAttemptAt = new Date(Date.now() + 600_000).toISOString() })
    const found = await J.findDueJobs()
    assert.equal(found.narrowed, true)
    assert.deepEqual(found.jobs.map((j) => j.id), [due.id])
    // 見回りの読み方（全部を読んでから選ぶ）でも、同じものが選ばれる
    assert.deepEqual((await J.dueJobs()).map((j) => j.id), [due.id])
    assert.deepEqual((await J.listPendingJobs()).jobs.map((j) => j.id).sort(), [due.id, future.id, waiting.id].sort())
    for (const j of [due, future, done, waiting]) await J.deleteJob(j.id)
  })

  await test('ジョブを取る（claimJob）：取れるのは1回だけ。同時に取ろうとしても片方だけ', async () => {
    const job = await make(-1)
    const [a, b] = await Promise.all([J.claimJob(job.id), J.claimJob(job.id)])
    assert.equal([a, b].filter(Boolean).length, 1)
    assert.equal((await J.getJob(job.id)).status, 'processing')
    assert.equal(await J.claimJob(job.id), null)
    assert.equal(await J.claimJob('no-such-job'), null)
    await J.deleteJob(job.id)
  })

  await test('守りが働かない保存先でも、投稿は止めない（今までと同じ強さに戻るだけ）。ほんとうに先を越されたときは、取らない', async () => {
    // 条件つきの書きこみが、いつも「書けなかった」と答える（働いていない）→ だれも触っていないなら、今までどおり書いて取る
    const a = await make(-1)
    const got = await J.claimJob(a.id, async () => false)
    assert.ok(got)
    assert.equal((await J.getJob(a.id)).status, 'processing')
    // 条件つきの書きこみが失敗する（問い合わせが使えない）→ 今までどおり書いて取る
    const b = await make(-1)
    assert.ok(await J.claimJob(b.id, async () => { throw new Error('使えない') }))
    assert.equal((await J.getJob(b.id)).status, 'processing')
    // ほんとうに先を越された（書けなかった・読み直すと processing）→ 取らない
    const c = await make(-1)
    assert.equal(await J.claimJob(c.id, async () => { await J.claimJob(c.id); return false }), null)
    // 先を越した実行が「まだ出さない」で pending に戻していた（更新の時刻が変わっている）→ 取らない
    const d = await make(-1)
    const raced = await J.claimJob(d.id, async () => {
      await new Promise((r) => setTimeout(r, 5))
      await J.updateJob(d.id, (j) => { j.nextAttemptAt = new Date(Date.now() + 600_000).toISOString() })
      return false
    })
    assert.equal(raced, null)
    assert.equal((await J.getJob(d.id)).status, 'pending')
    for (const j of [a, b, c, d]) await J.deleteJob(j.id)
  })

  await test('ほかの実行が先に取ったジョブ（processing）は、もう一度出さない（前は出しうる作りだった）', async () => {
    const job = await make(-1)
    // 見回りAが一覧を読んだあと、15分ごとの実行Bが先に取って出している最中 … という並び
    const listedByA = (await J.findDueJobs()).jobs.find((j) => j.id === job.id)
    assert.ok(listedByA)
    assert.ok(await J.claimJob(job.id))
    const r = await runOneJob(listedByA)
    assert.equal(r.ran, false)
    const after = await J.getJob(job.id)
    assert.equal(after.status, 'processing')
    assert.equal(after.attempts.length, 0)
    await J.deleteJob(job.id)
  })

  await test('見回りの読み方（read: all）でも、出すのは時刻のきたものだけ・出るのは1回', async () => {
    const due = await make(-2)
    const future = await make(45)
    const first = await runDueJobs(new Date(), { read: 'all' })
    assert.deepEqual(first.results, [{ id: due.id, channel: 'x', outcome: 'published' }])
    assert.equal(first.narrowed, false)
    assert.deepEqual((await runDueJobs(new Date(), { read: 'all' })).results, [])
    assert.deepEqual((await runDueJobs()).results, [])
    assert.equal((await J.getJob(due.id)).attempts.length, 1)
    await J.deleteJob(due.id)
    await J.deleteJob(future.id)
  })

  await test('取り消したジョブ・出し終えたジョブも、取れない', async () => {
    for (const status of ['cancelled', 'published', 'action_required', 'failed']) {
      const job = await make(-1)
      await J.updateJob(job.id, (j) => { j.status = status })
      assert.equal(await J.claimJob(job.id), null, status)
      assert.equal((await runOneJob(job)).ran, false, status)
      await J.deleteJob(job.id)
    }
  })

  await test('時刻のきた投稿を出す（runDueJobs）：出すのは時刻のきたものだけ。2回続けて呼んでも、出るのは1回', async () => {
    const due = await make(-2)
    const future = await make(45)
    const first = await runDueJobs()
    assert.deepEqual(first.results, [{ id: due.id, channel: 'x', outcome: 'published' }])
    assert.equal(first.narrowed, true)
    const again = await runDueJobs()
    assert.deepEqual(again.results, [])
    const saved1 = await J.getJob(due.id)
    assert.equal(saved1.status, 'published')
    assert.equal(saved1.attempts.length, 1)
    assert.equal((await J.getJob(future.id)).status, 'pending')
    await J.deleteJob(due.id)
    await J.deleteJob(future.id)
  })

  await test('同時に2つ動いても（15分ごとの実行と見回りが重なる）、同じ投稿が出るのは1回', async () => {
    const jobs = [await make(-3), await make(-2), await make(-1)]
    const [a, b] = await Promise.all([runDueJobs(), runDueJobs()])
    const ran = [...a.results, ...b.results].map((r) => r.id).sort()
    assert.deepEqual(ran, jobs.map((j) => j.id).sort())
    for (const j of jobs) {
      const s = await J.getJob(j.id)
      assert.equal(s.status, 'published')
      assert.equal(s.attempts.length, 1, '出した記録は1回だけ')
      await J.deleteJob(j.id)
    }
  })

  await test('入口（/api/marketing/jobs/run/due）：合言葉が無ければ 401。Vercel が付ける合言葉・院長のパスワードなら動く', async () => {
    const call = (headers = {}, method = 'GET') => dueRoute[method](new NextRequest(`${APP}/api/marketing/jobs/run/due`, { method, headers }))
    assert.equal((await call()).status, 401)
    assert.equal((await call({ authorization: 'Bearer wrong' })).status, 401)
    assert.equal((await call({ authorization: `Basic ${Buffer.from('clinic:wrong').toString('base64')}` })).status, 401)
    const job = await make(-1)
    const res = await call({ authorization: `Bearer ${process.env.CRON_SECRET}`, 'user-agent': 'vercel-cron/1.0', 'ce-type': 'com.vercel.schedule.v1beta', 'ce-vssschedulename': 'marketing-due-jobs' })
    assert.equal(res.status, 200)
    const body = await res.json()
    assert.equal(body.ok, true)
    assert.equal(body.mode, 'due')
    assert.equal(body.by, 'schedule')
    assert.equal(body.processed, 1)
    assert.equal(body.narrowed, true)
    assert.equal((await J.getJob(job.id)).status, 'published')
    const admin = await call({ authorization: `Basic ${Buffer.from('clinic:test-admin-pass').toString('base64')}` }, 'POST')
    assert.equal((await admin.json()).by, 'manual')
    await J.deleteJob(job.id)
  })

  await test('入口は、パスワードの画面を通らずに届く（/api/marketing/jobs/run の下）。合言葉は入口が確かめる', async () => {
    const open = (p) => proxy(new NextRequest(`${APP}${p}`, { headers: { 'x-real-ip': '198.51.100.77' } }))
    assert.equal(open('/api/marketing/jobs/run/due').status, 200)
    assert.equal(open('/api/marketing/jobs/run').status, 200)
    // となりの通り道は、今までどおりパスワードが要る
    assert.equal(open('/api/marketing/jobs').status, 401)
    assert.equal(open('/api/marketing/jobs/running').status, 401)
  })

  await test('動いた記録：どこから呼ばれたかを見分ける', () => {
    const h = (o) => new Headers(o)
    assert.equal(B.runSourceOf(h({ 'ce-type': 'com.vercel.schedule.v1beta', 'user-agent': 'vercel-cron/1.0', authorization: 'Bearer x' })), 'schedule')
    assert.equal(B.runSourceOf(h({ 'ce-vssschedulename': 'marketing-due-jobs' })), 'schedule')
    assert.equal(B.runSourceOf(h({ 'user-agent': 'vercel-cron/1.0', authorization: 'Bearer x' })), 'cron')
    assert.equal(B.runSourceOf(h({ 'user-agent': 'curl/8.5.0', authorization: 'Bearer x' })), 'external')
    assert.equal(B.runSourceOf(h({ authorization: 'Basic abc' })), 'manual')
    assert.equal(B.runSourceOf(h({})), 'manual')
  })

  await test('動いた記録：新しい順に残す・数に上限・こわれた記録は捨てる・時刻と出どころだけ', async () => {
    let beat = {}
    const t0 = Date.parse('2030-01-10T00:00:00Z')
    for (let i = 0; i < B.BEAT_KEEP + 30; i += 1) beat = B.addBeat(beat, 'due', 'schedule', new Date(t0 + i * 900_000))
    assert.equal(beat.due.length, B.BEAT_KEEP)
    assert.ok(beat.due[0].at > beat.due[1].at)
    assert.deepEqual(Object.keys(beat.due[0]).sort(), ['at', 'by'])
    assert.deepEqual(B.cleanBeat({ due: [{ at: 'x', by: 'cron' }, null, { at: '2030-01-10T00:00:00Z', by: 'cron' }], full: 'no', other: [1] }), { due: [{ at: '2030-01-10T00:00:00Z', by: 'cron' }] })
    assert.deepEqual(B.cleanBeat(null), {})
    // 入口が動くと、保存先に残る
    const before = (await BS.readRunBeat()).due?.length ?? 0
    assert.ok(before >= 2, '上の入口のテストで2回動いている')
    assert.equal(await BS.noteRun('full', 'cron'), true)
    const both = await BS.readRunBeat()
    assert.equal(both.full.length, 1)
    assert.equal(both.full[0].by, 'cron')
    assert.equal(both.due.length, before, '見回りの記録を足しても、15分ごとの記録は変わらない')
    // 同時に残しても、相手の種類の記録を消さない（種類ごとに別のキー）
    await Promise.all([BS.noteRun('due', 'schedule'), BS.noteRun('full', 'cron')])
    const after = await BS.readRunBeat()
    assert.equal(after.due.length, before + 1)
    assert.equal(after.full.length, 2)
    for (const kind of ['due', 'full']) assert.ok(KV.KV_PREFIXES.some((p) => BS.runBeatKey(kind).startsWith(p)), 'LINE の友だちの一覧に混ざらない頭')
    // 自動化の「動いた記録」（mkt:runs:<日>）の一覧に混ざらない
    assert.equal((await KV.kvList('mkt:runs:')).length, 0)
  })

  await test('動いた記録：この24時間の回数と、出どころごとの回数', () => {
    const now = new Date('2030-01-10T03:00:00Z')
    const at = (h) => new Date(now.getTime() - h * 3_600_000).toISOString()
    const beat = { due: [{ at: at(0.1), by: 'schedule' }, { at: at(1), by: 'schedule' }, { at: at(2), by: 'manual' }, { at: at(30), by: 'schedule' }], full: [{ at: at(5), by: 'cron' }] }
    const sum = B.beatSummary(beat, now)
    assert.equal(sum.due.count24h, 3)
    assert.deepEqual(sum.due.by24h, { schedule: 2, manual: 1 })
    assert.equal(sum.due.lastBy, 'schedule')
    assert.equal(sum.full.count24h, 1)
    assert.deepEqual(B.beatSummary({}, now), {})
  })

  await test('画面の一言：動いていれば「動いています」。50分より長く空いたら「止まっているようです」。夜と朝いちばんは止まっていてよい', () => {
    const jst = (hhmm) => new Date(`2030-01-10T${hhmm}:00+09:00`)
    const beatAt = (hhmm, day = '2030-01-10') => ({ due: [{ at: new Date(`${day}T${hhmm}:00+09:00`).toISOString(), by: 'schedule' }] })
    // まだ記録が無い
    assert.equal(B.beatStatus({}, jst('10:00')).tone, 'unknown')
    // 動いている
    const ok = B.beatStatus(beatAt('09:48'), jst('10:00'))
    assert.equal(ok.tone, 'ok')
    assert.match(ok.text, /動いています（最後は 9:48（12分前）/)
    // ふつうの空き（長くて30分）では知らせない
    assert.equal(B.beatStatus(beatAt('09:31'), jst('10:00')).tone, 'ok')
    assert.equal(B.beatStatus(beatAt('09:11'), jst('10:00')).tone, 'ok')
    // 50分より長く空いた
    const warn = B.beatStatus(beatAt('08:55'), jst('10:00'))
    assert.equal(warn.tone, 'warn')
    assert.match(warn.text, /止まっているようです（最後は 8:55（1時間前）/)
    assert.match(warn.text, /1時間ごとの見回りが出します/)
    // 夜は休み（22:45 が最後）
    const night = B.beatStatus(beatAt('22:50'), jst('23:30'))
    assert.equal(night.tone, 'ok')
    assert.match(night.text, /夜（23時〜朝6時）は休み/)
    assert.equal(B.beatStatus(beatAt('22:50', '2030-01-09'), jst('05:59')).tone, 'ok')
    // 朝：動きはじめ（6:00）から数える。6:40 にまだ動いていなくても知らせない・7:00 になっても動いていなければ知らせる
    assert.equal(B.beatStatus(beatAt('22:50', '2030-01-09'), jst('06:40')).tone, 'ok')
    assert.equal(B.beatStatus(beatAt('22:50', '2030-01-09'), jst('07:00')).tone, 'warn')
  })

  await test('Vercel の設定：15分ごとのスケジュールが、軽い入口を GET で呼ぶ。動く時間は画面の決まりと同じ', () => {
    const s = vercel.schedules?.['marketing-due-jobs']
    assert.ok(s, 'schedules に marketing-due-jobs がある')
    assert.equal(s.path, '/api/marketing/jobs/run/due')
    assert.equal(s.requestMethod, 'GET')
    assert.equal(s.timezone, 'Asia/Tokyo')
    assert.ok(fs.existsSync(new URL('src/app/api/marketing/jobs/run/due/route.ts', ROOT)), '入口のファイルがある')
    // 無料プランは「15分より細かくできない」（細かいと、デプロイが失敗する／スケジュールが消される）
    const [minute, hour, dom, month, dow] = s.schedule.split(' ')
    assert.equal(minute, '*/15')
    assert.deepEqual([dom, month, dow], ['*', '*', '*'])
    assert.equal(s.jitter === undefined || s.jitter === 15, true, '無料プランのずれの幅は15分だけ')
    const m = /^(\d+)-(\d+)$/.exec(hour)
    assert.ok(m, '時間は「6-22」の形')
    assert.equal(Number(m[1]), B.DUE_FROM_HOUR)
    assert.equal(Number(m[2]) + 1, B.DUE_TO_HOUR)
    // 無料プランは、1か月に動かせるのが 5,000 回まで（超えると、次の月までスケジュールが止まる）。余裕を持つ
    const perDay = (Number(m[2]) - Number(m[1]) + 1) * 4
    assert.ok(perDay * 31 <= 3500, `1か月の回数 ${perDay * 31}`)
    // スケジュールは1つだけ（足すときは、1か月の回数を数え直す）
    assert.deepEqual(Object.keys(vercel.schedules), ['marketing-due-jobs'])
  })

  await test('Vercel の設定：今までの1時間ごとの見回り（crons）は残す（15分ごとの実行が止まっても、投稿は出る）', () => {
    const hourly = vercel.crons.filter((c) => c.path === '/api/marketing/jobs/run')
    assert.equal(hourly.length, 16)
    // 日本時間 6〜21時（UTC 21〜12時）に1つずつ
    const hours = hourly.map((c) => Number(c.schedule.split(' ')[1])).sort((a, b) => a - b)
    assert.deepEqual(hours, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 21, 22, 23])
    // 軽い入口を crons からも呼ぶと、同じ時刻に2回動く（スケジュールだけにする）
    assert.equal(vercel.crons.some((c) => c.path === '/api/marketing/jobs/run/due'), false)
  })
} finally {
  globalThis.fetch = realFetch
  process.chdir(cwd)
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]
  Object.assign(process.env, saved)
  fs.rmSync(dir, { recursive: true, force: true })
}

console.log(`\n${passed} 件すべて通りました`)
