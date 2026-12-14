import { MAP_H, MAP_W } from './field'
import { PLANE_SPECS, SHIP_SPECS, isPlaneClass, isShipClass } from './specs'
import { unitShipSpec } from './shiptypes'
import { effectiveMission, effectivePoint, effectiveRoe, type Mission, type Roe } from './command'
import type { PlaneClass, Side, UnitKind, Vec2 } from './types'
import type { AirGroup, AirWing, TaskForce, TfFormation, Unit, World } from './world'

/**
 * 自律行動 AI。
 *
 * 司令部の方針（Doctrine）と部隊指令（Directive）を、部隊・各艦・各編隊の
 * 具体的な行動に翻訳する。青（プレイヤー）側も赤（敵）側も同じ機構で動き、
 * 違うのは「誰が司令部指令を決めるか」だけ。
 *
 * 判断は update() から数秒おきに呼ばれる。1 回の呼び出しで
 *   1. 敵情の整理（探知中の敵＋記憶している接触）
 *   2. 部隊ごとの任務の実行
 *   3. 空母の航空運用
 *   4. 展開中の航空部隊の誘導
 * を順に行う。
 */

/** 砲戦距離。これより近ければ隊形移動をやめて各艦の交戦に切り替える */
const CLOSE_RANGE = 1150
/** 交戦規定ごとの「敵を見つけたら手を出す」半径 */
const ENGAGE_RADIUS: Record<Roe, number> = { free: 2600, careful: 1500, hold: 0 }
/** 進出・索敵など、寄り道が本分でない任務での交戦半径 */
const OPPORTUNIST_RADIUS = 1250
/** 海域確保のとき、持ち場からこの距離までの敵しか相手にしない */
const HOLD_REACH = 1900
/** 空母が攻撃隊を出す距離 */
const STRIKE_RADIUS = 3300
/** 攻撃隊の目標として使える接触の古さ */
const STRIKE_CONTACT_AGE = 50
/** 大破してこの割合を下回った艦は戦列を外れる */
const RETIRE_HP = 0.22
/** 目標の値踏み。空母と戦艦を最優先で狙う */
const TARGET_VALUE: Record<UnitKind, number> = {
  carrier: 5,
  battleship: 3.4,
  cruiser: 2.2,
  destroyer: 1.4,
  submarine: 1.6,
  bomber: 0.8,
  fighter: 0.6,
  patrol: 0.4,
}

/** 任務ごとの既定の陣形。プレイヤーが手で変えた部隊には触らない */
const MISSION_FORMATION: Partial<Record<Mission, TfFormation>> = {
  assault: 'line',
  advance: 'screen',
  search: 'abreast',
  hold: 'screen',
  escort: 'screen',
  airdefense: 'screen',
  asw: 'abreast',
  withdraw: 'double',
}

// ---------------------------------------------------------------- 敵情

/** 探知中の敵、および見失った敵の最終確認位置 */
interface Mark {
  id: number
  kind: UnitKind
  x: number
  y: number
  /** 最後に確認してからの経過秒 */
  age: number
  live: boolean
  /** いま探知中なら実体。攻撃命令はこれがある相手にしか出せない */
  unit: Unit | null
}

interface Intel {
  side: Side
  /** いま探知できている敵ユニット */
  live: Unit[]
  /** 水上艦（潜水艦を除く） */
  ships: Mark[]
  subs: Mark[]
  air: Mark[]
  /** 敵主力の推定重心 */
  focus: Vec2 | null
}

function buildIntel(w: World, side: Side): Intel {
  const live = w.visibleEnemies(side)
  const liveById = new Map(live.map((u) => [u.id, u]))
  const ships: Mark[] = []
  const subs: Mark[] = []
  const air: Mark[] = []
  for (const c of w.contacts[side].values()) {
    const u = liveById.get(c.unitId) ?? null
    const m: Mark = {
      id: c.unitId,
      kind: c.kind,
      x: u ? u.x : c.x,
      y: u ? u.y : c.y,
      age: u ? 0 : w.time - c.seenAt,
      live: !!u,
      unit: u,
    }
    if (isPlaneClass(m.kind)) air.push(m)
    else if (m.kind === 'submarine') subs.push(m)
    else ships.push(m)
  }
  let focus: Vec2 | null = null
  if (ships.length) {
    let wx = 0
    let wy = 0
    let ws = 0
    for (const m of ships) {
      const k = TARGET_VALUE[m.kind] * freshness(m)
      wx += m.x * k
      wy += m.y * k
      ws += k
    }
    focus = { x: wx / ws, y: wy / ws }
  }
  return { side, live, ships, subs, air, focus }
}

