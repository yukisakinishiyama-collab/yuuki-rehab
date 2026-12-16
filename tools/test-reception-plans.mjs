// 受付の画面の来院予定（日にちだけ）の確認：来院予定だけを読む・書く。カルテは返さない・書きかえない
// （2026-12-08 院長「受付でも来院予定（日にち）を入れられるように」）
// 実行: npx tsx tools/test-reception-plans.mjs
// 外には送らない。KV は一時フォルダのファイル。データはすべて架空
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { register } from 'node:module'

const SRC = new URL('../src/', import.meta.url).href
register(
  'data:text/javascript,' +
    encodeURIComponent(
      `export async function resolve(s, c, next) { if (s.startsWith('@/')) s = ${JSON.stringify(SRC)} + s.slice(2); try { return await next(s, c) } catch (e) { if (!/\\.[a-z]+$/.test(s.split('?')[0])) return next(s + '.ts', c); throw e } }`,
    ),
)
const root = new URL('../', import.meta.url)
const imp = (p) => import(new URL(p, root).href)

let passed = 0
async function test(name, fn) {
  await fn()
  passed += 1
  console.log(`  ✓ ${name}`)
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'reception-plans-'))
const cwd = process.cwd()
process.chdir(dir)
const saved = { ...process.env }
for (const k of Object.keys(process.env)) if (/^(SUPABASE|NEXT_PUBLIC_SUPABASE|LINE_|MARKETING_)/.test(k)) delete process.env[k]
process.env.RESERVATION_NOTIFY_SECRET = 'notify-secret'
const realFetch = globalThis.fetch
const outbound = []
globalThis.fetch = async (url) => {
  outbound.push(String(url))
  throw new Error(`外への通信はしない: ${url}`)
}

