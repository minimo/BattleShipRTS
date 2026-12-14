/** 陣営 */
export type Side = 'blue' | 'red'

/** 艦種 */
export type ShipClass = 'battleship' | 'cruiser' | 'destroyer' | 'carrier' | 'submarine'

/**
 * 艦型の識別子（'bb_super' など）。
 * 同じ艦種の中で性能とポイントの異なる「型」を表す。カタログは shiptypes.ts。
 */
export type ShipTypeId = string

/** 機種 */
export type PlaneClass = 'fighter' | 'patrol' | 'bomber'

export type UnitKind = ShipClass | PlaneClass

/** 攻撃手段 */
export type Weapon = 'gun' | 'torpedo' | 'bomb' | 'strafe' | 'depthcharge' | 'aa' | 'airattack'

/**
 * 損傷段階。HP 割合から導かれる表示上の区分で、性能には影響しない。
 * 健全 > 75% > 小破 > 50% > 中破 > 25% > 大破
 */
export type DamageState = 'intact' | 'light' | 'moderate' | 'heavy'

/** ユニットごとの戦果・被害の累計 */
export interface CombatRecord {
  /** 発砲・発射した回数（斉射・投弾・雷撃を1回と数える） */
  shots: number
  /** そのうち命中した回数 */
  hits: number
  /** 与えたダメージ量 */
  dealt: number
  /** 被弾した回数 */
  taken: number
  /** 受けたダメージ量 */
  suffered: number
  /** 撃沈した敵艦数 */
  sunk: number
  /** 撃墜した敵機数 */
  downed: number
}

export interface Vec2 {
  x: number
  y: number
}

/** 命令の種類 */
export type OrderType =
  | { type: 'idle' }
  | { type: 'move'; to: Vec2 }
  | { type: 'attack'; targetId: number }
  | { type: 'patrol'; center: Vec2; radius: number; phase: number }
  | { type: 'strike'; to: Vec2; homeId: number }
  | { type: 'rtb'; homeId: number }

/** 艦艇の性能諸元 */
export interface ShipSpec {
  kind: ShipClass
  label: string
  /** 表示名（戦艦／巡洋艦／駆逐艦／空母／潜水艦） */
  code: string
  hp: number
  /** 最大速度 (units/sec) */
  speed: number
  /** 全速時の旋回性能 (rad/sec)。speed との比が最小旋回半径になる */
  turnRate: number
  /** 描画時の全長 (world units) */
  length: number
  /** 対水上砲の射程 */
  gunRange: number
  /** 1斉射あたりのダメージ */
  gunDamage: number
  /** 斉射間隔 (sec) */
  gunReload: number
  /** 命中率の基準値 (射程0での命中率) */
  gunAccuracy: number
  /** 対空火力の射程 */
  aaRange: number
  /** 対空撃墜レート (機/sec、射程内1機あたり) */
  aaPower: number
  /** 魚雷 */
  torpedo?: { range: number; damage: number; reload: number; speed: number; salvo: number }
  /** 爆雷（対潜）。潜航中の潜水艦を叩ける唯一の水上兵装 */
  depthCharge?: { range: number; damage: number; reload: number }
  /** レーダー(水上)索敵距離 */
  radar: number
  /** ソナー(水中)索敵距離 */
  sonar: number
  /** 被発見しやすさ (1.0が標準、小さいほど見つかりにくい) */
  signature: number
  /** 搭載機数（空母のみ） */
  hangar?: number
  /** 建造/配備コスト（編成画面の目安） */
  crew: number
}

/**
 * 艦型。艦艇諸元に、編成画面で使う型名・配備ポイント・初期搭載機を足したもの。
 */
export interface ShipTypeSpec extends ShipSpec {
  id: ShipTypeId
  /** 型式名（大和型、陽炎型 …） */
  typeName: string
  /** 編成ポイント */
  cost: number
  /** カタログに出す一行説明 */
  note: string
  /** 空母の初期搭載機（無償で積まれている分） */
  initialAir?: Record<PlaneClass, number>
}

/** 航空機の性能諸元 */
export interface PlaneSpec {
  kind: PlaneClass
  label: string
  /** 表示名（戦闘機／哨戒機／爆撃機） */
  code: string
  hp: number
  speed: number
  turnRate: number
  length: number
  /** 燃料 = 飛行可能秒数 */
  fuel: number
  /** 対空戦闘力（対他機ダメージ/sec） */
  airAttack: number
  /** 対艦攻撃力（1回の投弾） */
  antiShip: number
  /** 投弾間隔 */
  reload: number
  /** 攻撃射程 */
  attackRange: number
  /** 索敵距離 */
  radar: number
  /** 1編隊の機数 */
  squadron: number
}