/** 古い接触ほど当てにならない */
function freshness(m: Mark): number {
  return m.live ? 1 : Math.max(0.2, 1 - m.age / 120)
}

// ---------------------------------------------------------------- 入口

export function runCommandAI(w: World, side: Side) {
  const hq = w.hq[side]
  // 敵の司令部は無人なので、戦況を見て自分で方針を決める
  if (side === 'red') autoDoctrine(w, side)
  if (hq.mission === 'manual' && w.taskForces.every((t) => t.side !== side || t.directive.mission == null)) {
    // 全軍「手動指揮」で、個別指令も出ていない＝完全に手動
    return
  }
  const intel = buildIntel(w, side)

  for (const tf of w.taskForces.filter((t) => t.side === side)) commandForce(w, tf, intel)
  for (const u of w.units) {
    if (!u.alive || u.side !== side || u.taskForceId != null || !isShipClass(u.kind)) continue
    commandLoneShip(w, u, intel)
  }
  carrierOps(w, side, intel)
  for (const ag of w.airGroups.filter((g) => g.side === side)) commandAirGroup(w, ag, intel)
  for (const u of w.units) {
    if (!u.alive || u.side !== side || u.airGroupId != null || !isPlaneClass(u.kind)) continue
    commandLoneSquadron(w, u, intel)
  }
}

/**
 * 敵司令部の思考。
 * 敵を掴んでいれば全軍で攻勢、掴んでいなければ索敵、
 * 大きく損耗したら後退に切り替える。
 */
function autoDoctrine(w: World, side: Side) {
  const hq = w.hq[side]
  if (hq.mission === 'manual') return
  const intel = buildIntel(w, side)
  const own = w.units.filter((u) => u.alive && u.side === side && isShipClass(u.kind))
  const heavy = own.filter((u) => u.hp / u.maxHp < 0.4).length
  hq.objective = intel.focus
  if (own.length >= 2 && heavy >= own.length * 0.7) {
    hq.mission = 'withdraw'
    return
  }
  hq.mission = intel.ships.length > 0 ? 'assault' : 'search'
}

// ---------------------------------------------------------------- 部隊

function commandForce(w: World, tf: TaskForce, intel: Intel) {
  const hq = w.hq[tf.side]
  const mission = effectiveMission(tf.directive, hq)
  const members = w.tfMembers(tf).filter((u) => u.alive)
  if (members.length === 0) return
  if (mission === 'manual') {
    note(w, tf, '手動指揮を受けている')
    return
  }
  const roe = effectiveRoe(tf.directive, hq)
  const center = centroid(members)
  const point = effectivePoint(tf.directive, hq)

  applyFormation(w, tf, mission)
  for (const m of members) m.holdFire = roe === 'hold'
  retireDamaged(w, tf, members, hq.retireDamaged)

  if (tf.kind === 'sub') {
    commandSubForce(w, tf, members, mission, roe, point, intel)
    return
  }

  switch (mission) {
    case 'assault':
      return doAssault(w, tf, members, center, roe, intel)
    case 'advance':
      return doAdvance(w, tf, members, center, roe, point ?? enemyWaters(tf.side), intel)
    case 'search':
      return doSearch(w, tf, members, center, roe, intel)
    case 'hold':
      return doHold(w, tf, members, center, roe, point ?? { ...center }, intel)
    case 'escort':
      return doEscort(w, tf, members, center, roe, intel)
    case 'asw':
      return doAsw(w, tf, members, center, roe, point, intel)
    case 'airdefense':
      // 防空は空母の航空運用が主体。艦隊は目標海域に居座って対空砲火を張る
      return doHold(w, tf, members, center, roe, point ?? { ...center }, intel)
    case 'withdraw':
      return doWithdraw(w, tf, members, center)
  }
}

/** 撃滅：敵主力を捜し出し、距離を詰めて叩く */
function doAssault(w: World, tf: TaskForce, members: Unit[], center: Vec2, roe: Roe, intel: Intel) {
  const target = bestMark(center, intel.ships)
  if (!target) {
    doSearch(w, tf, members, center, roe, intel)
    return
  }
  const d = dist(center, target)
  if (d <= CLOSE_RANGE && assignTargets(members, intel, ENGAGE_RADIUS[roe] || CLOSE_RANGE)) {
    tf.destination = null
    note(w, tf, `${target.live ? markLabel(target) : '敵艦隊'}と交戦中`)
    return
  }
  steer(w, tf, target)
  note(w, tf, `${markLabel(target)}へ進撃中`)
}

