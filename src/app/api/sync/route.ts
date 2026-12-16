import { NextRequest, NextResponse } from 'next/server'
import { applyOps, sanitizeOps } from '@/lib/sync-merge'
import { readSyncRecord, readSyncVersion, updateSyncRecord } from '@/lib/sync-store-server'

/**
 * リハビリアプリのクラウド同期（端末の localStorage の控え）
 *
 * 旧実装は専用テーブル clinic_sync を使っていたが、SUPABASE_URLの移行
 * （yuuki-marketingプロジェクト）でテーブルが無くなったため、
 * DDL不要のKVストア（sync:プレフィックス）に移行した。
 *
 * GET              … 全体を返す { data, updated_at }
 * GET ?since=版     … クラウドがその版のままなら { unchanged: true, updated_at }（15秒ごとの確認を軽くする）
 * POST {v:2, ops}   … 端末で変わったところ（sync-merge の KeyOp）だけを、クラウドの今の中身に重ねる。
 *                     返事 { updatedAt, prevAt }（prevAt＝重ねる前の版。端末が知っている版と違えば、ほかの端末も書いていた）
 * POST {data}       … 古い端末から（全体を送ってくる）。届いたキーだけを置きかえる（届かなかったキーは消さない）
 *
 * 入れ物の名前・版の進め方・読み方・書き方は lib/sync-store-server.ts（サーバーが自分でカルテを足すときと共通）。
 * 保存先から読み出す量を小さくしてある（2026-12-16。DECISIONS.md）：
 * - ?since= の確認は、保存先から「版」だけを読む（前は、変わっていなくても毎回カルテ全部を読み出していた）
 * - 全体が要るときも、このサーバーが覚えている版と同じなら、保存先からは読み直さない
 * - 重ねて書くときは「読んだときの版のままなら書く」（同じときに2台が書いても、片方の変更が消えない）
 */
export const dynamic = 'force-dynamic'

// リクエスト認証チェック
function isAuthorized(req: NextRequest): boolean {
  const secret = req.headers.get('x-sync-secret')
  const expected = process.env.SYNC_SECRET
  if (!expected) return false
  return secret === expected
}

// GET: クラウドからデータを取得
export async function GET(req: NextRequest) {
  if (!isAuthorized(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const since = req.nextUrl.searchParams.get('since')
    // 変わっていないかの確認：まず版だけを読む（カルテの中身は保存先から出さない）
    const version = since ? await readSyncVersion() : undefined
    if (since && version === since) {
      return NextResponse.json({ unchanged: true, updated_at: version }, { headers: { 'Cache-Control': 'no-store' } })
    }
    const record = await readSyncRecord(since ? { version } : {})
    if (since && record?.updatedAt === since) {
      return NextResponse.json({ unchanged: true, updated_at: record.updatedAt }, { headers: { 'Cache-Control': 'no-store' } })
    }
    return NextResponse.json(
      { data: record?.payload ?? {}, updated_at: record?.updatedAt ?? null },
      { headers: { 'Cache-Control': 'no-store' } },
    )
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : '取得に失敗' }, { status: 500 })
  }
}

// POST: クラウドへデータを保存
export async function POST(req: NextRequest) {
  if (!isAuthorized(req)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const body = (await req.json()) as { v?: number; ops?: unknown; data?: unknown }

    let build: (current: Record<string, string>) => Record<string, string>
    if (body.v === 2) {
      const ops = sanitizeOps(body.ops)
      if (!ops) return NextResponse.json({ error: '変更の形が正しくありません' }, { status: 400 })
      build = (current) => applyOps(current, ops)
    } else {
      const data = body.data
      if (!data || typeof data !== 'object') {
        return NextResponse.json({ error: 'dataがありません' }, { status: 400 })
      }
      build = (current) => {
        const payload = { ...current }
        for (const [key, value] of Object.entries(data as Record<string, unknown>)) {
          if (typeof value === 'string') payload[key] = value
        }
        return payload
      }
    }

    // いまの中身に重ねて保存する（同じときにほかの書きこみが入ったら、新しい中身に重ねなおす）
    const { updatedAt, prevAt } = await updateSyncRecord(build)
    return NextResponse.json({ ok: true, updatedAt, prevAt })
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : '保存に失敗' }, { status: 500 })
  }
}
