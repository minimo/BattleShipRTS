import { ALL_PLANE_CLASSES, PLANE_SPECS } from './specs'
import { PLANE_COST, SHIP_TYPES, initialHangar, resolveShipType } from './shiptypes'
import type { PlaneClass, ShipClass, ShipTypeId } from './types'

/**
 * 出撃前の編成計画。
 * 初期設定画面はこの計画を組み立て、scenario.ts が実際の艦隊へ変換する。
 */

/** 作戦開始時に割り当てられる配備ポイント */
export const START_POINTS = 3000

/** 部隊の種別。潜水戦隊は陣形を組まず、単独で潜航して展開する */
export type ForceType = 'task' | 'sub'

/**
 * 出撃前に編成しておく航空隊。
 * 母艦の格納庫から機体を引き当てて、作戦開始時点で甲板待機の状態になる。
 */
export interface PlannedWing {
  uid: number
  name: string
  planes: Record<PlaneClass, number>
}

export interface PlannedShip {
  uid: number
  type: ShipTypeId
  /** 初期搭載に上乗せして購入した艦載機（空母のみ） */
  extraAir: Record<PlaneClass, number>
  /** 編成済みの航空隊（空母のみ） */
  wings: PlannedWing[]
}

export interface PlannedForce {
  uid: number
  type: ForceType
  name: string
  ships: PlannedShip[]
}

export interface FleetPlan {
  forces: PlannedForce[]
}

let uidSeq = 1
export function nextUid() {
  return uidSeq++
}

export function emptyAir(): Record<PlaneClass, number> {
  return { fighter: 0, patrol: 0, bomber: 0 }
}

export function makeShip(type: ShipTypeId): PlannedShip {
  return { uid: nextUid(), type, extraAir: emptyAir(), wings: [] }
}

export function makeForce(type: ForceType, name: string, types: ShipTypeId[] = []): PlannedForce {
  return { uid: nextUid(), type, name, ships: types.map(makeShip) }
}

// ---------------------------------------------------------------- 集計

/** 追加購入した艦載機のポイント */
export function airCost(ship: PlannedShip): number {
  return ALL_PLANE_CLASSES.reduce((s, k) => s + ship.extraAir[k] * PLANE_COST[k], 0)
}

/** 艦体 + 追加艦載機のポイント */
export function shipCost(ship: PlannedShip): number {
  return resolveShipType(ship.type).cost + airCost(ship)
}

export function planCost(plan: FleetPlan): number {
  return plan.forces.reduce((s, f) => s + f.ships.reduce((t, sh) => t + shipCost(sh), 0), 0)
}

export function planShips(plan: FleetPlan): PlannedShip[] {
  return plan.forces.flatMap((f) => f.ships)
}

/** 計画上の空母（初期設定画面の航空部隊タブで使う） */
export function planCarriers(plan: FleetPlan): { force: PlannedForce; ship: PlannedShip }[] {
  const out: { force: PlannedForce; ship: PlannedShip }[] = []
  for (const f of plan.forces) {
    for (const sh of f.ships) {
      if (resolveShipType(sh.type).kind === 'carrier') out.push({ force: f, ship: sh })
    }
  }
  return out
}

/** 出撃時に空母が積んでいる機数（初期搭載 + 追加購入） */
export function hangarOf(ship: PlannedShip): Record<PlaneClass, number> {
  const base = initialHangar(resolveShipType(ship.type))
  for (const k of ALL_PLANE_CLASSES) base[k] += ship.extraAir[k]
  return base
}

export function hangarTotal(ship: PlannedShip): number {
  const h = hangarOf(ship)
  return ALL_PLANE_CLASSES.reduce((s, k) => s + h[k], 0)
}

/** 格納庫の定員 */
export function hangarCapacity(ship: PlannedShip): number {
  return resolveShipType(ship.type).hangar ?? 0
}

// ---------------------------------------------------------------- 航空隊

/** 編成済み航空隊が押さえている機数 */
export function wingUsage(ship: PlannedShip): Record<PlaneClass, number> {
  const c = emptyAir()
  for (const w of ship.wings) {
    for (const k of ALL_PLANE_CLASSES) c[k] += w.planes[k]
  }
  return c
}

/** まだどの航空隊にも割り当てていない機数 */
export function hangarFree(ship: PlannedShip): Record<PlaneClass, number> {
  const h = hangarOf(ship)
  const used = wingUsage(ship)
  const free = emptyAir()
  for (const k of ALL_PLANE_CLASSES) free[k] = Math.max(0, h[k] - used[k])
  return free
}

