import type { MetadataRoute } from 'next'

const BASE_URL = process.env.NEXT_PUBLIC_BASE_URL ?? 'https://yuuki-rehab.vercel.app'

// 院内アプリ（予約・カルテ・経営・集客）と管理系は検索・AIクロールの対象外
// （以前の動作解析・プロトコルなどの機能は削除済み。古いURLも念のため除外しておく）
const DISALLOW = [
  // API（計測リンク /api/marketing/go を含む）はクロールしない。ホームページの全ページに計測リンクがあり、
  // クローラーがたどるたびに予約ボタンの「クリック」として数えられていたため（2026-11）
  '/api/',
  '/dashboard/',
  // 患者さんにお見せする紹介の動画（院内アプリの中で見せるもの）
  '/intro/',
  '/patients/',
  '/yoyaku/',
  // 受付の画面（予約管理だけ）
  '/uketsuke',
  // 端末の確認（2段階認証）の画面
  '/verify',
  '/marketing/',
  '/login',
  '/liff/',
  '/cases/',
  '/protocols/',
  '/rom/',
  '/staff/',
]

// 生成AI検索（GEO）向けに、主要なAIクローラーを明示的に歓迎する。
// 公開ページはクロール可・内部アプリは除外、という方針を各ボットに明示。
const AI_BOTS = [
  'GPTBot', // OpenAI（ChatGPT学習・検索）
  'OAI-SearchBot', // OpenAI 検索
  'ChatGPT-User', // ChatGPT ブラウジング
  'ClaudeBot', // Anthropic
  'anthropic-ai',
  'Claude-Web',
  'PerplexityBot', // Perplexity
  'Perplexity-User',
  'Google-Extended', // Google Gemini / AI Overview
  'Applebot-Extended', // Apple Intelligence
  'CCBot', // Common Crawl（多くのLLMの学習元）
  'Bytespider',
  'meta-externalagent', // Meta AI
]

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      // 一般の検索エンジン
      {
        userAgent: '*',
        allow: '/',
        disallow: DISALLOW,
      },
      // AIクローラー（公開ページは歓迎・内部アプリは除外）
      {
        userAgent: AI_BOTS,
        allow: '/',
        disallow: DISALLOW,
      },
    ],
    sitemap: `${BASE_URL}/sitemap.xml`,
    host: BASE_URL,
  }
}
