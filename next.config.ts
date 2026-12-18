import type { NextConfig } from "next";

// 削除した画面の古いURL（ブックマーク・LINEの過去のメッセージなど）は、近い画面へ案内する
const REMOVED_TO_HOME = [
  '/patients/dashboard',
  '/cases',
  '/protocols',
  '/diseases',
  '/literature',
  '/illustrations',
  '/rom',
  '/gonio',
  '/sports',
  '/staff',
]

// 院のホームページ（検索に出す本来のサイト）。このアプリの公開ページと同じ内容のものは、ここへ移動させる
const HOMEPAGE = 'https://shimonoseki-yuuki.com'

// このアプリの公開ページ → ホームページの同じページ（検索で2つのサイトが重ならないように。2026-10-24 院長の判断）
// ネット予約の入口（/yoyaku-net）・LINE予約（/liff）・競技復帰ドリル（/drills。ホームページに同じページが無い）は残す
const TO_HOMEPAGE: Array<[string, string]> = [
  ['/', '/'],
  // ホームページに「はじめての方へ」ができた（2026-11-08）ので、同じページへ
  ['/first-visit', '/first-visit'],
  // AI 向けの院の案内（llms.txt）は、ホームページの1つだけにする（2026-12-10。このアプリの古い案内は消した）
  ['/llms.txt', '/llms.txt'],
  ['/price', '/price'],
  ['/access', '/access'],
  ['/faq', '/faq'],
  ['/blog', '/column'],
  // ブログの記事は、ホームページの同じ話題のページへ（一覧へまとめて送ると、Google が中身の無い転送とみて
  // 評価を引き継がないことがあるため。2026-12-18。SEO の見直し）。上から順に当てはめるので、:slug* より前に置く
  ['/blog/ankle-sprain-police', '/col-firstaid'],
  ['/blog/acl-return-to-sport', '/col-acl-return'],
  ['/blog/osgood-continue-sports', '/sym-osgood'],
  ['/blog/shin-splints-vs-stress-fracture', '/sym-shin'],
  ['/blog/return-to-sport-criteria', '/col-return'],
  // 同じ話題のページが無い記事（why-exercise-therapy）と、それ以外は、コラムの一覧へ
  ['/blog/:slug*', '/column'],
  ['/symptoms', '/symptoms'],
  ['/symptoms/acl', '/sym-acl'],
  ['/symptoms/meniscus', '/sym-meniscus'],
  ['/symptoms/knee-pain', '/sym-knee'],
  ['/symptoms/ankle-sprain', '/sym-ankle'],
  ['/symptoms/osgood', '/sym-osgood'],
  ['/symptoms/shin-splints', '/sym-shin'],
  ['/symptoms/severs', '/sym-severs'],
  ['/symptoms/muscle-strain', '/sym-strain'],
  ['/symptoms/baseball-elbow', '/sym-baseball'],
  ['/symptoms/baseball-shoulder', '/sym-baseball'],
  ['/symptoms/hip-pain', '/sym-hip'],
  ['/symptoms/lower-back', '/sym-back'],
  ['/symptoms/spondylolysis', '/sym-back'],
  ['/symptoms/wrist', '/sym-wrist'],
  ['/symptoms/:path*', '/symptoms'],
]

/**
 * 守りのための応答ヘッダー（2026-12-08 院長「セキュリティーレベルを上げて下さい」。DECISIONS.md）
 * - どの応答にも：ファイルの種類を勝手に読みかえさせない（nosniff）・ほかのサイトへ移るときに、開いていたアドレスの細かい所を渡さない
 * - 院内アプリ・受付の画面と API：ほかのサイトのページの中（枠＝iframe）に入れて出させない。
 *   見えない枠に院内アプリを重ねて、気づかないうちにボタンを押させる手口（クリックジャッキング）を防ぐ。
 *   院内アプリ自身の中の枠（'self'）は通す。ホームページ向けの公開ページ（/yoyaku-net・/liff など）には掛けない
 * パスワードの確かめ・受付の通り道などは src/proxy.ts
 */
const SECURITY_HEADERS = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
]
const NO_FRAMING_HEADERS = [
  { key: 'X-Frame-Options', value: 'SAMEORIGIN' },
  { key: 'Content-Security-Policy', value: "frame-ancestors 'self'" },
]
/** 院内アプリ・受付の画面（src/proxy.ts の matcher の画面と同じ） */
const CLINIC_PAGES = ['/dashboard', '/patients', '/yoyaku', '/marketing', '/uketsuke', '/login']

// restart trigger
const nextConfig: NextConfig = {
  env: {
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY ?? '',
  },
  // ffmpeg-static は実行ファイルの置き場所をそのまま使うため、まとめ（バンドル）に入れない
  serverExternalPackages: ['@anthropic-ai/sdk', 'ffmpeg-static'],
  // 投稿画像（Instagramストーリーの空き状況・テンプレート画像）を作るサーバーの処理に、日本語フォントを同梱する
  outputFileTracingIncludes: {
    // Google検索向けの投稿の画像に使う院の写真（assets/gbp-photos）も同梱する
    '/api/marketing/**': ['./assets/fonts/**/*', './assets/gbp-photos/**/*'],
    // AI動画（画像をつないだスライド動画）を組み立てる ffmpeg 本体
    '/api/marketing/videos/ai': ['./node_modules/ffmpeg-static/ffmpeg*'],
    '/api/marketing/jobs/run': ['./node_modules/ffmpeg-static/ffmpeg*'],
    // 宣伝の短い動画（YouTubeショート・TikTok）を院内アプリで見るとき（作りおきが無ければここで組み立てる）
    '/api/marketing/promo-video': ['./node_modules/ffmpeg-static/ffmpeg*'],
  },
  async headers() {
    return [
      // 患者さんにお見せする紹介の動画（public/intro）は、院内アプリの中で見せるもの。検索には出さない
      { source: '/intro/:path*', headers: [{ key: 'X-Robots-Tag', value: 'noindex, nofollow' }] },
      // 守りのための応答ヘッダー（上の SECURITY_HEADERS・NO_FRAMING_HEADERS）
      { source: '/:path*', headers: SECURITY_HEADERS },
      ...CLINIC_PAGES.flatMap((page) => [
        { source: page, headers: NO_FRAMING_HEADERS },
        { source: `${page}/:path*`, headers: NO_FRAMING_HEADERS },
      ]),
      { source: '/api/:path*', headers: NO_FRAMING_HEADERS },
    ]
  },
  async redirects() {
    return [
      ...REMOVED_TO_HOME.flatMap((source) => [
        { source, destination: '/dashboard', permanent: false },
        { source: `${source}/:path*`, destination: '/dashboard', permanent: false },
      ]),
      // 患者さん向けの画面（Web問診・カラダマップ・患者さん用ページ・動作解析の依頼）は、ホームページの「当院について」（初めての方への流れ）へ
      { source: '/monshin', destination: `${HOMEPAGE}/about`, permanent: false },
      { source: '/karada/:path*', destination: `${HOMEPAGE}/about`, permanent: false },
      { source: '/patient', destination: `${HOMEPAGE}/about`, permanent: false },
      { source: '/patient/:path*', destination: `${HOMEPAGE}/about`, permanent: false },
      { source: '/submit', destination: `${HOMEPAGE}/about`, permanent: false },
      ...TO_HOMEPAGE.map(([source, path]) => ({ source, destination: `${HOMEPAGE}${path}`, permanent: true })),
    ];
  },
};

export default nextConfig;