/** 進出：目標地点へ向かう。手近な敵には応戦するが、追いかけはしない */
function doAdvance(w: World, tf: TaskForce, members: Unit[], center: Vec2, roe: Roe, point: Vec2, intel: Intel) {
  if (roe !== 'hold' && assignTargets(members, intel, Math.min(OPPORTUNIST_RADIUS, ENGAGE_RADIUS[roe]))) {
    tf.destination = null
    note(w, tf, '進出路上の敵と交戦中')
    return
  }
  if (dist(center, point) < 260) {
    doHold(w, tf, members, center, roe, point, intel)
    return
  }
  steer(w, tf, point)
  note(w, tf, `目標 ${Math.round(point.x)},${Math.round(point.y)} へ進出中`)
}

/** 索敵：海域を広く捜索する。見つけたら接触を保ちつつ間合いを測る */
function doSearch(w: World, tf: TaskForce, members: Unit[], center: Vec2, roe: Roe, intel: Intel) {
  if (roe !== 'hold' && assignTargets(members, intel, Math.min(OPPORTUNIST_RADIUS, ENGAGE_RADIUS[roe]))) {
    tf.destination = null
    note(w, tf, '接触した敵と交戦中')
    return
  }
  const contact = bestMark(center, intel.ships)
  if (contact && dist(center, contact) > 1500) {
    // 触接を保つ：距離を詰めすぎない位置まで寄せる
    steer(w, tf, approach(center, contact, 1400))
    note(w, tf, `${markLabel(contact)}に触接中`)
    return
  }
  if (!tf.destination || dist(center, tf.destination) < 420) {
    steer(w, tf, searchPoint(w, tf, intel), 0)
  }
  note(w, tf, '索敵中')
}

/** 海域確保：目標地点の周りに居座り、入ってきた敵を排除する */
function doHold(w: World, tf: TaskForce, members: Unit[], center: Vec2, roe: Roe, point: Vec2, intel: Intel) {
  // 確保が任務なので、持ち場から離れた敵は追わない
  if (roe !== 'hold' && assignTargets(members, intel, ENGAGE_RADIUS[roe], point, HOLD_REACH)) {
    tf.destination = null
    note(w, tf, '確保海域の敵と交戦中')
    return
  }
  const d = dist(center, point)
  if (d > 700) {
    steer(w, tf, point)
    note(w, tf, `${Math.round(point.x)},${Math.round(point.y)} の確保に向かっている`)
    return
  }
  // ゆっくり周回して警戒する
  const a = (w.time / 90) * Math.PI * 2 + tf.id
  steer(w, tf, { x: point.x + Math.cos(a) * 520, y: point.y + Math.sin(a) * 520 }, 260)
  note(w, tf, `${Math.round(point.x)},${Math.round(point.y)} 周辺を確保中`)
}

/** 護衛：指定部隊の後方に付き従う */
function doEscort(w: World, tf: TaskForce, members: Unit[], center: Vec2, roe: Roe, intel: Intel) {
  const guard = escortTarget(w, tf.side, tf.directive.escortId, tf.id)
  if (!guard) {
    note(w, tf, '護衛対象を失い、海域を確保中')
    doHold(w, tf, members, center, roe, { ...center }, intel)
    return
  }
  const gm = w.tfMembers(guard).filter((u) => u.alive)
  if (gm.length === 0) return
  const gc = centroid(gm)
  if (roe !== 'hold' && assignTargets(members, intel, ENGAGE_RADIUS[roe], gc, 1600)) {
    tf.destination = null
    note(w, tf, `${guard.name}に迫る敵と交戦中`)
    return
  }
  // 護衛対象の斜め後方に占位する
  const back = guard.heading + Math.PI
  const lat = (tf.id % 2 === 0 ? 1 : -1) * 420
  const station = {
    x: gc.x + Math.cos(back) * 560 - Math.sin(back) * lat,
    y: gc.y + Math.sin(back) * 560 + Math.cos(back) * lat,
  }
  steer(w, tf, station, 280)
  note(w, tf, `${guard.name}を護衛中`)
}

/** 対潜掃討：探知した潜水艦を追い回す */
function doAsw(w: World, tf: TaskForce, members: Unit[], center: Vec2, roe: Roe, point: Vec2 | null, intel: Intel) {
  const sub = bestMark(center, intel.subs)
  if (!sub) {
    doHold(w, tf, members, center, roe, point ?? { ...center }, intel)
    note(w, tf, '対潜警戒中')
    return
  }
  const hunters = members.filter((m) => !!unitShipSpec(m).depthCharge)
  if (sub.live && sub.unit && hunters.length) {
    for (const m of hunters) {
      if (m.order.type !== 'attack' || m.order.targetId !== sub.id) m.order = { type: 'attack', targetId: sub.id }
    }
    tf.destination = null
    note(w, tf, '潜水艦を制圧中')
    return
  }
  steer(w, tf, sub)
  note(w, tf, '潜水艦の推定位置へ向かっている')
}

