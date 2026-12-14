import type { Vec2 } from './types'

/**
 * 指揮系統。
 *
 * プレイヤーは司令部（HQ）として全軍の方針を決め、各部隊はその方針を自分の
 * 状況に翻訳して自律的に動く。部隊ごとに個別の指令を与えれば、全軍方針より
 * そちらが優先される。
 *
 *   司令部指令（Doctrine） → 部隊指令（Directive） → 各艦・各編隊の行動
 *
 * ここには「何を命じられるか」の語彙だけを置き、実際の判断は ai.ts が持つ。
 */

/** 部隊に与える任務 */
export type Mission =
  /** 敵艦隊の撃滅。見つけ次第、距離を詰めて叩く */
  | 'assault'
  /** 目標海域への進出。道中の敵には応戦するが深追いしない */
  | 'advance'
  /** 索敵。海域を広く捜索して敵を見つける */
  | 'search'
  /** 海域確保。目標地点の周辺に居座り、入ってきた敵を排除する */
  | 'hold'
  /** 護衛。指定した部隊に随伴して守る */
  | 'escort'
  /** 防空。艦隊上空に直掩を張り、来襲する敵機を迎え撃つ */
  | 'airdefense'
  /** 対潜掃討。探知した潜水艦を狩る */
  | 'asw'
  /** 後退。戦域から離脱する */
  | 'withdraw'
  /** 手動指揮。AI は一切介入しない */
  | 'manual'

/** 交戦規定 */
export type Roe =
  /** 自由射撃。射程に入った敵は撃つ */
  | 'free'
  /** 慎重。定位置を大きく離れてまでは追わない */
  | 'careful'
  /** 交戦回避。こちらからは撃たない（対空・対潜の自衛は行う） */
  | 'hold'

export const MISSION_LABEL: Record<Mission, string> = {
  assault: '撃滅',
  advance: '進出',
  search: '索敵',
  hold: '海域確保',
  escort: '護衛',
  airdefense: '防空',
  asw: '対潜掃討',
  withdraw: '後退',
  manual: '手動指揮',
}

export const MISSION_DESC: Record<Mission, string> = {
  assault: '敵艦隊を捜索し、接敵したら距離を詰めて撃滅する',
  advance: '目標地点へ進出する。道中の敵には応戦するが深追いしない',
  search: '海域を広く捜索し、敵の所在を掴む',
  hold: '目標地点の周辺を確保し、入ってきた敵を排除する',
  escort: '指定した部隊に随伴し、その周囲を固める',
  airdefense: '艦隊上空に直掩を張り、来襲する敵機を迎え撃つ',
  asw: '探知した潜水艦を追い回して沈める',
  withdraw: '交戦を避けて後方へ下がる',
  manual: 'AI の判断を止め、こちらの命令だけで動かす',
}

export const ROE_LABEL: Record<Roe, string> = {
  free: '自由射撃',
  careful: '慎重',
  hold: '交戦回避',
}

export const ROE_DESC: Record<Roe, string> = {
  free: '射程に入った敵は撃つ。追撃も辞さない',
  careful: '隊列を崩してまで追わず、深入りを避ける',
  hold: 'こちらからは撃たない。対空・対潜の自衛だけを行う',
}

/** 司令部（全軍）に出せる方針 */
export const HQ_MISSIONS: Mission[] = ['assault', 'advance', 'search', 'hold', 'withdraw', 'manual']
/** 水上部隊に出せる任務 */
export const FLEET_MISSIONS: Mission[] = [
  'assault',
  'advance',
  'search',
  'hold',
  'escort',
  'asw',
  'withdraw',
  'manual',
]
/** 潜水戦隊に出せる任務 */
export const SUB_MISSIONS: Mission[] = ['assault', 'advance', 'hold', 'search', 'withdraw', 'manual']
/** 航空部隊に出せる任務 */
export const AIR_MISSIONS: Mission[] = ['assault', 'search', 'airdefense', 'escort', 'withdraw', 'manual']

/** 司令部指令。全軍の基本方針 */
export interface Doctrine {
  mission: Mission
  /** 作戦目標地点。null なら各部隊が自分で決める */
  objective: Vec2 | null
  roe: Roe
  /** 大破した艦を戦列から外して後退させる */
  retireDamaged: boolean
}

/**
 * 部隊指令。
 * 各項目は null で「全軍指令に従う」を意味する。
 */
export interface Directive {
  mission: Mission | null
  point: Vec2 | null
  roe: Roe | null
  /** 護衛任務のときの護衛対象（機動部隊 id） */
  escortId: number | null
}

export function defaultDoctrine(): Doctrine {
  return { mission: 'search', objective: null, roe: 'free', retireDamaged: true }
}

export function emptyDirective(): Directive {
  return { mission: null, point: null, roe: null, escortId: null }
}

/** 部隊が実際に従う任務 */
export function effectiveMission(d: Directive, hq: Doctrine): Mission {
  return d.mission ?? hq.mission
}

export function effectiveRoe(d: Directive, hq: Doctrine): Roe {
  return d.roe ?? hq.roe
}

/** 部隊が実際に目指す地点。部隊指令 → 全軍の作戦目標 の順に採る */
export function effectivePoint(d: Directive, hq: Doctrine): Vec2 | null {
  return d.point ?? hq.objective
}

/** 「撃滅／目標 4200,3100」のような一行表示 */
export function directiveSummary(d: Directive, hq: Doctrine): string {
  const m = MISSION_LABEL[effectiveMission(d, hq)]
  const own = d.mission ? m : `${m}（全軍）`
  const p = effectivePoint(d, hq)
  return p ? `${own} / 目標 ${Math.round(p.x)},${Math.round(p.y)}` : own
}
