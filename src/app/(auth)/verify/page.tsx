/**
 * 端末の確認（2段階認証）の画面（/verify）
 *
 * パスワード（proxy.ts の Basic 認証）は要るが、端末の印は要らない画面。
 * まだ確かめていない端末は、ここで院長の LINE に届く6けたのコードを入れる（lib/marketing/device-verify.ts）。
 * 院内アプリの枠（メニュー・カルテの同期）は通さない＝確かめる前の端末に、カルテを読む部品を動かさない。
 * 2026-12-09 院長「セキュリティーを無料で最高レベルまであげてください」「2段階認証でも良いです」
 */
import type { Metadata } from 'next'
import DeviceVerify from '@/components/clinic/DeviceVerify'

export const metadata: Metadata = {
  title: '端末の確認｜ゆうき整骨院 院内アプリ',
  robots: { index: false, follow: false },
}

export default function VerifyPage() {
  return (
    <div data-clinic-app className="contents">
      <DeviceVerify />
    </div>
  )
}
