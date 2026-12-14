/**
 * IP アドレスの決まり（受付のパスワードを、院のネットワークからだけ使えるようにするとき。純粋な関数）
 * （2026-12-08 院長「セキュリティーレベルを上げて下さい」）
 *
 * Vercel の環境変数 MARKETING_RECEPTION_ALLOWED_IPS に、院のインターネットの IP アドレスを入れると、
 * 受付のパスワードはその IP アドレスからだけ通る（自宅やスマホの回線からは、パスワードが合っていても開けない）。
 * 入れていなければ、どこからでも通る（今までどおり）。院長・スタッフのパスワードには掛けない。
 *
 * 書き方（カンマか空白で区切って、いくつでも）：
 *   203.0.113.5          … その IP アドレスだけ
 *   203.0.113.0/24       … IPv4 の範囲
 *   2001:db8:12:34:*     … 先頭がこの文字ではじまるもの（IPv6 は端末ごとに後ろが変わるので、前半だけを書く）
 * 院の IP アドレスは、院長のパスワードで受付の画面（/uketsuke）を開くと、いちばん下に出る。
 * 回線の契約によっては、ルーターの入れ直しなどで IP アドレスが変わる。変わったら入れ直す（変わるまでは受付の画面に、変わったあとの IP アドレスが出る）
 */

function ipv4ToInt(ip: string): number | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(ip)
  if (!m) return null
  const parts = m.slice(1).map(Number)
  if (parts.some((n) => n > 255)) return null
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>> 0
}

/** IPv4 を IPv6 の形で書いたもの（::ffff:203.0.113.5）は、IPv4 として比べる */
function normalizeIp(ip: string): string {
  const v = ip.trim().toLowerCase()
  return v.startsWith('::ffff:') && ipv4ToInt(v.slice(7)) !== null ? v.slice(7) : v
}

/** 1つの決まりに合うか */
export function ipMatches(ip: string, rule: string): boolean {
  const addr = normalizeIp(ip)
  const r = rule.trim().toLowerCase()
  if (!addr || !r) return false
  if (r.endsWith('*')) {
    const head = r.slice(0, -1)
    // 「*」だけ（＝どこからでも）は、決まりとして受けつけない（入れまちがいで、掛けたつもりが掛かっていないことを防ぐ）
    return head.length >= 2 && addr.startsWith(head)
  }
  const cidr = /^(.+)\/(\d{1,2})$/.exec(r)
  if (cidr) {
    const base = ipv4ToInt(cidr[1])
    const target = ipv4ToInt(addr)
    const bits = Number(cidr[2])
    if (base === null || target === null || bits < 8 || bits > 32) return false
    const mask = bits === 32 ? 0xffffffff : (~(0xffffffff >>> bits)) >>> 0
    return (base & mask) >>> 0 === (target & mask) >>> 0
  }
  return addr === normalizeIp(r)
}

/** 決まりの一覧（環境変数の文字）を読む */
export function parseIpRules(raw: string | undefined | null): string[] {
  return String(raw ?? '')
    .split(/[\s,、]+/)
    .map((s) => s.trim())
    .filter(Boolean)
}

/** 決まりが1つも無ければ、どこからでも通す。あれば、どれかに合うときだけ通す */
export function ipAllowed(ip: string, rules: string[]): boolean {
  if (rules.length === 0) return true
  return rules.some((rule) => ipMatches(ip, rule))
}
