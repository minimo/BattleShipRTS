import { ALL_PLANE_CLASSES } from './specs'
import { resolveShipType } from './shiptypes'
import { defaultPlan, hangarOf, mirrorPlan, type FleetPlan, type PlannedForce } from './plan'
import type { Side, Vec2 } from './types'
import { MAP_H, MAP_W, World } from './world'

/**
 * 初期配置。
 * 青（自軍）は西側、赤（敵）は東側から進出してくる想定。
 * 編成計画を渡すと、その通りの艦隊で作戦を開始する。
 */
export function setupScenario(plan?: FleetPlan): World {
  const w = new World()
  const own = plan && plan.forces.some((f) => f.ships.length > 0) ? plan : defaultPlan()
  // 敵は我が方とまったく同じ戦力（鏡写し）で出てくる
  const foe = mirrorPlan(own)

  deployPlan(w, 'blue', own)
  deployPlan(w, 'red', foe)

  // 開幕の方針。プレイヤーは司令部として、いつでもこれを書き換えられる
  w.hq.blue = { mission: 'search', objective: { x: MAP_W * 0.62, y: MAP_H * 0.5 }, roe: 'free', retireDamaged: true }
  w.hq.red = { mission: 'search', objective: null, roe: 'free', retireDamaged: true }
  w.log('司令部より全軍へ：敵艦隊を捜索し、所在を掴め。', 'order')

  // 開幕の哨戒機。哨戒機を積んだ空母があれば東方へ出す（発艦は launch() 側がログに書く）
  const scoutCv = w.units.find((u) => u.side === 'blue' && u.kind === 'carrier' && (u.hangar?.patrol ?? 0) > 0)
  if (scoutCv) w.launch(scoutCv.id, 'patrol', { x: MAP_W * 0.55, y: MAP_H * 0.5 })

  return w
}

/** 部隊ごとに配置位置を割り振り、艦を並べる */
function deployPlan(w: World, side: Side, plan: FleetPlan) {
  const forces = plan.forces.filter((f) => f.ships.length > 0)
  const taskForces = forces.filter((f) => f.type === 'task')
  const subForces = forces.filter((f) => f.type === 'sub')

  taskForces.forEach((f, i) => {
    deployForce(w, side, f, anchor(side, i, taskForces.length, false))
  })
  subForces.forEach((f, i) => {
    deployForce(w, side, f, anchor(side, i, subForces.length, true))
  })
}

/**
 * 部隊の集合位置。
 * 水上部隊は自陣の端、潜水戦隊は前方（中央寄り）の哨区に置く。
 */
function anchor(side: Side, index: number, total: number, sub: boolean): Vec2 {
  const x = sub
    ? side === 'blue' ? MAP_W * 0.33 : MAP_W * 0.67
    : side === 'blue' ? 900 : MAP_W - 900
  // 縦方向に等間隔で散らす
  const span = MAP_H * 0.62
  const y = MAP_H / 2 - span / 2 + (span * (index + 0.5)) / Math.max(1, total)
  return { x, y }
}

function deployForce(w: World, side: Side, force: PlannedForce, at: Vec2) {
  const heading = side === 'blue' ? 0 : Math.PI
  const ids: number[] = []

  force.ships.forEach((ship, i) => {
    const spec = resolveShipType(ship.type)
    // 旗艦を中心に、後続を斜め後方へ雁行させる
    const back = i === 0 ? 0 : 130 + (i - 1) * 40
    const lat = i === 0 ? 0 : ((i % 2 === 0 ? 1 : -1) * (120 + Math.floor((i - 1) / 2) * 90))
    const x = at.x - Math.cos(heading) * back
    const y = at.y + lat
    const u = w.spawnShip(side, ship.type, clampX(x), clampY(y), heading)
    ids.push(u.id)

    if (spec.kind === 'carrier' && u.hangar) {
      // 初期搭載に、編成画面で買い足した分を反映する
      const h = hangarOf(ship)
      for (const k of ALL_PLANE_CLASSES) u.hangar[k] = h[k]
      // 編成画面で組んだ航空隊は、甲板待機の状態で作戦を始める
      for (const wing of ship.wings) w.formAirWing(u.id, wing.planes, wing.name)
    }
    if (spec.kind === 'submarine') u.submerged = true
  })

  // 潜水戦隊も部隊としてまとめる（指令を出せるように）。
  // ただし陣形は組まず、各艦が自分の哨区へ散っていく
  if (ids.length > 0) w.createTaskForce(ids, force.name, force.type === 'sub' ? 'sub' : 'surface')
}

function clampX(v: number) {
  return Math.max(200, Math.min(MAP_W - 200, v))
}
function clampY(v: number) {
  return Math.max(200, Math.min(MAP_H - 200, v))
}