try {
  const { kvGet, kvSet } = await imp('src/lib/marketing/kv-store-server.ts')
  const R = await imp('src/lib/reception/visit-plans.ts')
  const S = await imp('src/lib/reception/visit-plans-server.ts')

  // 2030-01-10（木）11:00 日本時間
  const NOW = new Date('2030-01-10T02:00:00.000Z')
  const TODAY = '2030-01-10'
  const fast = { now: NOW, settleMs: [1, 1, 1] }
  const cloud = async () => kvGet('sync:clinic')
  const cloudPlans = async () => JSON.parse((await cloud()).payload.pt_visit_plans ?? '[]')

  // 架空のカルテと、院内アプリで入れてあった来院予定（カルテから選んだもの・お名前だけのもの・古いもの）
  const KARTES = [
    { id: 'p1', name: '佐藤 太郎', kana: 'サトウ タロウ', phone: '083-000-0001', birthDate: '2012-05-06', diagnosis: '右足関節捻挫（架空）' },
    { id: 'p2', name: '鈴木 花子', kana: 'スズキ ハナコ', phone: '090-0000-0002' },
  ]
  const STAFF_PLANS = [
    { id: 'plan-karte01', date: '2030-01-11', patientId: 'p1', name: '佐藤 太郎', kana: 'サトウ タロウ', note: '部活のあと', status: 'planned', createdAt: '2030-01-09T01:00:00.000Z', updatedAt: '2030-01-09T01:00:00.000Z', createdBy: '西山 勇来' },
    { id: 'plan-name002', date: '2030-01-10', name: '高橋 一郎', status: 'planned', createdAt: '2030-01-09T02:00:00.000Z', updatedAt: '2030-01-09T02:00:00.000Z', createdBy: '西山 勇来', lineOff: true },
    { id: 'plan-old0003', date: '2029-12-01', patientId: 'p2', name: '鈴木 花子', status: 'visited', createdAt: '2029-11-30T02:00:00.000Z', updatedAt: '2029-12-01T02:00:00.000Z' },
    { id: 'plan-past004', date: '2030-01-05', patientId: 'p2', name: '鈴木 花子', kana: 'スズキ ハナコ', status: 'planned', createdAt: '2030-01-04T02:00:00.000Z', updatedAt: '2030-01-04T02:00:00.000Z' },
  ]
  const SOAP = [{ id: 's1', patientId: 'p1', date: '2030-01-08', s: '歩くと痛い（架空）' }]
  const seed = () =>
    kvSet('sync:clinic', {
      payload: { pt_patients: JSON.stringify(KARTES), pt_soap_notes: JSON.stringify(SOAP), pt_visit_plans: JSON.stringify(STAFF_PLANS) },
      updatedAt: '2030-01-09T03:00:00.000Z',
    })

  await test('届いた操作の形を確かめる：お名前・メモは1行にして長さを切る。おかしなものは受けつけない', () => {
    assert.deepEqual(R.parseReceptionAction({ action: 'add', date: '2030-01-12', name: '  山田\n太郎\u0000 ', note: 'a'.repeat(300), lineOff: 'yes' }), {
      action: 'add', date: '2030-01-12', name: '山田 太郎', note: 'a'.repeat(100), lineOff: false,
    })
    assert.equal(R.parseReceptionAction({ action: 'add', date: '2030-01-12', name: 'あ'.repeat(80) }).name.length, 40)
    assert.equal(R.parseReceptionAction({ action: 'add', date: '2030-01-12', name: '山田', lineOff: true }).lineOff, true)
    for (const bad of [null, 'x', [], {}, { action: 'add', date: '2030-01-12', name: '   ' }, { action: 'add', date: '2030/01/12', name: '山田' },
      { action: 'add', name: '山田' }, { action: 'status', id: 'plan-name002', status: 'done' }, { action: 'status', id: '../x', status: 'visited' },
      { action: 'move', id: 'plan-name002' }, { action: 'remove' }, { action: 'replace', key: 'pt_patients', value: '[]' }, { action: 'merge', upserts: [] }]) {
      assert.equal(R.parseReceptionAction(bad), null, JSON.stringify(bad))
    }
    assert.deepEqual(R.parseReceptionAction({ action: 'status', id: 'plan-name002', status: 'no_show', patientId: 'p1', key: 'pt_patients' }), { action: 'status', id: 'plan-name002', status: 'no_show' })
    assert.deepEqual(R.parseReceptionAction({ action: 'move', id: 'plan-name002', date: '2030-01-20' }), { action: 'move', id: 'plan-name002', date: '2030-01-20' })
    assert.deepEqual(R.parseReceptionAction({ action: 'remove', id: 'plan-name002' }), { action: 'remove', id: 'plan-name002' })
  })

  await test('日にちの確かめ：14日より前・1年より先・無い日は入れられない', () => {
    assert.equal(R.receptionDateProblem('2030-01-10', TODAY), null)
    assert.equal(R.receptionDateProblem('2029-12-27', TODAY), null)
    assert.match(R.receptionDateProblem('2029-12-26', TODAY), /14日より前/)
    assert.equal(R.receptionDateProblem('2031-01-11', TODAY), null)
    assert.match(R.receptionDateProblem('2031-01-12', TODAY), /1年より先/)
    assert.match(R.receptionDateProblem('2030-13-40', TODAY), /日にちを選んで/)
  })

  await test('クラウドの控えがまだ無い院：一覧は空。入れようとしても、控えを作らない（初めて同期する端末のカルテを消さないため）', async () => {
    assert.deepEqual(await S.listReceptionPlans(NOW), { ok: true, today: TODAY, plans: [] })
    const r = await S.applyReceptionAction({ action: 'add', date: '2030-01-12', name: '山田 太郎', note: '', lineOff: false }, fast)
    assert.equal(r.ok, false)
    assert.equal(r.status, 503)
    assert.equal(await cloud(), null)
  })

  await seed()

  await test('一覧：受付に渡すのは、予定の ID・日にち・お名前・メモ・状態・LINE の印だけ。古い予定・カルテの中身は渡さない', async () => {
    const r = await S.listReceptionPlans(NOW)
    assert.equal(r.ok, true)
    assert.deepEqual(r.plans.map((p) => p.id).sort(), ['plan-karte01', 'plan-name002', 'plan-past004'])
    const text = JSON.stringify(r)
    for (const secret of ['patientId', 'p1', 'p2', 'kana', 'サトウ', 'スズキ', 'createdBy', '西山', '083-000-0001', '捻挫', 'pt_patients', '歩くと痛い']) {
      assert.ok(!text.includes(secret), `${secret} を返さない`)
    }
    assert.deepEqual(Object.keys(r.plans.find((p) => p.id === 'plan-karte01')).sort(), ['createdAt', 'date', 'id', 'name', 'note', 'status', 'updatedAt'])
    assert.equal(r.plans.find((p) => p.id === 'plan-name002').lineOff, true)
  })

  await test('入れる：お名前だけの「予定」が1件足される（入れた人は「受付」）。カルテ・ほかの来院予定はそのまま。版が進む', async () => {
    const before = await cloud()
    const r = await S.applyReceptionAction({ action: 'add', date: '2030-01-12', name: '山田 太郎', note: '夕方ごろ', lineOff: false }, { ...fast, id: 'plan-recept05' })
    assert.equal(r.ok, true)
    assert.deepEqual({ ...r.plan }, { id: 'plan-recept05', date: '2030-01-12', name: '山田 太郎', note: '夕方ごろ', status: 'planned', createdAt: NOW.toISOString(), updatedAt: NOW.toISOString() })
    assert.equal(r.plans.length, 4)
    const after = await cloud()
    assert.ok(after.updatedAt > before.updatedAt)
    assert.equal(after.payload.pt_patients, before.payload.pt_patients)
    assert.equal(after.payload.pt_soap_notes, before.payload.pt_soap_notes)
    const plans = await cloudPlans()
    assert.deepEqual(plans.slice(0, 4), STAFF_PLANS)
    assert.deepEqual(plans[4], { id: 'plan-recept05', date: '2030-01-12', name: '山田 太郎', note: '夕方ごろ', status: 'planned', createdAt: NOW.toISOString(), updatedAt: NOW.toISOString(), createdBy: '受付' })
  })

  await test('同じ日に同じお名前があれば入れない（空白・全角のちがいは同じ。カルテから選んだ予定とも比べる）', async () => {
    for (const [date, name] of [['2030-01-12', '山田太郎'], ['2030-01-12', '山田　太郎'], ['2030-01-11', '佐藤 太郎'], ['2030-01-10', '高橋一郎']]) {
      const r = await S.applyReceptionAction({ action: 'add', date, name, note: '', lineOff: false }, fast)
      assert.equal(r.ok, false, `${date} ${name}`)
      assert.equal(r.status, 409)
      assert.match(r.error, /来院予定がもう入っています/)
    }
    // ちがう日なら入る
    const ok = await S.applyReceptionAction({ action: 'add', date: '2030-01-13', name: '山田 太郎', note: '', lineOff: true }, { ...fast, id: 'plan-recept06' })
    assert.equal(ok.ok, true)
    assert.equal(ok.plan.lineOff, true)
    assert.equal((await cloudPlans()).length, 6)
  })

  await test('入れられない日にち（14日より前・1年より先）は、何も書かない', async () => {
    const before = await cloud()
    for (const date of ['2029-12-26', '2031-02-01']) {
      const r = await S.applyReceptionAction({ action: 'add', date, name: '田中 次郎', note: '', lineOff: false }, fast)
      assert.equal(r.ok, false)
      assert.equal(r.status, 400)
    }
    assert.deepEqual(await cloud(), before)
  })

  await test('来院した／来なかった／予定に戻す：その予定の状態だけが変わる。カルテから選んだ予定の結びつき（どのカルテか）は残る', async () => {
    const r = await S.applyReceptionAction({ action: 'status', id: 'plan-karte01', status: 'visited' }, fast)
    assert.equal(r.ok, true)
    assert.equal(r.plan.status, 'visited')
    assert.ok(!JSON.stringify(r.plans).includes('patientId') && !JSON.stringify(r.plan).includes('p1'))
    const stored = (await cloudPlans()).find((p) => p.id === 'plan-karte01')
    assert.deepEqual(stored, { ...STAFF_PLANS[0], status: 'visited', updatedAt: NOW.toISOString() })
    // 同じ状態をもう一度：何も書かない
    const version = (await cloud()).updatedAt
    assert.equal((await S.applyReceptionAction({ action: 'status', id: 'plan-karte01', status: 'visited' }, fast)).ok, true)
    assert.equal((await cloud()).updatedAt, version)
    assert.equal((await S.applyReceptionAction({ action: 'status', id: 'plan-karte01', status: 'planned' }, fast)).plan.status, 'planned')
    // 一覧に出ない古い予定も、ID が分かれば状態は変えられるが、返す一覧には入らない
    const old = await S.applyReceptionAction({ action: 'status', id: 'plan-old0003', status: 'no_show' }, fast)
    assert.equal(old.ok, true)
    assert.ok(!old.plans.some((p) => p.id === 'plan-old0003'))
  })

  await test('日にちを変える：新しい日にちで「予定」に戻る。同じ日にちなら何も書かない。入れられない日にちは断る', async () => {
    await S.applyReceptionAction({ action: 'status', id: 'plan-past004', status: 'no_show' }, fast)
    const r = await S.applyReceptionAction({ action: 'move', id: 'plan-past004', date: '2030-01-15' }, fast)
    assert.equal(r.ok, true)
    assert.deepEqual([r.plan.date, r.plan.status], ['2030-01-15', 'planned'])
    assert.equal((await cloudPlans()).find((p) => p.id === 'plan-past004').patientId, 'p2')
    const version = (await cloud()).updatedAt
    assert.equal((await S.applyReceptionAction({ action: 'move', id: 'plan-past004', date: '2030-01-15' }, fast)).ok, true)
    assert.equal((await cloud()).updatedAt, version)
    assert.equal((await S.applyReceptionAction({ action: 'move', id: 'plan-past004', date: '2029-01-15' }, fast)).status, 400)
  })

  await test('取り消す：その予定だけが消える。もう無い予定の取り消しは何もしない。もう無い予定の状態・日にちは変えられない', async () => {
    const r = await S.applyReceptionAction({ action: 'remove', id: 'plan-recept06' }, fast)
    assert.equal(r.ok, true)
    assert.equal(r.plan, undefined)
    assert.ok(!(await cloudPlans()).some((p) => p.id === 'plan-recept06'))
    assert.equal((await cloudPlans()).length, 5)
    const version = (await cloud()).updatedAt
    assert.equal((await S.applyReceptionAction({ action: 'remove', id: 'plan-recept06' }, fast)).ok, true)
    assert.equal((await cloud()).updatedAt, version)
    for (const action of [{ action: 'status', id: 'plan-recept06', status: 'visited' }, { action: 'move', id: 'plan-recept06', date: '2030-01-20' }]) {
      const gone = await S.applyReceptionAction(action, fast)
      assert.equal(gone.ok, false)
      assert.equal(gone.status, 404)
    }
    // カルテは最後まで、そのまま
    assert.deepEqual(JSON.parse((await cloud()).payload.pt_patients), KARTES)
    assert.deepEqual(JSON.parse((await cloud()).payload.pt_soap_notes), SOAP)
  })

  await test('端末からの保存と重なって消えたら、やり直して入れる（入ったかを確かめてから返事をする）', async () => {
    const snapshot = await cloud()
    let clobbered = false
    // 1回目に書いた直後、ほかの端末が「書く前の中身」で上書きした、という場面
    const timer = setInterval(async () => {
      const plans = await cloudPlans().catch(() => [])
      if (!clobbered && plans.some((p) => p.id === 'plan-recept07')) {
        clobbered = true
        await kvSet('sync:clinic', snapshot)
      }
    }, 2)
    const r = await S.applyReceptionAction({ action: 'add', date: '2030-01-14', name: '伊藤 三郎', note: '', lineOff: false }, { now: NOW, settleMs: [40, 40, 40], id: 'plan-recept07' })
    clearInterval(timer)
    assert.equal(clobbered, true)
    assert.equal(r.ok, true)
    assert.equal((await cloudPlans()).filter((p) => p.id === 'plan-recept07').length, 1)
  })

  await test('来院予定の記録が読めない形になっていたら、書かずに知らせる（こわれた記録を上書きしない）', async () => {
    const keep = await cloud()
    // 中身が変わるときは、版（updatedAt）も進む（どの書きこみも版を進める。サーバーは、版が同じあいだは読み直さない）
    const brokenAt = new Date(Date.parse(keep.updatedAt) + 1).toISOString()
    await kvSet('sync:clinic', { payload: { ...keep.payload, pt_visit_plans: '{こわれている' }, updatedAt: brokenAt })
    assert.equal((await S.listReceptionPlans(NOW)).ok, false)
    const r = await S.applyReceptionAction({ action: 'add', date: '2030-01-16', name: '渡辺 四郎', note: '', lineOff: false }, fast)
    assert.equal(r.ok, false)
    assert.equal((await cloud()).payload.pt_visit_plans, '{こわれている')
    await kvSet('sync:clinic', { payload: keep.payload, updatedAt: new Date(Date.parse(brokenAt) + 1).toISOString() })
  })

  await test('LINE のお知らせ：院内アプリと同じ決まり。お知らせなし・「予定」でない・過ぎた日には頼まない。連携の無い方は「連携なし」の印だけ', async () => {
    outbound.length = 0
    const plans = await cloudPlans()
    const byId = (id) => plans.find((p) => p.id === id)
    // お知らせなし（lineOff）
    assert.equal(await S.notifyReceptionPlanLine(byId('plan-name002'), NOW), null)
    // 過ぎた日
    assert.equal(await S.notifyReceptionPlanLine({ ...byId('plan-recept05'), date: '2030-01-09' }, NOW), null)
    // 「予定」でない
    assert.equal(await S.notifyReceptionPlanLine({ ...byId('plan-recept05'), status: 'visited' }, NOW), null)
    // LINE 連携の無い方：何も送らず、「連携なし」の印を予定に残す（カルテ・ほかの予定はそのまま）
    assert.equal(await S.notifyReceptionPlanLine(byId('plan-recept05'), NOW), 'not_linked')
    const marked = (await cloudPlans()).find((p) => p.id === 'plan-recept05')
    assert.deepEqual(marked.line, { date: '2030-01-12', at: NOW.toISOString(), result: 'not_linked' })
    assert.equal(marked.name, '山田 太郎')
    // 頼んでいる間に日にちが変わっていたら、印は残さない
    await S.applyReceptionAction({ action: 'move', id: 'plan-recept07', date: '2030-01-18' }, fast)
    await S.notifyReceptionPlanLine({ ...byId('plan-recept07'), date: '2030-01-14' }, NOW)
    assert.equal((await cloudPlans()).find((p) => p.id === 'plan-recept07').line, undefined)
    // 外へは何も送っていない
    assert.deepEqual(outbound, [])
    // 受付の一覧には、印だけが出る
    const list = await S.listReceptionPlans(NOW)
    assert.deepEqual(list.plans.find((p) => p.id === 'plan-recept05').line, marked.line)
  })

  await test('通り道（/api/reception/visit-plans）は、受付に返すものを選んで返す（サーバーの中だけの記録は返さない）', async () => {
    const route = fs.readFileSync(new URL('src/app/api/reception/visit-plans/route.ts', root), 'utf8')
    // 返すのは ok・today・plans・plan だけ（changed＝どのカルテの方かが入った記録 は、LINE のお知らせにだけ使う）
    assert.ok(/\{ ok: true, today: result\.today, plans: result\.plans, \.\.\.\(result\.plan \? \{ plan: result\.plan \} : \{\}\) \}/.test(route))
    assert.ok(!/json\(\s*result\b/.test(route) && !/\.\.\.result\b/.test(route))
    // 役割が付いていない通信は断る。カルテ全部の控え（/api/sync）の部品は使わない
    assert.ok(/if \(!signedIn\(request\)\) return denied\(\)/.test(route))
    const server = fs.readFileSync(new URL('src/lib/reception/visit-plans-server.ts', root), 'utf8')
    assert.ok(!/pt_patients|pt_soap|getPatients|patient-store/.test(server.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')))
    assert.ok(/const PLANS_KEY = 'pt_visit_plans'/.test(server))
  })

  console.log(`\n${passed} 件すべて通過`)
} finally {
  globalThis.fetch = realFetch
  process.chdir(cwd)
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]
  Object.assign(process.env, saved)
  fs.rmSync(dir, { recursive: true, force: true })
}