/** 後退：戦域から離脱する */
function doWithdraw(w: World, tf: TaskForce, members: Unit[], center: Vec2) {
  const home = ownWaters(tf.side)
  if (dist(center, home) < 400) {
    note(w, tf, '後退を完了し、待機している')
    return
  }
  steer(w, tf, home)
  note(w, tf, '戦域から後退中')
}

/** 潜水戦隊。陣形は組まず、艦ごとに潜航して展開する */
function commandSubForce(
  w: World,
  tf: TaskForce,
  members: Unit[],
  mission: Mission,
  roe: Roe,
  point: Vec2 | null,
  intel: Intel,
) {
  const home = ownWaters(tf.side)
  let engaged = 0
  members.forEach((u, i) => {
    if (u.manual) return
    if (mission === 'withdraw') {
      // 水上航行の方が速い。浮上して離脱する
      u.submerged = false
      if (u.order.type !== 'move') u.order = { type: 'move', to: home }
      return
    }
    if (!u.submerged) u.submerged = true

    // 追い回されている手負いの艦は退避する
    const hunter = nearestUnit(u, intel.live.filter((e) => e.kind === 'destroyer' || e.kind === 'cruiser'))
    if (hunter && dist(u, hunter) < 520 && u.hp / u.maxHp < 0.6) {
      u.order = { type: 'move', to: clampPoint({ x: u.x + (u.x - hunter.x) * 2, y: u.y + (u.y - hunter.y) * 2 }) }
      return
    }

    const target = roe === 'hold' ? null : bestMark(u, intel.ships, 1.6)
    if (target && target.unit && dist(u, target) < 3200) {
      if (u.order.type !== 'attack' || u.order.targetId !== target.id) {
        u.order = { type: 'attack', targetId: target.id }
      }
      engaged++
      return
    }
    // 待ち伏せ点。隊の各艦を縦に散らして哨区を張る
    const base = point ?? (intel.focus ? approach(home, intel.focus, dist(home, intel.focus) * 0.7) : ambushPoint(tf.side))
    const spread = (i - (members.length - 1) / 2) * 900
    const at = clampPoint({ x: base.x, y: base.y + spread })
    if (u.order.type !== 'patrol' || dist(u.order.center, at) > 700) {
      u.order = { type: 'patrol', center: at, radius: 620, phase: Math.random() * Math.PI * 2 }
    }
  })
  note(w, tf, engaged > 0 ? `${engaged}隻が襲撃位置に付いている` : '哨区を遊弋中')
}

/** 部隊に属さない単艦 */
function commandLoneShip(w: World, u: Unit, intel: Intel) {
  if (u.manual) return
  const hq = w.hq[u.side]
  if (hq.mission === 'manual') return
  const roe = hq.roe
  u.holdFire = roe === 'hold'
  const home = ownWaters(u.side)

  // 戦列を外れた損傷艦は後方へ下がり続ける
  if (hq.retireDamaged && u.hp / u.maxHp < RETIRE_HP) {
    if (u.order.type !== 'move' || dist(u.order.to, home) > 200) u.order = { type: 'move', to: home }
    return
  }
  if (u.kind === 'submarine') {
    if (hq.mission === 'withdraw') {
      u.submerged = false
      if (u.order.type !== 'move') u.order = { type: 'move', to: home }
      return
    }
    if (!u.submerged) u.submerged = true
    const t = roe === 'hold' ? null : bestMark(u, intel.ships, 1.6)
    if (t && t.unit && dist(u, t) < 3200) {
      if (u.order.type !== 'attack' || u.order.targetId !== t.id) u.order = { type: 'attack', targetId: t.id }
      return
    }
    if (u.order.type === 'idle') {
      u.order = { type: 'patrol', center: ambushPoint(u.side), radius: 620, phase: 0 }
    }
    return
  }
  if (hq.mission === 'withdraw') {
    if (u.order.type !== 'move' || dist(u.order.to, home) > 200) u.order = { type: 'move', to: home }
    return
  }
  const t = roe === 'hold' ? null : bestUnit(u, intel.live.filter((e) => isShipClass(e.kind)), ENGAGE_RADIUS[roe])
  if (t) {
    if (u.order.type !== 'attack' || u.order.targetId !== t.id) u.order = { type: 'attack', targetId: t.id }
    return
  }
  if (u.order.type === 'idle') {
    u.order = { type: 'move', to: clampPoint(hq.objective ?? searchPoint(w, null, intel)) }
  }
}

