/**
 * 受付の画面（/uketsuke）：予約システムの予約管理画面だけを出す
 *
 * 受付のパスワード（MARKETING_RECEPTION_PASSWORD）で開けるのは、この画面だけ（src/proxy.ts）。
 * 院内アプリ（src/app/(app)/）の外に置いているのは、院内アプリの枠（メニュー・カルテの同期）を通さないため。
 * 中身は components/clinic/ReceptionYoyaku.tsx。
 * 2026-12-08 院長「受付を新たに雇用するので、予約管理画面のみでカルテや他のサイトにはアクセスできないように」
 */
import type { Metadata } from 'next'
import ReceptionYoyaku from '@/components/clinic/ReceptionYoyaku'

export const metadata: Metadata = {
  title: '予約管理（受付）｜ゆうき整骨院',
  robots: { index: false, follow: false },
}

export default function UketsukePage() {
  return <ReceptionYoyaku />
}
