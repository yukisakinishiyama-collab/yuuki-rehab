import type { Metadata } from 'next'
import Header from '@/components/site/Header'
import Footer from '@/components/site/Footer'
import LineFloatButton from '@/components/site/LineFloatButton'
import JsonLd from '@/components/site/JsonLd'
import { CLINIC_DESCRIPTION, SITE_URL, medicalClinicJsonLd } from '@/lib/site/seo'

export const metadata: Metadata = {
  // 相対パスの OG/canonical を絶対URLへ解決する基準
  metadataBase: new URL(SITE_URL),
  title: {
    default: 'ゆうき整骨院（下関市彦島）｜スポーツのケガ・手術前後のリハビリの相談',
    template: '%s｜ゆうき整骨院',
  },
  description: CLINIC_DESCRIPTION,
  keywords: ['下関 整骨院', '下関 スポーツ障害', '下関 リハビリ', '下関 術後リハビリ', '下関 術前リハビリ', '下関 プレハビリテーション', 'ゆうき整骨院', '下関 ACL', '下関 オスグッド', '下関 股関節痛'],
  openGraph: {
    siteName: 'ゆうき整骨院',
    locale: 'ja_JP',
    type: 'website',
    // og:url はここで決めない（全ページが「このアプリのトップ」を名乗ってしまい、トップはホームページへ転送しているため。2026-12-18）
  },
  twitter: {
    card: 'summary_large_image',
    site: '@yuuki_seikotsu',
  },
  verification: {
    google: 'P8U9O0cyM1sx_kiQpAJzg5uiQ2tEB2Q1BqoxU_qSbA8',
  },
}

export default function WebsiteLayout({ children }: { children: React.ReactNode }) {
  return (
    <>
      {/* 医院の構造化データ（全公開ページ共通・検索/AIに院情報を明示） */}
      <JsonLd data={medicalClinicJsonLd()} />
      <Header />
      <main className="pt-16 md:pt-20">{children}</main>
      <Footer />
      <LineFloatButton />
    </>
  )
}
