/**
 * パスワードの総当たりを遅くする見はり（src/proxy.ts から使う。時間の計算だけ・外には何も送らない）
 * （2026-12-08 院長「セキュリティーレベルを上げて下さい」）
 *
 * 院内アプリは、パスワードを知っていれば世界中どこからでも開ける。パスワードを次々に試されると、弱いパスワードはいつか当たる。
 * そこで、同じ相手（IP アドレス）から「ちがうパスワード」が続けて届いたら、しばらくその相手の新しいログインを受けつけない。
 *
 * 決まり：
 * - 数えるのは「まちがったパスワードの種類」。古いパスワードを覚えたままの端末が同じまちがいをくり返しても、1つと数える
 *   （パスワードを変えた日に、開きっぱなしの端末のせいで院のみんなが締め出されないように）
 * - WINDOW_MS のあいだに MAX_DISTINCT 種類に達したら、LOCK_MS のあいだ止める。止めているあいだに届いた分は、中身を確かめずに断る
 *   （止めている時間は、届くたびにのびたりしない。時間がたてば必ず解ける）
 * - 止めているあいだも、その相手から「止める前に通ったことのあるパスワード」は通す。
 *   院の中のだれか（同じ Wi-Fi の端末）がまちがいを続けても、もう使えている院長・スタッフ・受付の端末は止まらない。
 *   当てずっぽうで当たったパスワードは「通ったことがある」に入っていないので、止めているあいだは通らない
 * - まちがいは、正しく入れても消さない（受付のパスワードを知っている人が、合間に受付で入り直して数え直させないように）
 *
 * 覚えているのは、このサーバーの中だけ（保存しない）。サーバーが入れかわると数え直しになり、同時に何台か動いていれば台ごとに数える。
 * だから「絶対に止める壁」ではなく「遅くする見はり」。いちばんの守りは、長くて当てにくいパスワード。
 * パスワードそのものは覚えない（指紋だけ）。止めたいときは、Vercel の環境変数 LOGIN_GUARD を off にする
 */

/** まちがったパスワードが、この種類の数に達したら止める（打ちまちがいが重なったくらいでは届かない数にしている） */
export const MAX_DISTINCT = 20
/** まちがいを数える時間 */
export const WINDOW_MS = 15 * 60 * 1000
/** 止める時間 */
export const LOCK_MS = 15 * 60 * 1000
/** 覚えておく相手の数の上限（古いものから捨てる） */
export const MAX_CLIENTS = 5000

interface ClientState {
  /** 数えはじめた時刻 */
  since: number
  /** まちがったパスワードの指紋 */
  wrong: Set<string>
  /** 止めている期限（止めていなければ 0） */
  lockedUntil: number
  /** この相手から通ったことのあるパスワードの指紋と、最後に通った時刻 */
  good: Map<string, number>
}

/** 通ったことのあるパスワードを覚えておく時間（毎日使う端末なら、ずっと覚えている） */
const GOOD_TTL_MS = 7 * 24 * 60 * 60 * 1000

export interface LoginGuard {
  /** 止めているか。止めていれば、あと何ミリ秒か（止めていなければ 0）。fingerprint が「通ったことがある」なら 0 */
  blockedFor(client: string, fingerprint: string, now?: number): number
  /** まちがったパスワードが届いた。これで止めたなら true */
  noteWrong(client: string, fingerprint: string, now?: number): boolean
  /** 正しいパスワードで通った */
  noteGood(client: string, fingerprint: string, now?: number): void
  /** 覚えている相手の数（テスト用） */
  size(): number
}

export function createLoginGuard(limits: { maxDistinct?: number; windowMs?: number; lockMs?: number; maxClients?: number } = {}): LoginGuard {
  const maxDistinct = limits.maxDistinct ?? MAX_DISTINCT
  const windowMs = limits.windowMs ?? WINDOW_MS
  const lockMs = limits.lockMs ?? LOCK_MS
  const maxClients = limits.maxClients ?? MAX_CLIENTS
  const clients = new Map<string, ClientState>()

  /** 時間がたった分を片づけて、その相手の今の状態を返す（無ければ undefined） */
  function current(client: string, now: number): ClientState | undefined {
    const s = clients.get(client)
    if (!s) return undefined
    // 止める時間が終わった：数え直し
    if (s.lockedUntil && now >= s.lockedUntil) {
      s.lockedUntil = 0
      s.wrong.clear()
      s.since = now
    }
    // 数える時間が過ぎた：数え直し
    if (!s.lockedUntil && s.wrong.size > 0 && now - s.since >= windowMs) {
      s.wrong.clear()
      s.since = now
    }
    for (const [mark, at] of s.good) if (now - at >= GOOD_TTL_MS) s.good.delete(mark)
    if (!s.lockedUntil && s.wrong.size === 0 && s.good.size === 0) {
      clients.delete(client)
      return undefined
    }
    return s
  }

  function ensure(client: string, now: number): ClientState {
    const found = current(client, now)
    if (found) return found
    // いっぱいなら、古い相手から捨てる（Map は入れた順）
    while (clients.size >= maxClients) {
      const oldest = clients.keys().next().value
      if (oldest === undefined) break
      clients.delete(oldest)
    }
    const fresh: ClientState = { since: now, wrong: new Set(), lockedUntil: 0, good: new Map() }
    clients.set(client, fresh)
    return fresh
  }

  return {
    blockedFor(client, fingerprint, now = Date.now()) {
      const s = current(client, now)
      if (!s || !s.lockedUntil) return 0
      if (s.good.has(fingerprint)) return 0
      return s.lockedUntil - now
    },
    noteWrong(client, fingerprint, now = Date.now()) {
      const s = ensure(client, now)
      if (s.lockedUntil) return true
      if (s.wrong.size === 0) s.since = now
      s.wrong.add(fingerprint)
      if (s.wrong.size >= maxDistinct) {
        s.lockedUntil = now + lockMs
        return true
      }
      return false
    },
    noteGood(client, fingerprint, now = Date.now()) {
      const s = ensure(client, now)
      // 止めているあいだに初めて届いた正しいパスワードは、ここには来ない（proxy が先に断る）
      s.good.set(fingerprint, now)
    },
    size: () => clients.size,
  }
}

/** 見はりを使うか（止めるときは LOGIN_GUARD=off） */
export function loginGuardEnabled(): boolean {
  return (process.env.LOGIN_GUARD ?? '').trim().toLowerCase() !== 'off'
}