// ---------------------------------------------------------------- 航空運用

function carrierOps(w: World, side: Side, intel: Intel) {
  const hq = w.hq[side]
  for (const cv of w.units) {
    if (!cv.alive || cv.side !== side || cv.kind !== 'carrier' || !cv.hangar) continue
    if (cv.manual) continue
    const tf = cv.taskForceId != null ? w.taskForces.find((t) => t.id === cv.taskForceId) : null
    const mission = tf ? effectiveMission(tf.directive, hq) : hq.mission
    if (mission === 'manual') continue
    const roe = tf ? effectiveRoe(tf.directive, hq) : hq.roe
    if (cv.launchCd > 0) continue

    const airborne = w.units.filter((u) => u.alive && u.homeId === cv.id && u.order.type !== 'rtb')
    // 出撃前に組んで甲板で待機している航空隊。格納庫から出せないときは、
    // 用途の合う隊をその編成のまま送り出す
    const wings = w.airWings.filter((wg) => wg.homeId === cv.id)

    // --- 直掩。来襲があれば真っ先に上げる
    const raid = intel.air.filter((m) => m.live && dist(cv, m) < 1800).length
    const cap = airborne.filter((u) => u.kind === 'fighter').length
    const wantCap = mission === 'airdefense' ? 2 : raid > 0 ? 2 : 0
    if (cap < wantCap) {
      if (cv.hangar.fighter > 0) {
        w.launch(cv.id, 'fighter', null)
        continue
      }
      const cover = pickWing(wings, 'cap')
      if (cover) {
        w.sortieAirWing(cover.id, null)
        continue
      }
    }

    // --- 索敵機。索敵任務なら厚めに出す
    const scouts = airborne.filter((u) => u.kind === 'patrol').length
    const wantScouts = mission === 'search' ? 2 : mission === 'withdraw' ? 0 : 1
    if (scouts < wantScouts) {
      if (cv.hangar.patrol > 0) {
        w.launch(cv.id, 'patrol', scoutLeg(w, cv, intel, scouts))
        continue
      }
      const eyes = pickWing(wings, 'scout')
      if (eyes) {
        w.sortieAirWing(eyes.id, scoutLeg(w, cv, intel, scouts))
        continue
      }
      // 哨戒機が攻撃隊に組み込まれていて艦隊の目がない。
      // 隊を解いて格納庫へ戻し、次の判断で索敵に出す
      const held = wings.find((wg) => wg.planes.patrol > 0)
      if (held) {
        w.disbandAirWing(held.id)
        continue
      }
    }

    if (roe === 'hold' || mission === 'withdraw' || mission === 'search') continue

    // --- 攻撃隊。掴んでいる目標が空襲圏にあれば直掩付きで一斉に上げる
    const target = bestMark(cv, intel.ships.filter((m) => m.age < STRIKE_CONTACT_AGE))
    if (!target || dist(cv, target) > STRIKE_RADIUS) continue
    const strikers = airborne.filter((u) => u.kind === 'bomber').length
    if (strikers > 0) continue

    // 甲板に攻撃隊が組んであれば、その編成のまま送り出す
    const ready = pickWing(wings, 'strike')
    if (ready) {
      const ag = w.sortieAirWing(ready.id, { x: target.x, y: target.y })
      if (ag) {
        ag.directive.mission = 'assault'
        if (side === 'blue') w.log(`${cv.name}の${ag.name}が${markLabel(target)}へ向かった。`, 'order')
      }
      continue
    }

    if (cv.hangar.bomber <= 0) continue
    const bombers = Math.min(3, Math.ceil(cv.hangar.bomber / PLANE_SPECS.bomber.squadron))
    const escorts = cv.hangar.fighter > 0 ? 1 : 0
    const ag = w.launchPackage([cv.id], { x: target.x, y: target.y }, { bomber: bombers, fighter: escorts })
    if (ag) {
      // 攻撃隊は上がった時点で任務が決まっている
      ag.directive.mission = 'assault'
      if (side === 'blue') w.log(`${cv.name}の攻撃隊${ag.name}が${markLabel(target)}へ向かった。`, 'order')
    }
  }
}

/**
 * 甲板待機の航空隊の使いどころ。
 * 爆撃機を含むなら攻撃隊、哨戒機を積んでいれば索敵隊、残りは直掩隊とみなす。
 */
