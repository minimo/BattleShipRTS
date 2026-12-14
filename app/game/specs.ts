import type { DamageState, PlaneClass, PlaneSpec, ShipClass, ShipSpec, Weapon } from './types'

/** 攻撃手段の表示名 */
export const WEAPON_LABEL: Record<Weapon, string> = {
  gun: '主砲',
  torpedo: '雷撃',
  bomb: '爆撃',
  strafe: '機銃掃射',
  depthcharge: '爆雷',
  aa: '対空射撃',
  airattack: '空戦',
}

/** 機種ごとの対艦攻撃手段。戦闘機は機銃、哨戒機は対潜爆雷 */
export function planeWeapon(kind: PlaneClass): Weapon {
  return kind === 'bomber' ? 'bomb' : kind === 'patrol' ? 'depthcharge' : 'strafe'
}

/**
 * 被弾箇所。戦闘詳報らしい描写のための**表示専用**の抽選で、
 * ダメージ量にも艦の性能にも一切影響しない（区画ごとの耐久などは持たない）。
 */
const HIT_ZONES: Record<Weapon, string[]> = {
  gun: ['艦橋', '主砲塔', '甲板', '艦首', '艦尾', '舷側', '煙突'],
  torpedo: ['舷側', '機関室', '艦首', '艦尾', '弾薬庫'],
  bomb: ['甲板', '艦橋', '煙突', '機関室', '主砲塔'],
  strafe: ['甲板', '艦橋', '対空砲座'],
  depthcharge: ['圧力殻', '艦尾', '機関室', '司令塔'],
  aa: [],
  airattack: [],
}
/** 空母は飛行甲板まわりに当たる */
const CARRIER_ZONES: Partial<Record<Weapon, string[]>> = {
  gun: ['艦橋', '飛行甲板', '舷側', '艦尾', '煙突'],
  torpedo: ['舷側', '機関室', '艦尾', '艦首'],
  bomb: ['飛行甲板', '格納庫', '艦橋', '昇降機'],
  strafe: ['飛行甲板', '艦橋', '対空砲座'],
}
/** 潜水艦は艦種を問わず耐圧殻まわり */
const SUB_ZONES = ['圧力殻', '艦尾', '機関室', '司令塔']

/** 被弾箇所をひとつ選ぶ。航空機が目標なら箇所は出さない */
export function pickHitZone(weapon: Weapon, targetKind: ShipClass | PlaneClass): string | null {
  if (!isShipClass(targetKind)) return null
  const list =
    targetKind === 'submarine'
      ? SUB_ZONES
      : targetKind === 'carrier'
        ? (CARRIER_ZONES[weapon] ?? HIT_ZONES[weapon])
        : HIT_ZONES[weapon]
  if (!list || list.length === 0) return null
  return list[Math.floor(Math.random() * list.length)]!
}

/** 損傷段階の表示名 */
export const DAMAGE_LABEL: Record<DamageState, string> = {
  intact: '健全',
  light: '小破',
  moderate: '中破',
  heavy: '大破',
}

/** 損傷段階のしきい値（HP 割合の下限） */
export const DAMAGE_THRESHOLD = { light: 0.75, moderate: 0.5, heavy: 0.25 }

/** 悪化した順（サマリ表示の並びに使う） */
export const DAMAGE_ORDER: DamageState[] = ['heavy', 'moderate', 'light', 'intact']

/** HP 割合から損傷段階を求める。表示専用でダメージ計算には関与しない */
export function damageStateOf(hp: number, maxHp: number): DamageState {
  const r = maxHp > 0 ? hp / maxHp : 0
  if (r > DAMAGE_THRESHOLD.light) return 'intact'
  if (r > DAMAGE_THRESHOLD.moderate) return 'light'
  if (r > DAMAGE_THRESHOLD.heavy) return 'moderate'
  return 'heavy'
}

/**
 * 艦艇諸元。
 * 距離の単位は world unit（マップは 8000 x 6000）、時間は秒。
 * 実艦の比率感（戦艦は硬く遅く射程が長い / 駆逐は脆く速く雷撃が強い）を優先した抽象値。
 */
