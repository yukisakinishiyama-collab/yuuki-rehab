/**
 * 定期実行の「動いた記録」を残す・読む（サーバー専用。決まりは run-beat.ts）
 * 保存先は KV の `mkt:run-beat:due`（15分ごと）と `mkt:run-beat:full`（見回り）。時刻と、どこから呼ばれたかだけ。
 * 種類ごとに分けて持つ（15分ごとの実行と見回りが同時に動いても、相手の記録を消さない）
 */
import { kvGet, kvSet } from './kv-store-server'
import { addBeat, cleanBeat, type RunBeat, type RunKind, type RunSource } from './run-beat'

export const runBeatKey = (kind: RunKind) => `mkt:run-beat:${kind}`

export async function readRunBeat(): Promise<RunBeat> {
  const [due, full] = await Promise.all([kvGet<unknown>(runBeatKey('due')), kvGet<unknown>(runBeatKey('full'))])
  return cleanBeat({ due, full })
}

/** 動いたことを残す。残せなくても、定期実行そのものは止めない（残せたら true） */
export async function noteRun(kind: RunKind, by: RunSource, now = new Date()): Promise<boolean> {
  try {
    const current = cleanBeat({ [kind]: await kvGet<unknown>(runBeatKey(kind)) })
    await kvSet(runBeatKey(kind), addBeat(current, kind, by, now)[kind] ?? [])
    return true
  } catch (error) {
    console.error('定期実行の記録に失敗:', error instanceof Error ? error.message : error)
    return false
  }
}