type WingRole = 'strike' | 'scout' | 'cap'

function wingRole(wing: AirWing): WingRole {
  if (wing.planes.bomber > 0) return 'strike'
  if (wing.planes.patrol > 0) return 'scout'
  return 'cap'
}

/** 用途の合う航空隊のうち、いちばん機数の多いものを選ぶ */
function pickWing(wings: AirWing[], role: WingRole): AirWing | null {
  return wings.filter((wg) => wingRole(wg) === role).sort((a, b) => wingPlanes(b) - wingPlanes(a))[0] ?? null
}

function wingPlanes(wing: AirWing): number {
  return wing.planes.fighter + wing.planes.patrol + wing.planes.bomber
}

/** 索敵機の進出方向。既に出ている機と重ならないよう扇状に振り分ける */
function scoutLeg(w: World, cv: Unit, intel: Intel, index: number): Vec2 {
  const toward = intel.focus ?? enemyWaters(cv.side)
  const base = Math.atan2(toward.y - cv.y, toward.x - cv.x)
  const a = base + (index - 0.5) * 0.9 + (Math.random() - 0.5) * 0.5
  const r = 2600 + Math.random() * 900
  return clampPoint({ x: cv.x + Math.cos(a) * r, y: cv.y + Math.sin(a) * r })
}

function commandAirGroup(w: World, ag: AirGroup, intel: Intel) {
  const hq = w.hq[ag.side]
  const members = w.agMembers(ag).filter((u) => u.alive)
  if (members.length === 0) return
  const mission = ag.directive.mission ?? defaultAirMission(members)
  if (mission === 'manual') {
    airNote(w, ag, '手動指揮を受けている')
    return
  }
  if (members.every((m) => m.order.type === 'rtb')) {
    airNote(w, ag, '帰投中')
    return
  }
  const roe = effectiveRoe(ag.directive, hq)
  const c = w.airGroupCenter(ag)
  const point = effectivePoint(ag.directive, hq)

  if (mission === 'withdraw' || roe === 'hold') {
    w.orderRTB(ag.memberIds)
    airNote(w, ag, '帰投に移った')
    return
  }

  if (mission === 'escort') {
    const guard = escortTarget(w, ag.side, ag.directive.escortId)
    const gm = guard ? w.tfMembers(guard).filter((u) => u.alive) : []
    if (guard && gm.length) {
      steerAir(w, ag, centroid(gm))
      airNote(w, ag, `${guard.name}の上空を掩護中`)
      return
    }
  }

  if (mission === 'airdefense') {
    const threat = intel.air.filter((m) => m.live)
    const anchor = point ?? homeAnchor(w, ag) ?? c
    const near = bestMark(anchor, threat)
    if (near && dist(anchor, near) < 2600) {
      steerAir(w, ag, near, 400)
      airNote(w, ag, '来襲した敵機を迎撃中')
      return
    }
    steerAir(w, ag, anchor, 600)
    airNote(w, ag, '艦隊上空を哨戒中')
    return
  }

  if (mission === 'search') {
    if (!ag.destination || dist(c, ag.destination) < 600) {
      steerAir(w, ag, searchPoint(w, null, intel), 0)
    }
    airNote(w, ag, '索敵中')
    return
  }

  // assault / advance / hold などは「掴んでいる敵を叩く」に集約する
  const target = bestMark(c, intel.ships)
  if (target) {
    steerAir(w, ag, target, 600)
    airNote(w, ag, `${markLabel(target)}を攻撃中`)
    return
  }
  const to = point ?? intel.focus ?? enemyWaters(ag.side)
  steerAir(w, ag, to, 700)
  airNote(w, ag, '目標海域へ進出中')
}

/** 部隊に属さない単独の編隊（直掩・索敵機） */
function commandLoneSquadron(w: World, u: Unit, intel: Intel) {
  if (u.manual || u.order.type === 'rtb') return
  const home = u.homeId != null ? w.getUnit(u.homeId) : null
  if (u.kind === 'fighter') {
    // 直掩は母艦の上空に留まる。母艦が動いたら追いかける
    if (!home) return
    const raid = bestMark(home, intel.air.filter((m) => m.live))
    if (raid && dist(home, raid) < 1600) {
      if (u.order.type !== 'attack' || u.order.targetId !== raid.id) {
        if (raid.unit) u.order = { type: 'attack', targetId: raid.id }
      }
      return
    }
    if (u.order.type !== 'patrol' || dist(u.order.center, home) > 700) {
      u.order = { type: 'patrol', center: { x: home.x, y: home.y }, radius: 480, phase: 0 }
    }
    return
  }
  if (u.kind === 'patrol') {
    // 索敵機は同じ海域に留まらず、次の哨区へ移る
    if (u.order.type === 'patrol' && w.time >= u.aiCd) {
      u.aiCd = w.time + 60
      u.order = { type: 'strike', to: searchPoint(w, null, intel), homeId: u.homeId ?? -1 }
    }
    return
  }
  // はぐれた爆撃機は掴んでいる目標へ向かう
  const t = bestMark(u, intel.ships)
  if (t && u.order.type !== 'attack') {
    u.order = { type: 'strike', to: { x: t.x, y: t.y }, homeId: u.homeId ?? -1 }
  }
}