export function wingTotal(w: PlannedWing): number {
  return ALL_PLANE_CLASSES.reduce((s, k) => s + w.planes[k], 0)
}

/** 「戦闘機x3 爆撃機x6」形式の内訳 */
export function wingSummary(w: PlannedWing): string {
  return ALL_PLANE_CLASSES.filter((k) => w.planes[k] > 0)
    .map((k) => `${PLANE_SPECS[k].code}x${w.planes[k]}`)
    .join(' ')
}

/** 計画全体の航空隊数（名前の連番に使う） */
export function planWingCount(plan: FleetPlan): number {
  return planShips(plan).reduce((s, sh) => s + sh.wings.length, 0)
}

/** 出撃時に何個の編隊へ分かれるか（1編隊の定数を超えた分は分割される） */
export function wingSquadrons(w: PlannedWing): number {
  return ALL_PLANE_CLASSES.reduce((s, k) => s + Math.ceil(w.planes[k] / PLANE_SPECS[k].squadron), 0)
}

/** 艦種ごとの隻数 */
export function classCounts(plan: FleetPlan): Record<ShipClass, number> {
  const c: Record<ShipClass, number> = { battleship: 0, carrier: 0, cruiser: 0, destroyer: 0, submarine: 0 }
  for (const sh of planShips(plan)) c[resolveShipType(sh.type).kind]++
  return c
}

// ---------------------------------------------------------------- 既定の編成

/** 何も触らずに開始したときの標準編成（従来のシナリオ相当） */
export function defaultPlan(): FleetPlan {
  return {
    forces: [
      makeForce('task', '第1機動部隊', ['cv_fleet', 'ca_heavy', 'dd_standard', 'dd_standard', 'dd_standard']),
      makeForce('task', '第2打撃部隊', ['bb_standard', 'ca_heavy', 'dd_standard', 'dd_standard']),
      makeForce('sub', '第1潜水戦隊', ['ss_standard', 'ss_standard']),
    ],
  }
}

export function emptyPlan(): FleetPlan {
  return { forces: [makeForce('task', '第1機動部隊')] }
}

// ---------------------------------------------------------------- 自動編成

/** ポイントの許す限り艦を積む。買えなければ false */
function tryBuy(force: PlannedForce, type: ShipTypeId, left: { p: number }): boolean {
  const cost = SHIP_TYPES[type]?.cost ?? Infinity
  if (cost > left.p) return false
  force.ships.push(makeShip(type))
  left.p -= cost
  return true
}

/** 与えられたポイントで一通り筋の通った艦隊を組む（「おまかせ編成」ボタン） */
export function autoPlan(points: number): FleetPlan {
  const left = { p: points }
  const forces: PlannedForce[] = []

  const carrierGroup = makeForce('task', '第1機動部隊')
  // 機動部隊：空母を中心に、防空重視の護衛を付ける
  if (!tryBuy(carrierGroup, 'cv_fleet', left)) tryBuy(carrierGroup, 'cvl_light', left)
  if (points >= 1900) tryBuy(carrierGroup, 'cvl_light', left)
  tryBuy(carrierGroup, 'cl_aa', left)
  tryBuy(carrierGroup, 'dd_aa', left)
  tryBuy(carrierGroup, 'dd_standard', left)
  tryBuy(carrierGroup, 'dd_standard', left)
  if (carrierGroup.ships.length) forces.push(carrierGroup)

  const surface = makeForce('task', '第2打撃部隊')
  // 潜水戦隊のぶんを残せるときだけ超弩級戦艦に手を出す
  if (left.p >= 950) tryBuy(surface, 'bb_super', left)
  else if (!tryBuy(surface, 'bb_standard', left)) tryBuy(surface, 'bb_fast', left)
  tryBuy(surface, 'ca_heavy', left)
  tryBuy(surface, 'cl_light', left)
  tryBuy(surface, 'dd_standard', left)
  tryBuy(surface, 'dd_standard', left)
  if (surface.ships.length) forces.push(surface)

  const subs = makeForce('sub', '第1潜水戦隊')
  tryBuy(subs, 'ss_standard', left)
  tryBuy(subs, 'ss_standard', left)
  if (subs.ships.length) forces.push(subs)

  const plan: FleetPlan = { forces }
  // 艦載機のぶんを残して増援を買い、格納庫を埋める
  reinforce(plan, left, Math.round(points * 0.1))
  spendOnAircraft(plan, left)
  // 格納庫が満杯で余ったぶんは、もう一度増援に回して使い切る
  reinforce(plan, left, 0)
  spendOnAircraft(plan, left)
  return plan
}

