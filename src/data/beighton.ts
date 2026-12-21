// ──────────────────────────────────────────────
// 全身関節弛緩性（Beighton score。2026-12-21 院長の依頼「Beighton Score をアプリの身体所見に組み込んで」）
//
// 大事な決まり
// - 9点の採点（右・左の小指・親指・肘・膝で8点＋前屈で1点）。項目の key はカルテの保存値（types/patient.ts の BeightonItemKey）。変えない
// - 区切りの点数（大人 5・子ども 6）は Juul-Kristensen 2017 の抄録に書いてあった勧め。点数だけで決めつけない（Malek 2021）
// - sources の found は、PubMed で実際に読んだ範囲（checked＝全文／抄録）に書いてあったことだけ
// - 文献で確かめられなかったことは BEIGHTON_UNVERIFIED に書く（院長が確かめて決める）
// - 「診断」「陽性＝病気」と受け取れる言い方はしない（全身関節弛緩性の目安。ほかの所見と合わせて見る）
// 直したら `npx tsx tools/test-beighton.mjs`
// ──────────────────────────────────────────────
import type { BeightonItemKey } from '@/types/patient'
import type { ProgramSource } from '@/data/return-programs'

/** 文献を確かめた日 */
export const BEIGHTON_CHECKED_ON = '2026-12-21'

export interface BeightonManeuver {
  key: 'pinky' | 'thumb' | 'elbow' | 'knee' | 'trunk'
  /** 表の見出し（短く） */
  short: string
  /** 何ができたら1点か */
  label: string
  /** やり方のひとこと */
  how: string
  /** 右・左（前屈は1つ） */
  items: BeightonItemKey[]
}

export const BEIGHTON_MANEUVERS: BeightonManeuver[] = [
  {
    key: 'pinky',
    short: '小指',
    label: '小指の付け根（MP関節）を手の甲の側へ反らせて、90°をこえる',
    how: '前腕と手のひらを台にのせ、小指だけを手の甲の側へ反らせる',
    items: ['pinky_r', 'pinky_l'],
  },
  {
    key: 'thumb',
    short: '親指',
    label: '親指を手首の側へ倒して、前腕の手のひら側につく',
    how: '手首を曲げた位置で、親指を前腕の方へ押す',
    items: ['thumb_r', 'thumb_l'],
  },
  {
    key: 'elbow',
    short: '肘',
    label: '肘が 10° をこえて反る（過伸展）',
    how: '腕を伸ばしたときの反りを、角度計で測ると確か',
    items: ['elbow_r', 'elbow_l'],
  },
  {
    key: 'knee',
    short: '膝',
    label: '膝が 10° をこえて反る（過伸展）',
    how: '立った姿勢か、あお向けで膝を伸ばしたときの反りを、角度計で測ると確か',
    items: ['knee_r', 'knee_l'],
  },
  {
    key: 'trunk',
    short: '前屈',
    label: '膝を伸ばしたまま前屈して、両方の手のひらが床にぺったりつく',
    how: '立って膝を伸ばしたまま、前へかがむ',
    items: ['trunk'],
  },
]

/** 9か所の名前（記録の一覧・まとめの文に使う） */
export const BEIGHTON_ITEM_LABELS: Record<BeightonItemKey, string> = {
  pinky_r: '右小指',
  pinky_l: '左小指',
  thumb_r: '右親指',
  thumb_l: '左親指',
  elbow_r: '右肘',
  elbow_l: '左肘',
  knee_r: '右膝',
  knee_l: '左膝',
  trunk: '前屈',
}

/** 並べる順（右小指 → … → 前屈） */
export const BEIGHTON_ITEM_KEYS: BeightonItemKey[] = BEIGHTON_MANEUVERS.flatMap((m) => m.items)

/**
 * 全身関節弛緩性とみる目安の点数（この点数以上）。Juul-Kristensen 2017 の抄録の勧め：
 * 大人は 9点中5点、子どもは 9点中6点以上
 */