function defaultAirMission(members: Unit[]): Mission {
  if (members.some((m) => m.kind === 'bomber')) return 'assault'
  if (members.every((m) => m.kind === 'patrol')) return 'search'
  if (members.every((m) => m.kind === 'fighter')) return 'airdefense'
  return 'assault'
}

/** 航空部隊の拠り所（母艦の位置） */
function homeAnchor(w: World, ag: AirGroup): Vec2 | null {
  for (const id of ag.memberIds) {
    const u = w.getUnit(id)
    const home = u?.homeId != null ? w.getUnit(u.homeId) : null
    if (home) return { x: home.x, y: home.y }
  }
  return null
}

// ---------------------------------------------------------------- 実行の道具

/** 部隊を目的地へ。ほぼ同じ所を目指しているなら命令し直さない（隊形が乱れるため） */
function steer(w: World, tf: TaskForce, to: Vec2, slack = 340) {
  const p = clampPoint(to)
  if (tf.destination && dist(tf.destination, p) < slack) return
  w.orderTaskForceMove(tf.id, p)
}

function steerAir(w: World, ag: AirGroup, to: Vec2, slack = 500) {
  const p = clampPoint(to)
  if (ag.destination && dist(ag.destination, p) < slack) return
  w.orderAirGroupMove(ag.id, p)
}

/**
 * 各艦に自分の手の届く目標を割り当てる。
 * 1 隻でも交戦に入れば true。
 */
function assignTargets(
  members: Unit[],
  intel: Intel,
  radius: number,
  from?: Vec2,
  fromRadius = 0,
): boolean {
  if (radius <= 0) return false
  let any = false
  for (const m of members) {
    if (m.manual) continue
    const cands = intel.live.filter((e) => {
      if (!isShipClass(e.kind)) return false
      if (e.kind === 'submarine' && e.submerged && !unitShipSpec(m).depthCharge) return false
      if (from && fromRadius > 0 && dist(from, e) > fromRadius) return false
      return true
    })
    const t = bestUnit(m, cands, radius)
    if (!t) continue
    if (m.order.type !== 'attack' || m.order.targetId !== t.id) m.order = { type: 'attack', targetId: t.id }
    any = true
  }
  return any
}

/** 任務に応じた陣形。プレイヤーが手で選んだ部隊には触れない */
function applyFormation(w: World, tf: TaskForce, mission: Mission) {
  if (tf.formationLocked || tf.kind === 'sub') return
  if (tf.aiMission === mission) return
  tf.aiMission = mission
  const f = MISSION_FORMATION[mission]
  if (f) w.setFormation(tf.id, f)
}

/** 大破した艦を戦列から外す。隊が痩せすぎるときは無理に外さない */
function retireDamaged(w: World, tf: TaskForce, members: Unit[], enabled: boolean) {
  if (!enabled || members.length < 3) return
  for (const m of members) {
    if (m.hp / m.maxHp >= RETIRE_HP) continue
    w.removeFromTaskForce(m.id)
    m.order = { type: 'move', to: ownWaters(m.side) }
    if (m.side === 'blue') w.log(`${unitShipSpec(m).label} ${m.name}が戦列を離れ、後退に移った。`, 'order')
  }
}

/** 護衛対象。指定がなければ空母を抱えている一番大きな部隊を守る */
function escortTarget(w: World, side: Side, escortId: number | null, selfId: number | null = null): TaskForce | null {
  if (escortId != null) {
    const t = w.taskForces.find((x) => x.id === escortId && x.memberIds.length > 0)
    if (t) return t
  }
  const cands = w.taskForces.filter((t) => t.side === side && t.id !== selfId && t.kind !== 'sub' && t.memberIds.length > 0)
  const withCv = cands.filter((t) => w.tfMembers(t).some((u) => u.kind === 'carrier'))
  const pool = withCv.length ? withCv : cands
  return pool.sort((a, b) => b.memberIds.length - a.memberIds.length)[0] ?? null
}

