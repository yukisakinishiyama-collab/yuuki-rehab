# 自動投稿パイプライン（AI下書き → 1タップ承認 → 自動投稿）

画面: `/marketing/autopilot`（マーケティングハブの「自動投稿」）

## 1週間の流れ

| いつ | だれ | なにが起きるか |
|---|---|---|
| 日曜 18時ごろ | 自動 | 翌週分の投稿案（既定3本：症状の解説・予防・院のご案内）をAIが作成。表現チェック（医療広告・柔整の広告ルール）を通す。週のはじめの「今週の空き状況」（Google）は予約システムの空き枠から定型文で作る |
| 同時 | 自動 | 院長のLINEに「投稿案ができました」＋［内容を確認する］［このまま全部承認］ |
| 日曜〜 | 院長 | 画面で読んで「承認」（1本ずつ／まとめて）。直す・作り直す・見送る・媒体を外すもできる |
| 投稿の前日 | 自動 | 承認していない案があれば1回だけリマインド |
| 予定の時刻 | 自動 | 承認済みだけ投稿。**承認していない案は投稿されず「期限切れ」になる** |
| 予定の時刻 | 院長 | Instagram未連携・Google（API承認待ち）の間は、本文がLINEに届く → コピーして貼る → ［投稿した］を押す |

- 承認は院長（管理者）だけ。スタッフは文章の修正・作り直しまで。
- LINEのボタン（全部承認・投稿した）は、送り主が院長本人（`RESERVATION_NOTIFY_LINE_USER_ID`）のときだけ動く。
- 公式LINEの一斉配信は自動投稿の対象外（友だち281人で無料枠200通を超え、取り消せないため）。
- 患者さんの情報はAIに送らない。テーマはテーマ集（`src/lib/marketing/theme-library.ts`）と院長メモだけ。

## 計測（どの投稿から予約が入ったか）

投稿のリンクはすべて計測リンク `/api/marketing/go?d=reserve&source=…&campaign=…`。
予約システムが「流入元」列に記録し、「効果測定」画面に流入元別・投稿別の予約数が出る。

院長が一度だけ設定するリンク:

| 場所 | 設定するURL |
|---|---|
| Instagramのプロフィールのリンク | `https://yuuki-rehab.vercel.app/api/marketing/go?d=reserve&source=instagram&campaign=profile` |
| Googleビジネスプロフィールの「予約」リンク | `https://yuuki-rehab.vercel.app/api/marketing/go?d=reserve&source=google_profile&campaign=booking_button` |
| チラシ・院内ポスターのQR | `https://yuuki-rehab.vercel.app/api/marketing/go?d=reserve&source=flyer&campaign=qr` |

公式LINE（リッチメニュー）からの予約は自動で「line」になる。

## 動かすための設定（Vercel の環境変数）

| 変数 | 用途 | 状態 |
|---|---|---|
| `ANTHROPIC_API_KEY` | AI下書き | 既存 |
| `LINE_CHANNEL_ACCESS_TOKEN` / `RESERVATION_NOTIFY_LINE_USER_ID` | 院長へのLINE | 既存 |
| `CRON_SECRET`（＝GitHubの `MARKETING_CRON_SECRET`） | 定期実行の保護 | 既存 |
| `RESERVATION_NOTIFY_SECRET` | 予約システムから集計値を受け取る署名（GASの `PATIENT_NOTIFY_SECRET` と同じ値） | 既存 |
| `INSTAGRAM_APP_ID` / `INSTAGRAM_APP_SECRET`（＋ハブの「Instagramとつなぐ」） | Instagram自動投稿 | 設定中（`INSTAGRAM-SETUP.md`。`INSTAGRAM_USER_ID` は設定済み） |
| `GBP_CLIENT_ID` / `GBP_CLIENT_SECRET` / `GBP_REFRESH_TOKEN` / `GBP_LOCATION_NAME` | Google投稿の自動化 | API申請の承認後（`GOOGLE-BUSINESS-SETUP.md`） |

定期実行（どれも無料の範囲。2026-12-09 に15分ごとの実行を足した。DECISIONS.md）:

- Vercel のスケジュール（`vercel.json` の `schedules`）… `jobs/run/due`（時刻のきた投稿だけを出す、軽い実行）を日本時間 6:00〜22:45 に15分ごと。始まりは15分までずれる（Hobby の決まり）。1か月に動かせるのは 5,000 回まで（いまは約2,100回）
- Vercel Cron（`vercel.json` の `crons`）… `jobs/run`（見回り＝投稿に加えて、予定づくり・前日のお知らせ・見張りなど全部）を日本時間 6〜21時に1時間ごと（Hobbyは1本のcronが1日1回までなので、時刻ごとに1本ずつ並べている。各回は±59分の幅で動く）。`autopilot/run` は日曜18時半・毎日12時・月曜8時
- GitHub Actions（`.github/workflows/marketing-jobs.yml`）… 15分ごとの指定だが、実際は1日2回ほどしか動かない（補助）
- 投稿は予定時刻からおおむね30分以内に出る（15分ごとの実行が止まっているときは、見回りが出すので1時間ほど。動いているかは「投稿の予定と結果」の画面の上に出る）
- 実行が重なっても、同じ投稿を出すのは片方だけ（`jobs-store-server.ts` の `claimJob`）

## LINEの通数の目安（無料プラン 月200通）

- 投稿案のお知らせ 週1通＋リマインド 最大1通
- 手動投稿のお知らせ 1本につき1通（Google と Instagram の本文をまとめて1通）。Instagram・Google が自動化されると0通
- ボタンを押したときの返事は無料（返信は通数に数えない）

## 予約システム（GAS）側 v3.2

- 予約シートの最後に「流入元」列（`instagram:ap20261026-1` のように計測名つき）
- 院へのメールに「流入元」、管理画面の予約カードに「経由：Instagram」などの印
- 集計API `?api=hubstats`（署名つき・個人情報なし：受付日・予約日・流入元・初診/再診・状態・8日分の空き枠数）
- 試験: `TZ=Asia/Tokyo node tests/test-source.mjs`

## 試験

- 計画ロジック: `node tools/marketing/test-autopilot-planner.mjs`

## キャンセルが出たら、ストーリーですぐ知らせる（2026-11-02 追加）

- きっかけ：予約システム（GAS）がキャンセルのたびに送る通知（`/api/marketing/reservation-notify` の `kind: 'cancel'`）
- 設定：自動投稿 → 設定「キャンセルが出たら、ストーリーですぐ知らせる」（院長のみ・既定はオフ）。オンにしたことを毎回の承認の代わりにする
- 出すもの：その日の空き状況の定型の画像（見出し「キャンセルが出ました」、ひとこと「本日 15:00 に空きが出ました」）。患者さんの情報は使わない
- 出さないとき：当日（または翌日）以外の枠／枠まで設定の分数を切った／1日の上限／出す直前に取り直した空きでその枠が埋まっていた
- 出してよい時間帯の外のキャンセルは、時間帯のはじめに出す（投稿ジョブ。15分ごとの定期実行で出る）
- 同じ枠は1回だけ（投稿ジョブの idempotencyKey `cancel-story:<日時>`）。出した・出さなかったは院長のLINEへ
- 本体：`src/lib/marketing/cancel-story-server.ts`、1件の実行は `src/lib/marketing/job-runner.ts`