export const BEIGHTON_CUTOFF = { adult: 5, child: 6 } as const

/** 大人として扱う年齢（測った日の満年齢がこれ以上なら大人）。文献に境目の年齢は無く、当院で決めた区切り */
export const BEIGHTON_ADULT_AGE = 18

/** 画面に出す見方の注意（文献に書いてあったことから） */
export const BEIGHTON_NOTES: string[] = [
  '全身関節弛緩性の目安です。点数だけで判断せず、症状・ほかの関節（肩・足首など）・これまでの経過と合わせて見ます。目安に届かなくても、弛緩性が無いとは決めません。',
  '自分で動かすか・こちらが動かすかは、もとの方法に決まりがありません。同じ方を測り直すときは、同じやり方でそろえます。',
  '前屈は、もも裏の硬さや練習で変わります。年齢とともに点数は下がります。',
]

/** 文献で確かめられなかったこと（院長が確かめて決める） */
export const BEIGHTON_UNVERIFIED: string[] = [
  'もとの論文（Beighton ほか 1973・Ann Rheum Dis・PMID 4751776）は、PubMed に抄録も全文も無く読めていない。9か所の中身は Malek 2021（全文）に書かれた範囲で確かめた。',
  '肘・膝の「10°をこえる」は、読んだ範囲に数字が無かった（広く使われている決まりとして入れた）。',
  '子どもと大人の境目の年齢は、読んだ抄録に無かった。当院では、測った日に18歳未満を子どもとして扱う。',
  '大人の区切り 5点は「過去の状態の聞き取りも含めて」とされている。この画面は、いま測った点数だけで比べる。',
]

export const BEIGHTON_SOURCES: ProgramSource[] = [
  {
    label: 'Juul-Kristensen ほか（2017）Am J Med Genet C',
    pmid: '28306223',
    doi: '10.1002/ajmg.c.31540',
    checked: 'abstract',
    found:
      '全身関節弛緩性を分ける方法の系統的レビュー。いちばん使われているのは Beighton score。信頼性の根拠は「限られている〜一致しない」で、妥当性はさらに研究が要る。臨床では、大人は 9点中5点（過去の状態の聞き取りも含めて）、子どもは 9点中6点以上を区切りにすることを勧める。',
  },
  {
    label: 'Malek ほか（2021）Rheumatol Int',
    pmid: '33738549',
    doi: '10.1007/s00296-021-04832-4',
    checked: 'fulltext',
    found:
      '9点で採点する全身関節弛緩性の標準の測り方で、もとは多くの人を調べるための道具。小指の90°をこえる反り・親指を前腕につける・肘と膝の過伸展・膝を伸ばした前屈。大人では4点以上がよく使われるが、その根拠は見つからないとする。採点に入らない肩・足首などの弛緩性とはあまり関係しないという研究が多い。前屈は、もも裏の硬さや練習で変わる。年齢とともに下がる。Beighton だけで全身の弛緩性を「無い」と決めない。',
  },
  {
    label: 'Bockhorn ほか（2021）Orthop J Sports Med',
    pmid: '33786328',
    doi: '10.1177/2325967120968099',
    checked: 'fulltext',
    found:
      '検者間・検者内の信頼性の系統的レビュー（24研究）。経験のちがう検者でも、信頼性は「かなり良い〜とても良い」。もとの方法には詳しいやり方も区切りの点数も無く、自分で動かすか・こちらが動かすかも決まっていない。',
  },
  {
    label: 'Smits-Engelsman ほか（2011）J Pediatr',
    pmid: '20850761',
    doi: '10.1016/j.jpeds.2010.07.021',
    checked: 'abstract',
    found:
      '6〜12歳の551人。角度計を使った Beighton score は、学童の全身の関節の動きの大きさを測る方法として妥当。35%をこえる子が5点をこえた。関節の痛みがあるかどうかは、点数と関係しなかった。',
  },
]