/**
 * 索敵の行き先。
 * 掴みかけの接触があればその周辺、なければ敵側の海域を部隊ごとに違う帯で捜す。
 */
function searchPoint(w: World, tf: TaskForce | null, intel: Intel): Vec2 {
  const recent = intel.ships.filter((m) => m.age < 200).sort((a, b) => a.age - b.age)[0]
  if (recent) {
    return clampPoint({
      x: recent.x + (Math.random() - 0.5) * 1100,
      y: recent.y + (Math.random() - 0.5) * 1100,
    })
  }
  // 部隊ごとに担当の帯を割り当て、同じ海域を重ねて捜さないようにする
  const lane = tf ? (tf.id * 0.37) % 1 : Math.random()
  const x = intel.side === 'blue' ? MAP_W * (0.45 + Math.random() * 0.5) : MAP_W * (0.05 + Math.random() * 0.5)
  const y = MAP_H * (0.1 + lane * 0.8) + (Math.random() - 0.5) * 700
  return clampPoint({ x, y })
}

/** 潜水艦の待ち伏せ点。敵の出てくる方向の手前に張る */
function ambushPoint(side: Side): Vec2 {
  return clampPoint({
    x: side === 'blue' ? MAP_W * 0.6 : MAP_W * 0.4,
    y: MAP_H * (0.2 + Math.random() * 0.6),
  })
}

/** 自陣（後退先） */
function ownWaters(side: Side): Vec2 {
  return { x: side === 'blue' ? 600 : MAP_W - 600, y: MAP_H / 2 }
}

/** 敵陣（何も情報がないときの進出先） */
function enemyWaters(side: Side): Vec2 {
  return { x: side === 'blue' ? MAP_W - 900 : 900, y: MAP_H / 2 }
}

/** from から to へ、距離 keep を残した位置 */
function approach(from: Vec2, to: Vec2, keep: number): Vec2 {
  const d = dist(from, to)
  if (d <= keep) return { ...from }
  const k = (d - keep) / d
  return { x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k }
}

function markLabel(m: Mark): string {
  const label = isShipClass(m.kind) ? SHIP_SPECS[m.kind].label : PLANE_SPECS[m.kind as PlaneClass].label
  return m.live ? `敵${label}` : `敵${label}（推定位置）`
}

/** 部隊の現況メモ。変わったときだけ司令部へ報告する */
function note(w: World, tf: TaskForce, text: string) {
  if (tf.aiNote === text) return
  tf.aiNote = text
  if (tf.side === 'blue') w.log(`${tf.name}は${text}。`, 'order')
}

function airNote(w: World, ag: AirGroup, text: string) {
  if (ag.aiNote === text) return
  ag.aiNote = text
  if (ag.side === 'blue') w.log(`${ag.name}は${text}。`, 'order')
}

// ---------------------------------------------------------------- 幾何

function dist(a: Vec2, b: Vec2) {
  return Math.hypot(a.x - b.x, a.y - b.y)
}

function centroid(units: Unit[]): Vec2 {
  const n = Math.max(1, units.length)
  return {
    x: units.reduce((s, u) => s + u.x, 0) / n,
    y: units.reduce((s, u) => s + u.y, 0) / n,
  }
}

function clampPoint(p: Vec2): Vec2 {
  return {
    x: Math.max(200, Math.min(MAP_W - 200, p.x)),
    y: Math.max(200, Math.min(MAP_H - 200, p.y)),
  }
}

/** 値打ちと距離で目標を選ぶ */
function bestMark(from: Vec2, list: Mark[], valueBias = 1): Mark | null {
  let best: Mark | null = null
  let bs = -Infinity
  for (const m of list) {
    const v = Math.pow(TARGET_VALUE[m.kind], valueBias) * freshness(m)
    const s = v / (1 + dist(from, m) / 2500)
    if (s > bs) {
      bs = s
      best = m
    }
  }
  return best
}

function bestUnit(from: Vec2, list: Unit[], radius = Infinity): Unit | null {
  let best: Unit | null = null
  let bs = -Infinity
  for (const u of list) {
    const d = dist(from, u)
    if (d > radius) continue
    const s = TARGET_VALUE[u.kind] / (1 + d / 1200)
    if (s > bs) {
      bs = s
      best = u
    }
  }
  return best
}

function nearestUnit(from: Vec2, list: Unit[]): Unit | null {
  let best: Unit | null = null
  let bd = Infinity
  for (const u of list) {
    const d = dist(from, u)
    if (d < bd) {
      bd = d
      best = u
    }
  }
  return best
}
