// カルテのクラウドの控え（sync:clinic）を、保存先から読み出す量を小さくして読む・重ねて書く
// 2026-12-16：保存先（Supabase）が、読み出しの量の上限（無料の枠・月5GB）をこえて止められた（exceed_egress_quota）。
//   端末が15〜60秒ごとに「変わっていないか」を確かめに来るたびに、カルテ全部を保存先から読み出していた
// 実行: npx tsx tools/test-sync-store.mjs
// 外には送らない（fetch は止める。保存先は一時フォルダのファイル）。データはすべて架空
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

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sync-store-'))
const cwd = process.cwd()
process.chdir(dir)
const saved = { ...process.env }
for (const k of Object.keys(process.env)) if (/^(SUPABASE|NEXT_PUBLIC_SUPABASE|LINE_|MARKETING_|RESEND|OWNER_)/.test(k)) delete process.env[k]
process.env.SYNC_SECRET = 'test-sync-secret'
const realFetch = globalThis.fetch
const blockFetch = async (url) => {
  throw new Error(`外への通信はしない: ${url}`)
}
globalThis.fetch = blockFetch

console.log('カルテのクラウドの控え：保存先から読み出す量を小さくする')

try {
  const KV = await imp('src/lib/marketing/kv-store-server.ts')
  const S = await imp('src/lib/sync-store-server.ts')
  const route = await imp('src/app/api/sync/route.ts')
  const RS = await imp('src/lib/reception/visit-plans-server.ts')
  const M = await imp('src/lib/sync-merge.ts')

  const KEY = 'sync:clinic'
  const APP = 'https://yuuki-rehab.vercel.app'
  const V1 = '2030-01-10T01:00:00.000Z'
  const V2 = '2030-01-10T01:00:05.000Z'
  // 架空のカルテ・SOAP・来院予定（SOAP は大きいもののつもり。確認のたびに保存先から出したくない中身）
  const PATIENTS = [{ id: 'p1', name: '佐藤 太郎', phone: '090-0000-0001' }]
  const SOAP = [{ id: 's1', patientId: 'p1', visitDate: '2030-01-09', s: '架空の記録'.repeat(50) }]
  const PLANS = [{ id: 'plan-a', date: '2030-01-11', name: '高橋 一郎', status: 'planned', createdAt: V1, updatedAt: V1 }]
  const payloadOf = (extra = {}) => ({
    pt_patients: JSON.stringify(PATIENTS),
    pt_soap_notes: JSON.stringify(SOAP),
    pt_visit_plans: JSON.stringify(PLANS),
    ...extra,
  })
  /** ほかのサーバー・ほかの端末が書いたつもりで、保存先を直接書きかえる（このサーバーの覚えは知らない） */
  const outsideWrite = (payload, updatedAt) => KV.kvSet(KEY, { payload, updatedAt })
  const counts = () => ({ ...S.syncReadCounts })
  /** サーバーが新しく立ち上がったつもり（覚えなし）で、読み出しの回数を数えなおす */
  const fresh = () => {
    S.forgetSyncMemory()
    S.syncReadCounts.version = 0
    S.syncReadCounts.values = 0
    S.syncReadCounts.full = 0
  }
  const get = async (query = '') => {
    const res = await route.GET(new NextRequest(`${APP}/api/sync${query}`, { headers: { 'x-sync-secret': 'test-sync-secret' } }))
    return { status: res.status, body: await res.json() }
  }
  const post = async (body) => {
    const res = await route.POST(
      new NextRequest(`${APP}/api/sync`, {
        method: 'POST',
        headers: { 'x-sync-secret': 'test-sync-secret', 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
    )
    return { status: res.status, body: await res.json() }
  }
  const upsertPatient = (p) => ({ key: 'pt_patients', type: 'merge', upserts: [p], deletes: [] })
  /**
   * 保存先を Supabase のふりをしたものに差しかえて fn を動かす。
   * answer(select, 何回目か) … 頼まれた欄（select）ごとに、返す行（配列）か { status, body } を返す。asked … 頼まれた select の並び
   */
  const withSupabase = async (answer, fn) => {
    const asked = []
    process.env.SUPABASE_URL = 'https://example-project.supabase.co'
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'dummy-key-for-test'
    globalThis.fetch = async (input, init) => {
      const url = new URL(typeof input === 'string' ? input : input.url)
      assert.equal(init?.method ?? 'GET', 'GET')
      assert.equal(url.pathname, '/rest/v1/marketing_line_contacts')
      assert.equal(url.searchParams.get('user_id'), `eq.${KEY}`)
      const select = url.searchParams.get('select') ?? ''
      asked.push(select)
      const out = answer(select, asked.length)
      const failed = out && !Array.isArray(out)
      return new Response(JSON.stringify(failed ? out.body : out), { status: failed ? out.status : 200, headers: { 'Content-Type': 'application/json' } })
    }
    try {
      return await fn(asked)
    } finally {
      delete process.env.SUPABASE_URL
      delete process.env.SUPABASE_SERVICE_ROLE_KEY
      globalThis.fetch = blockFetch
    }
  }
  const SELECT_VERSION = 'f0:data->>updatedAt'
  const SELECT_PLANS = 'f0:data->>updatedAt,f1:data->payload->>pt_visit_plans'
  const idsOf = (raw) => JSON.parse(raw).map((r) => r.id).sort()

  await test('版だけ読む：控えが無ければ null・あればその版・版の無い古い形は「分からない」（全部を読んで確かめてもらう）', async () => {
    fresh()
    assert.equal(await S.readSyncVersion(), null)
    await outsideWrite(payloadOf(), V1)
    assert.equal(await S.readSyncVersion(), V1)
    await KV.kvSet(KEY, { payload: payloadOf() })
    assert.equal(await S.readSyncVersion(), undefined)
    assert.equal(counts().full, 0)
  })

  await test('15秒ごとの確認（?since=いまの版）：「変わっていない」と返し、カルテの中身は保存先から読み出さない', async () => {
    await outsideWrite(payloadOf(), V1)
    fresh()
    for (let i = 0; i < 5; i += 1) {
      const r = await get(`?since=${encodeURIComponent(V1)}`)
      assert.equal(r.status, 200)
      assert.deepEqual(r.body, { unchanged: true, updated_at: V1 })
    }
    assert.deepEqual(counts(), { version: 5, values: 0, full: 0 })
  })

  await test('版が進んでいたら全体を返す。同じ版のあいだは、このサーバーが覚えている中身を返す（保存先からは版だけ）', async () => {
    await outsideWrite(payloadOf(), V1)
    fresh()
    const old = '2030-01-09T00:00:00.000Z'
    const first = await get(`?since=${encodeURIComponent(old)}`)
    assert.equal(first.body.updated_at, V1)
    assert.deepEqual(first.body.data, payloadOf())
    assert.equal(counts().full, 1)
    // 別の端末が、同じ版を取りに来る（初めて開いた端末は since なし）
    const second = await get()
    assert.deepEqual(second.body, first.body)
    const third = await get(`?since=${encodeURIComponent(old)}`)
    assert.deepEqual(third.body, first.body)
    assert.equal(counts().full, 1)
  })

  await test('ほかのサーバーが書いたあとは、覚えを使わない（古い中身を返さない）。控えが消えていれば、空を返す', async () => {
    await outsideWrite(payloadOf(), V1)
    fresh()
    await get()
    const changed = payloadOf({ pt_patients: JSON.stringify([...PATIENTS, { id: 'p2', name: '鈴木 花子' }]) })
    await outsideWrite(changed, V2)
    const r = await get(`?since=${encodeURIComponent(V1)}`)
    assert.equal(r.body.updated_at, V2)
    assert.deepEqual(r.body.data, changed)
    assert.equal(counts().full, 2)
    // 受け取った側が中身を書きかえても、覚えは変わらない
    const mine = await S.readSyncRecord()
    mine.payload.pt_patients = '[]'
    assert.deepEqual((await S.readSyncRecord()).payload, changed)
    await KV.kvDelete(KEY)
    assert.deepEqual((await get()).body, { data: {}, updated_at: null })
    assert.equal(await S.readSyncRecord(), null)
  })

  await test('端末からの保存（変わったところだけ）：今までどおり重ねる。版が進み、重ねる前の版を返す', async () => {
    await outsideWrite(payloadOf(), V1)
    fresh()
    const r = await post({ v: 2, ops: [upsertPatient({ id: 'p2', name: '鈴木 花子' })] })
    assert.equal(r.status, 200)
    assert.equal(r.body.prevAt, V1)
    assert.ok(r.body.updatedAt > V1)
    const cloud = await KV.kvGet(KEY)
    assert.equal(cloud.updatedAt, r.body.updatedAt)
    assert.deepEqual(idsOf(cloud.payload.pt_patients), ['p1', 'p2'])
    // ほかのキーはそのまま
    assert.equal(cloud.payload.pt_soap_notes, JSON.stringify(SOAP))
    assert.equal(cloud.payload.pt_visit_plans, JSON.stringify(PLANS))
    // 書いたサーバーは、その中身を覚えている：続けての保存・確認で、保存先から全部は読み直さない
    const before = counts().full
    assert.deepEqual((await get(`?since=${encodeURIComponent(r.body.updatedAt)}`)).body, { unchanged: true, updated_at: r.body.updatedAt })
    const again = await post({ v: 2, ops: [upsertPatient({ id: 'p3', name: '田中 次郎' })] })
    assert.equal(again.body.prevAt, r.body.updatedAt)
    assert.equal(counts().full, before)
    assert.deepEqual(idsOf((await KV.kvGet(KEY)).payload.pt_patients), ['p1', 'p2', 'p3'])
  })

  await test('古い端末からの保存（全体を送ってくる）・形のおかしい保存・合言葉なし：今までどおり', async () => {
    await outsideWrite(payloadOf(), V1)
    fresh()
    const r = await post({ data: { pt_memos: '[{"id":"m1"}]', pt_bad: 123 } })
    assert.equal(r.body.prevAt, V1)
    const cloud = await KV.kvGet(KEY)
    assert.equal(cloud.payload.pt_memos, '[{"id":"m1"}]')
    assert.equal('pt_bad' in cloud.payload, false)
    assert.equal(cloud.payload.pt_patients, JSON.stringify(PATIENTS))
    assert.equal((await post({ v: 2, ops: 'x' })).status, 400)
    assert.equal((await post({})).status, 400)
    const noSecret = await route.GET(new NextRequest(`${APP}/api/sync`))
    assert.equal(noSecret.status, 401)
  })

  await test('同じときに2つが書いても、片方の変更が消えない（読んだあとにほかの書きこみが入ったら、新しい中身に重ねなおす）', async () => {
    await outsideWrite(payloadOf(), V1)
    fresh()
    let calls = 0
    const r = await S.updateSyncRecord((current) => {
      calls += 1
      // 1回目に読んでから書くまでのあいだに、ほかの端末の保存が入る（来院予定が1つ増える）
      if (calls === 1) {
        void outsideWrite({ ...current, pt_visit_plans: JSON.stringify([...PLANS, { id: 'plan-b', date: '2030-01-12', name: '渡辺 四郎' }]) }, V2)
      }
      const next = { ...current }
      next.pt_patients = JSON.stringify([...JSON.parse(current.pt_patients), { id: 'p2', name: '鈴木 花子' }])
      return next
    })
    assert.equal(calls, 2)
    assert.equal(r.prevAt, V2)
    const cloud = await KV.kvGet(KEY)
    assert.equal(cloud.updatedAt, r.updatedAt)
    assert.deepEqual(idsOf(cloud.payload.pt_patients), ['p1', 'p2'])
    assert.deepEqual(idsOf(cloud.payload.pt_visit_plans), ['plan-a', 'plan-b'])
  })

  await test('条件つきの書きこみが働かない・使えない保存先でも、保存は止めない（今までどおり、読んでから書く）', async () => {
    await outsideWrite(payloadOf(), V1)
    fresh()
    let calls = 0
    const add = (id) => (current) => {
      calls += 1
      return { ...current, pt_patients: JSON.stringify([...JSON.parse(current.pt_patients), { id }]) }
    }
    // 働かない（いつも「書けなかった」と返す）
    const a = await S.updateSyncRecord(add('p2'), async () => false)
    assert.equal(a.prevAt, V1)
    assert.ok(calls <= 2)
    assert.deepEqual(idsOf((await KV.kvGet(KEY)).payload.pt_patients), ['p1', 'p2'])
    // 使えない（エラーになる）
    const b = await S.updateSyncRecord(add('p3'), async () => {
      throw new Error('この保存先では使えない')
    })
    assert.equal(b.prevAt, a.updatedAt)
    assert.deepEqual(idsOf((await KV.kvGet(KEY)).payload.pt_patients), ['p1', 'p2', 'p3'])
    // そのあとの読みも、正しい中身
    assert.deepEqual(idsOf((await S.readSyncRecord()).payload.pt_patients), ['p1', 'p2', 'p3'])
  })

  await test('条件つきの書きこみがエラーになった（届いたか分からない）あいだに、ほかの端末が保存していても、その保存を消さない', async () => {
    await outsideWrite(payloadOf(), V1)
    fresh()
    const morePlans = JSON.stringify([...PLANS, { id: 'plan-b', date: '2030-01-12', name: '渡辺 四郎' }])
    const ops = [upsertPatient({ id: 'p2', name: '鈴木 花子' })]
    let tries = 0
    const r = await S.updateSyncRecord(
      (current) => M.applyOps(current, ops),
      async (...args) => {
        tries += 1
        if (tries === 1) {
          // 1回目：通信が切れる。そのあいだに、ほかの端末の保存（来院予定が1つ増える）が入る
          await outsideWrite(payloadOf({ pt_visit_plans: morePlans }), V2)
          throw new Error('通信が切れた')
        }
        return KV.kvSetIfField(...args)
      },
    )
    assert.equal(r.prevAt, V2)
    const cloud = await KV.kvGet(KEY)
    assert.equal(cloud.updatedAt, r.updatedAt)
    assert.ok(cloud.updatedAt > V2)
    assert.deepEqual(idsOf(cloud.payload.pt_patients), ['p1', 'p2'])
    assert.equal(cloud.payload.pt_visit_plans, morePlans)
  })

  await test('条件つきの書きこみが、届いていたのにエラーで返ってきたとき：同じ変更を二重に入れない・版は戻らない', async () => {
    await outsideWrite(payloadOf(), V1)
    fresh()
    const ops = [upsertPatient({ id: 'p2', name: '鈴木 花子' })]
    let tries = 0
    let landedAt = ''
    const r = await S.updateSyncRecord(
      (current) => M.applyOps(current, ops),
      async (...args) => {
        tries += 1
        const ok = await KV.kvSetIfField(...args)
        if (tries === 1) {
          landedAt = (await KV.kvGet(KEY)).updatedAt
          throw new Error('返事が届かなかった')
        }
        return ok
      },
    )
    assert.ok(landedAt > V1)
    // 重ねる前の版＝先に届いていた自分の書きこみ（端末が知っている版と違うので、端末は全体を取り込みなおす＝安全な側）
    assert.equal(r.prevAt, landedAt)
    assert.ok(r.updatedAt > landedAt)
    const cloud = await KV.kvGet(KEY)
    assert.equal(cloud.updatedAt, r.updatedAt)
    assert.deepEqual(idsOf(cloud.payload.pt_patients), ['p1', 'p2'])
    assert.equal(JSON.parse(cloud.payload.pt_patients).length, 2)
  })

  await test('何度やってもほかの書きこみと重なるとき：4回でやめて、いま読みなおした中身に重ねて書く（ほかの書きこみは消さない）', async () => {
    await outsideWrite(payloadOf(), V1)
    fresh()
    const ops = [upsertPatient({ id: 'p2', name: '鈴木 花子' })]
    let tries = 0
    const r = await S.updateSyncRecord(
      (current) => M.applyOps(current, ops),
      async () => {
        // 毎回、先にほかの端末がメモを1つ足す（だから、いつも「書けなかった」になる）
        tries += 1
        const now = await KV.kvGet(KEY)
        const memos = [...JSON.parse(now.payload.pt_memos ?? '[]'), { id: `m${tries}` }]
        await outsideWrite({ ...now.payload, pt_memos: JSON.stringify(memos) }, new Date(Date.parse(now.updatedAt) + 1000).toISOString())
        return false
      },
    )
    assert.equal(tries, 4)
    const cloud = await KV.kvGet(KEY)
    assert.equal(cloud.updatedAt, r.updatedAt)
    assert.deepEqual(idsOf(cloud.payload.pt_patients), ['p1', 'p2'])
    assert.deepEqual(idsOf(cloud.payload.pt_memos), ['m1', 'm2', 'm3', 'm4'])
  })

  await test('控えがまだ無い・版の無い古い形でも、保存できる', async () => {
    await KV.kvDelete(KEY)
    fresh()
    const first = await S.applySyncOps([upsertPatient({ id: 'p1', name: '佐藤 太郎' })])
    assert.equal(first.prevAt, null)
    assert.deepEqual(idsOf((await KV.kvGet(KEY)).payload.pt_patients), ['p1'])
    await KV.kvSet(KEY, { payload: payloadOf() })
    fresh()
    const second = await S.applySyncOps([upsertPatient({ id: 'p2', name: '鈴木 花子' })])
    assert.equal(second.prevAt, null)
    const cloud = await KV.kvGet(KEY)
    assert.equal(cloud.updatedAt, second.updatedAt)
    assert.deepEqual(idsOf(cloud.payload.pt_patients), ['p1', 'p2'])
  })

  await test('決めたキーだけ読む：来院予定だけ・カルテの一覧だけ。ほかの中身（SOAP など）は保存先から読み出さない', async () => {
    await outsideWrite(payloadOf(), V1)
    fresh()
    const a = await S.readSyncValues(['pt_visit_plans'])
    assert.deepEqual(a, { exists: true, values: { pt_visit_plans: JSON.stringify(PLANS) } })
    assert.deepEqual(counts(), { version: 1, values: 1, full: 0 })
    // 同じ版のあいだは、版だけを確かめる（値も読み直さない）
    for (let i = 0; i < 4; i += 1) assert.deepEqual(await S.readSyncValues(['pt_visit_plans']), a)
    assert.deepEqual(counts(), { version: 5, values: 1, full: 0 })
    // まだ読んでいないキーが要るときだけ、そのキーを読む。無いキーは入らない
    const b = await S.readSyncValues(['pt_patients', 'pt_visit_plans', 'pt_none'])
    assert.deepEqual(b, { exists: true, values: { pt_patients: JSON.stringify(PATIENTS), pt_visit_plans: JSON.stringify(PLANS) } })
    assert.equal(counts().values, 2)
    assert.equal(counts().full, 0)
    // 版が進んだら、新しい値を読む
    const morePlans = JSON.stringify([...PLANS, { id: 'plan-b', date: '2030-01-12', name: '渡辺 四郎' }])
    await outsideWrite(payloadOf({ pt_visit_plans: morePlans }), V2)
    assert.equal((await S.readSyncValues(['pt_visit_plans'])).values.pt_visit_plans, morePlans)
    assert.equal(counts().full, 0)
  })

  await test('決めたキーだけ読む：控えが無い・版の無い古い形・道にできない名前でも、正しい値を返す（そのときは全部を読む）', async () => {
    await KV.kvDelete(KEY)
    fresh()
    assert.deepEqual(await S.readSyncValues(['pt_visit_plans']), { exists: false, values: {} })
    assert.equal(counts().full, 0)
    await KV.kvSet(KEY, { payload: payloadOf() })
    fresh()
    assert.equal((await S.readSyncValues(['pt_visit_plans'])).values.pt_visit_plans, JSON.stringify(PLANS))
    assert.equal(counts().full, 1)
    await outsideWrite(payloadOf({ 'pt-odd.key': 'x' }), V1)
    fresh()
    assert.deepEqual(await S.readSyncValues(['pt-odd.key']), { exists: true, values: { 'pt-odd.key': 'x' } })
    assert.equal(counts().values, 0)
  })

  await test('決めたキーだけ読む：どのキーも無いときは、全部を読んで確かめる（形のおかしい控えは「無い」・キーがまだ無いだけなら「ある」＝今までと同じ答え）', async () => {
    // 版はあるのに、中身の入れ物（payload）が無い：今までどおり「控えは無い」
    await KV.kvSet(KEY, { updatedAt: V1 })
    fresh()
    assert.deepEqual(await S.readSyncValues(['pt_visit_plans']), { exists: false, values: {} })
    // 形の正しい控えに、そのキーがまだ無いだけ：「控えはある・値は無い」。同じ版のあいだは、全部を読み直さない
    await outsideWrite({ pt_patients: JSON.stringify(PATIENTS) }, V2)
    fresh()
    for (let i = 0; i < 3; i += 1) assert.deepEqual(await S.readSyncValues(['pt_visit_plans']), { exists: true, values: {} })
    assert.equal(counts().full, 1)
  })

  await test('全部を覚えているサーバーは、決めたキーもその覚えから返す（版が同じあいだ）', async () => {
    await outsideWrite(payloadOf(), V1)
    fresh()
    await S.readSyncRecord()
    assert.equal((await S.readSyncValues(['pt_patients'])).values.pt_patients, JSON.stringify(PATIENTS))
    assert.deepEqual(counts(), { version: 1, values: 0, full: 1 })
    // 書いたあとも同じ（書いた中身を覚えている）
    await S.applySyncOps([upsertPatient({ id: 'p2', name: '鈴木 花子' })])
    assert.deepEqual(idsOf((await S.readSyncValues(['pt_patients'])).values.pt_patients), ['p1', 'p2'])
    assert.equal(counts().values, 0)
    assert.equal(counts().full, 1)
  })

  await test('受付の画面の来院予定（30秒ごと）：カルテ全部は保存先から読み出さない。ほかの端末が入れた予定は、次の確認で出る', async () => {
    const NOW = new Date('2030-01-10T02:00:00.000Z')
    await outsideWrite(payloadOf(), V1)
    fresh()
    for (let i = 0; i < 3; i += 1) {
      const r = await RS.listReceptionPlans(NOW)
      assert.equal(r.ok, true)
      assert.equal(JSON.stringify(r).includes('高橋 一郎'), true)
    }
    assert.deepEqual(counts(), { version: 3, values: 1, full: 0 })
    const morePlans = JSON.stringify([...PLANS, { id: 'plan-b', date: '2030-01-12', name: '渡辺 四郎', status: 'planned', createdAt: V2, updatedAt: V2 }])
    await outsideWrite(payloadOf({ pt_visit_plans: morePlans }), V2)
    assert.equal(JSON.stringify(await RS.listReceptionPlans(NOW)).includes('渡辺 四郎'), true)
    assert.equal(counts().full, 0)
  })

  await test('欄だけ読む（保存先のファイル）：道の形を確かめる。おかしな道は問い合わせに入れない', async () => {
    assert.equal(KV.isKvPath(['updatedAt']), true)
    assert.equal(KV.isKvPath(['payload', 'pt_visit_plans']), true)
    for (const bad of [[], ['a', 'b', 'c', 'd', 'e'], ['pt-x'], ['a.b'], ['a,b'], ['a)'], ['1a'], [''], ['a b'], 'updatedAt', [1]]) assert.equal(KV.isKvPath(bad), false)
    await assert.rejects(() => KV.kvGetFields(KEY, { x: ['a,b'] }))
    await assert.rejects(() => KV.kvGetFields(KEY, {}))
    await KV.kvSet('mkt:probe-fields', { updatedAt: 'v1', n: 3, payload: { a: '[1]', b: { c: true } } })
    assert.deepEqual(await KV.kvGetFields('mkt:probe-fields', { v: ['updatedAt'], a: ['payload', 'a'], n: ['n'], c: ['payload', 'b', 'c'], none: ['payload', 'zzz'] }), {
      v: 'v1',
      a: '[1]',
      n: '3',
      c: 'true',
      none: null,
    })
    assert.equal(await KV.kvGetFields('mkt:probe-none', { v: ['updatedAt'] }), null)
  })

  await test('欄だけ読む（Supabase）：問い合わせは「版」と決めたキーだけ（data ぜんぶは頼まない）。返事を名前に戻す', async () => {
    await withSupabase(
      (select) => (select === SELECT_VERSION ? [{ f0: V2 }] : select === SELECT_PLANS ? [{ f0: V2, f1: '[]' }] : { status: 400, body: { message: `頼まれていない欄: ${select}` } }),
      async (asked) => {
        assert.deepEqual(await KV.kvGetFields(KEY, { version: ['updatedAt'], plans: ['payload', 'pt_visit_plans'] }), { version: V2, plans: '[]' })
        fresh()
        assert.equal(await S.readSyncVersion(), V2)
        assert.deepEqual(await S.readSyncValues(['pt_visit_plans']), { exists: true, values: { pt_visit_plans: '[]' } })
        assert.deepEqual(asked, [SELECT_PLANS, SELECT_VERSION, SELECT_VERSION, SELECT_PLANS])
      },
    )
    // 行が無い（控えが無い）
    await withSupabase(
      () => [],
      async () => {
        fresh()
        assert.equal(await KV.kvGetFields(KEY, { version: ['updatedAt'] }), null)
        assert.equal(await S.readSyncVersion(), null)
        assert.deepEqual(await S.readSyncValues(['pt_visit_plans']), { exists: false, values: {} })
      },
    )
  })

  await test('決めたキーだけ読む（Supabase）：版を読んでから値を読むあいだに版が進んだら、新しい版の値として返す・覚える', async () => {
    const plansV2 = JSON.stringify([...PLANS, { id: 'plan-b' }])
    let versionNow = V1
    await withSupabase(
      (select) => {
        if (select === SELECT_VERSION) return [{ f0: versionNow }]
        if (select === SELECT_PLANS) {
          // 値を読むときには、もう版が進んでいる
          versionNow = V2
          return [{ f0: V2, f1: plansV2 }]
        }
        return { status: 400, body: { message: `頼まれていない欄: ${select}` } }
      },
      async (asked) => {
        fresh()
        assert.deepEqual(await S.readSyncValues(['pt_visit_plans']), { exists: true, values: { pt_visit_plans: plansV2 } })
        // 次の確認（版は V2）：覚えている V2 の値を返す。値は読み直さない
        assert.deepEqual(await S.readSyncValues(['pt_visit_plans']), { exists: true, values: { pt_visit_plans: plansV2 } })
        assert.deepEqual(asked, [SELECT_VERSION, SELECT_PLANS, SELECT_VERSION])
      },
    )
    // 値を読むあいだに控えが消えた／版の読めない行が返った → 「無い」／全部を読んで確かめる
    await withSupabase(
      (select) => (select === SELECT_VERSION ? [{ f0: V1 }] : []),
      async () => {
        fresh()
        assert.deepEqual(await S.readSyncValues(['pt_visit_plans']), { exists: false, values: {} })
      },
    )
    await withSupabase(
      (select) => (select === SELECT_VERSION ? [{ f0: V1 }] : select === SELECT_PLANS ? [{ f0: null, f1: null }] : [{ data: { payload: payloadOf(), updatedAt: V2 } }]),
      async (asked) => {
        fresh()
        assert.deepEqual(await S.readSyncValues(['pt_visit_plans']), { exists: true, values: { pt_visit_plans: JSON.stringify(PLANS) } })
        assert.deepEqual(asked, [SELECT_VERSION, SELECT_PLANS, 'data'])
      },
    )
  })

  await test('欄だけ読む問い合わせを受けつけない保存先：今までどおり全部を読んで、正しく答える（悪くても、直す前と同じ）', async () => {
    await withSupabase(
      (select) => (select === 'data' ? [{ data: { payload: payloadOf(), updatedAt: V1 } }] : { status: 400, body: { message: 'この書き方は使えない', code: 'PGRST100' } }),
      async (asked) => {
        fresh()
        assert.equal(await S.readSyncVersion(), undefined)
        assert.deepEqual((await get(`?since=${encodeURIComponent(V1)}`)).body, { unchanged: true, updated_at: V1 })
        const old = await get(`?since=${encodeURIComponent('2030-01-09T00:00:00.000Z')}`)
        assert.equal(old.body.updated_at, V1)
        assert.deepEqual(old.body.data, payloadOf())
        assert.deepEqual(await S.readSyncValues(['pt_visit_plans']), { exists: true, values: { pt_visit_plans: JSON.stringify(PLANS) } })
        assert.equal(asked.includes('data'), true)
      },
    )
  })

  await test('保存先が止まっている（読めない）とき：版だけの読みは「分からない」→ 全部の読みも失敗 → 端末には失敗を返す（覚えている中身は返さない）', async () => {
    await outsideWrite(payloadOf(), V1)
    fresh()
    await S.readSyncRecord()
    await withSupabase(
      () => ({ status: 402, body: { message: 'Service for this project is restricted due to the following violations: exceed_egress_quota.' } }),
      async () => {
        assert.equal(await S.readSyncVersion(), undefined)
        // 覚えがあっても、保存先の版を確かめられないときは使わない
        await assert.rejects(() => S.readSyncRecord())
        await assert.rejects(() => S.readSyncValues(['pt_visit_plans']))
        const r = await get(`?since=${encodeURIComponent(V1)}`)
        assert.equal(r.status, 500)
        assert.equal('data' in r.body, false)
        assert.equal((await get()).status, 500)
      },
    )
    // 保存（書きこみ）も失敗を返す。保存先の中身は変わらない
    process.env.SUPABASE_URL = 'https://example-project.supabase.co'
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'dummy-key-for-test'
    globalThis.fetch = async () => new Response(JSON.stringify({ message: 'restricted: exceed_egress_quota' }), { status: 402, headers: { 'Content-Type': 'application/json' } })
    try {
      assert.equal((await post({ v: 2, ops: [upsertPatient({ id: 'p9' })] })).status, 500)
    } finally {
      delete process.env.SUPABASE_URL
      delete process.env.SUPABASE_SERVICE_ROLE_KEY
      globalThis.fetch = blockFetch
    }
    assert.deepEqual(idsOf((await KV.kvGet(KEY)).payload.pt_patients), ['p1'])
  })
} finally {
  globalThis.fetch = realFetch
  process.chdir(cwd)
  for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k]
  Object.assign(process.env, saved)
  fs.rmSync(dir, { recursive: true, force: true })
}

console.log(`\n${passed} 件すべて通りました`)
