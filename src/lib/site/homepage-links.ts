/**
 * このアプリに残る公開ページ（競技復帰ドリル・プライバシーポリシー・予約の入口）から、
 * ホームページ（shimonoseki-yuuki.com）へ移したページへのリンク先
 *
 * 移したページは next.config.ts の TO_HOMEPAGE でホームページへ転送（308）しているが、
 * リンクが古い URL のままだと、押すたびに転送を1回はさみ、検索エンジンにも「このアプリの中のページ」として
 * たどらせることになる。そこで、リンクは初めからホームページの同じページへ向ける（2026-12-18。SEO の見直し）。
 *
 * 行き先は TO_HOMEPAGE と同じにする（npx tsx tools/test-homepage-links.mjs が比べる）。
 * ここに無い道（/drills・/privacy など、このアプリに残るページ）はそのまま返す。
 */
import { HOMEPAGE_URL } from './seo'

/** このアプリの古い道 → ホームページの道（next.config.ts の TO_HOMEPAGE と同じ行き先） */
export const MOVED_TO_HOMEPAGE: Readonly<Record<string, string>> = {
  '/': '/',
  '/first-visit': '/first-visit',
  '/price': '/price',
  '/access': '/access',
  '/faq': '/faq',
  '/blog': '/column',
  '/symptoms': '/symptoms',
  '/symptoms/acl': '/sym-acl',
  '/symptoms/meniscus': '/sym-meniscus',
  '/symptoms/knee-pain': '/sym-knee',
  '/symptoms/ankle-sprain': '/sym-ankle',
  '/symptoms/osgood': '/sym-osgood',
  '/symptoms/shin-splints': '/sym-shin',
  '/symptoms/severs': '/sym-severs',
  '/symptoms/muscle-strain': '/sym-strain',
  '/symptoms/baseball-elbow': '/sym-baseball',
  '/symptoms/baseball-shoulder': '/sym-baseball',
  '/symptoms/hip-pain': '/sym-hip',
  '/symptoms/lower-back': '/sym-back',
  '/symptoms/spondylolysis': '/sym-back',
  '/symptoms/wrist': '/sym-wrist',
}

/**
 * 公開ページのリンク先。ホームページへ移したページならホームページの URL、このアプリに残るページなら道のまま。
 * 症状のページで一覧に無いもの（/symptoms/◯◯）は、転送と同じくホームページの症状の一覧へ。
 */
export function siteHref(path: string): string {
  const moved = MOVED_TO_HOMEPAGE[path]
  if (moved) return `${HOMEPAGE_URL}${moved}`
  if (path.startsWith('/symptoms/')) return `${HOMEPAGE_URL}/symptoms`
  return path
}