export const SHIP_SPECS: Record<ShipClass, ShipSpec> = {
  battleship: {
    kind: 'battleship',
    label: '戦艦',
    code: '戦艦',
    hp: 1000,
    speed: 24,
    turnRate: 0.22,
    length: 96,
    gunRange: 760,
    gunDamage: 130,
    gunReload: 6.5,
    gunAccuracy: 0.72,
    aaRange: 300,
    aaPower: 0.30,
    radar: 1500,
    sonar: 260,
    signature: 1.35,
    crew: 2500,
  },
  cruiser: {
    kind: 'cruiser',
    label: '巡洋艦',
    code: '巡洋艦',
    hp: 520,
    speed: 29,
    turnRate: 0.34,
    length: 72,
    gunRange: 540,
    gunDamage: 58,
    gunReload: 3.2,
    gunAccuracy: 0.74,
    aaRange: 340,
    aaPower: 0.34,
    torpedo: { range: 380, damage: 95, reload: 26, speed: 70, salvo: 3 },
    depthCharge: { range: 110, damage: 40, reload: 8 },
    radar: 1650,
    sonar: 380,
    signature: 1.0,
    crew: 900,
  },
  destroyer: {
    kind: 'destroyer',
    label: '駆逐艦',
    code: '駆逐艦',
    hp: 240,
    speed: 35,
    turnRate: 0.55,
    length: 52,
    gunRange: 380,
    gunDamage: 24,
    gunReload: 2.0,
    gunAccuracy: 0.70,
    aaRange: 300,
    aaPower: 0.26,
    torpedo: { range: 420, damage: 115, reload: 22, speed: 74, salvo: 4 },
    depthCharge: { range: 150, damage: 75, reload: 5 },
    radar: 1200,
    sonar: 900, // 対潜の要
    signature: 0.72,
    crew: 300,
  },
  carrier: {
    kind: 'carrier',
    label: '空母',
    code: '空母',
    hp: 620,
    speed: 28,
    turnRate: 0.20,
    length: 104,
    gunRange: 0, // 自衛用の対空のみ
    gunDamage: 0,
    gunReload: 99,
    gunAccuracy: 0,
    aaRange: 360,
    aaPower: 0.40,
    radar: 1900,
    sonar: 240,
    signature: 1.4,
    hangar: 48,
    crew: 2000,
  },
  submarine: {
    kind: 'submarine',
    label: '潜水艦',
    code: '潜水艦',
    hp: 150,
    speed: 20, // 浮上時。潜航中は SUB_SUBMERGED_SPEED_MUL 倍
    turnRate: 0.30,
    length: 46,
    gunRange: 0,
    gunDamage: 0,
    gunReload: 99,
    gunAccuracy: 0,
    aaRange: 0,
    aaPower: 0,
    torpedo: { range: 400, damage: 150, reload: 34, speed: 66, salvo: 3 },
    radar: 520,
    sonar: 700,
    signature: 0.55,
    crew: 60,
  },
}

/** 潜航中の速度倍率 */
export const SUB_SUBMERGED_SPEED_MUL = 0.55
/** 潜航中の被探知しやすさ倍率（レーダーからは見えず、ソナーのみ） */
export const SUB_SUBMERGED_SIGNATURE_MUL = 0.5

/** 航空機諸元 */
export const PLANE_SPECS: Record<PlaneClass, PlaneSpec> = {
  fighter: {
    kind: 'fighter',
    label: '戦闘機',
    code: '戦闘機',
    hp: 26,
    speed: 210,
    turnRate: 2.2,
    length: 18,
    fuel: 190,
    airAttack: 13,
    antiShip: 6,
    reload: 2.5,
    attackRange: 70,
    radar: 420,
    squadron: 6,
  },
  patrol: {
    kind: 'patrol',
    label: '哨戒機',
    code: '哨戒機',
    hp: 20,
    speed: 140,
    turnRate: 1.1,
    length: 22,
    fuel: 420, // 長時間の索敵が身上
    airAttack: 1.5,
    antiShip: 14, // 対潜爆雷程度
    reload: 8,
    attackRange: 90,
    radar: 1250, // 索敵の目
    squadron: 2,
  },
  bomber: {
    kind: 'bomber',
    label: '爆撃機',
    code: '爆撃機',
    hp: 34,
    speed: 165,
    turnRate: 1.3,
    length: 24,
    fuel: 230,
    airAttack: 3,
    antiShip: 62,
    reload: 6,
    attackRange: 110,
    radar: 520,
    squadron: 6,
  },
}

export const ALL_SHIP_CLASSES: ShipClass[] = [
  'battleship',
  'cruiser',
  'destroyer',
  'carrier',
  'submarine',
]
export const ALL_PLANE_CLASSES: PlaneClass[] = ['fighter', 'patrol', 'bomber']

export function isShipClass(k: string): k is ShipClass {
  return (ALL_SHIP_CLASSES as string[]).includes(k)
}
export function isPlaneClass(k: string): k is PlaneClass {
  return (ALL_PLANE_CLASSES as string[]).includes(k)
}