/** 増援を積む順序。空母部隊 → 水上部隊 → 潜水戦隊 を巡回する */
const REINFORCEMENTS: { type: ShipTypeId; group: number }[] = [
  { type: 'dd_standard', group: 0 },
  { type: 'ca_heavy', group: 1 },
  { type: 'ss_standard', group: 2 },
  { type: 'dd_aa', group: 0 },
  { type: 'cl_light', group: 1 },
  { type: 'cvl_light', group: 0 },
  { type: 'bb_fast', group: 1 },
  { type: 'de_escort', group: 0 },
  { type: 'dd_torpedo', group: 1 },
]

/** 1個の部隊に入れる上限。これを超えたら同種の部隊を新設する */
const FORCE_LIMIT = 8

/**
 * 残ポイントで増援を買い足す。
 * 部隊が定数に達したら新しい部隊を起こすので、ポイントが多いほど艦隊の数が増える。
 */
function reinforce(plan: FleetPlan, left: { p: number }, reserve: number) {
  const kindOf = (group: number): ForceType => (group === 2 ? 'sub' : 'task')
  const nameOf = (group: number, n: number) =>
    group === 2 ? `第${n}潜水戦隊` : group === 0 ? `第${n}機動部隊` : `第${n}打撃部隊`

  /** 巡回対象の部隊。満杯なら同種の部隊を新しく起こす */
  const targetFor = (group: number): PlannedForce => {
    const type = kindOf(group)
    const same = plan.forces.filter((f) => f.type === type)
    // 空母部隊向けの艦は先頭の部隊から、水上打撃向けの艦は後ろの部隊から詰めていく
    const room = (group === 1 ? [...same].reverse() : same).find((f) => f.ships.length < FORCE_LIMIT)
    if (room) return room
    const f = makeForce(type, nameOf(group, same.length + 1))
    plan.forces.push(f)
    return f
  }

  let progressed = true
  while (progressed && left.p > reserve) {
    progressed = false
    for (const r of REINFORCEMENTS) {
      const cost = SHIP_TYPES[r.type]?.cost ?? Infinity
      if (cost > left.p - reserve) continue
      if (tryBuy(targetFor(r.group), r.type, left)) progressed = true
    }
  }
}

/** 残ポイントを空母の艦載機に回す（定員の許す範囲で爆撃機→戦闘機の順に） */
function spendOnAircraft(plan: FleetPlan, left: { p: number }) {
  const carriers = planCarriers(plan).map((c) => c.ship)
  if (carriers.length === 0) return
  const order: PlaneClass[] = ['bomber', 'fighter', 'patrol']
  let progressed = true
  while (left.p > 0 && progressed) {
    progressed = false
    for (const sh of carriers) {
      for (const k of order) {
        if (left.p < PLANE_COST[k]) continue
        if (hangarTotal(sh) >= hangarCapacity(sh)) break
        sh.extraAir[k]++
        left.p -= PLANE_COST[k]
        progressed = true
      }
    }
  }
}

// ---------------------------------------------------------------- 敵艦隊

/**
 * 敵艦隊。プレイヤーの編成をそのまま鏡写しにする。
 * 艦の型・隻数・部隊の分け方・追加購入した艦載機・甲板に組んだ航空隊まで同一で、
 * 違うのは部隊名だけ。配備ポイントは定義上ぴったり同額になるので、
 * 純粋に指揮の勝負になる。
 */
export function mirrorPlan(plan: FleetPlan): FleetPlan {
  return {
    forces: plan.forces
      .filter((f) => f.ships.length > 0)
      .map((f) => ({
        uid: nextUid(),
        type: f.type,
        name: enemyForceName(f.name),
        ships: f.ships.map((sh) => ({
          uid: nextUid(),
          type: sh.type,
          extraAir: { ...sh.extraAir },
          wings: sh.wings.map((wg) => ({
            uid: nextUid(),
            name: wg.name,
            planes: { ...wg.planes },
          })),
        })),
      })),
  }
}

/** 部隊名を敵側の呼称にする（「第1機動部隊」→「敵第1機動部隊」） */
function enemyForceName(name: string): string {
  return name.startsWith('敵') ? name : `敵${name}`
}
