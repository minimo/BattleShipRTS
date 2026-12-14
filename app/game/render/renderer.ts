import { Application, Container, Graphics, Text, TextStyle } from 'pixi.js'
import { PLANE_SPECS, isPlaneClass, isShipClass } from '../specs'
import { unitShipSpec } from '../shiptypes'
import type { PlaneClass, ShipClass, Side, Vec2 } from '../types'
import { MAP_H, MAP_W, World, dist } from '../world'
import type { Unit } from '../world'
import { UNIT_SHAPES } from './shapes'

/** 燐光色。友軍は青緑寄り、敵は黄緑寄りにして単色 CRT のまま識別する */
export const COL = {
  friend: 0x6effb0,
  friendDim: 0x35a86a,
  hostile: 0xd6ff5c,
  hostileDim: 0x9ec038,
  grid: 0x2e9c68,
  neutral: 0x54ffcd,
}

export interface ViewState {
  selected: Set<number>
  hoverId: number | null
  dragStart: Vec2 | null
  dragNow: Vec2 | null
  showRanges: boolean
  persistence: boolean
  followId: number | null
}

interface Camera {
  x: number
  y: number
  zoom: number
}

const MINIMAP_SIZE = 190
const MINIMAP_PAD = 14

export class CRTRenderer {
  app = new Application()
  world: World
  view: ViewState
  camera: Camera = { x: MAP_W * 0.25, y: MAP_H * 0.5, zoom: 0.55 }

  private root = new Container()
  private fade = new Graphics()
  private gGrid = new Graphics()
  private gRange = new Graphics()
  private gTracks = new Graphics()
  private gUnits = new Graphics()
  private gFx = new Graphics()
  private gSweep = new Graphics()
  private uiLayer = new Container()
  private gUi = new Graphics()
  private gMinimap = new Graphics()
  private labelLayer = new Container()
  private labels = new Map<string, Text>()
  private usedLabels = new Set<string>()
  private sweepAngle = 0
  private destroyed = false

  constructor(world: World, view: ViewState) {
    this.world = world
    this.view = view
  }

  async init(host: HTMLElement) {
    await this.app.init({
      resizeTo: host,
      antialias: true,
      backgroundAlpha: 0,
      clearBeforeRender: false,
      preference: 'webgl',
      resolution: Math.min(2, window.devicePixelRatio || 1),
      autoDensity: true,
    })
    host.appendChild(this.app.canvas)
    this.app.stage.addChild(this.fade)
    this.root.addChild(this.gGrid, this.gSweep, this.gRange, this.gTracks, this.gFx, this.gUnits, this.labelLayer)
    this.app.stage.addChild(this.root)
    this.uiLayer.addChild(this.gUi, this.gMinimap)
    this.app.stage.addChild(this.uiLayer)
    this.app.ticker.add(() => this.draw())
  }

  destroy() {
    this.destroyed = true
    this.app.destroy(true, { children: true })
  }

  get width() {
    return this.app.screen?.width ?? 800
  }
  get height() {
    return this.app.screen?.height ?? 600
  }

  // ------------------------------------------------------------- カメラ

  worldToScreen(p: Vec2): Vec2 {
    return {
      x: (p.x - this.camera.x) * this.camera.zoom + this.width / 2,
      y: (p.y - this.camera.y) * this.camera.zoom + this.height / 2,
    }
  }

  screenToWorld(p: Vec2): Vec2 {
    return {
      x: (p.x - this.width / 2) / this.camera.zoom + this.camera.x,
      y: (p.y - this.height / 2) / this.camera.zoom + this.camera.y,
    }
  }

  panBy(dx: number, dy: number) {
    this.camera.x = clamp(this.camera.x + dx / this.camera.zoom, 0, MAP_W)
    this.camera.y = clamp(this.camera.y + dy / this.camera.zoom, 0, MAP_H)
  }

  zoomAt(screen: Vec2, factor: number) {
    const before = this.screenToWorld(screen)
    this.camera.zoom = clamp(this.camera.zoom * factor, 0.14, 2.6)
    const after = this.screenToWorld(screen)
    this.camera.x += before.x - after.x
    this.camera.y += before.y - after.y
    this.camera.x = clamp(this.camera.x, 0, MAP_W)
    this.camera.y = clamp(this.camera.y, 0, MAP_H)
  }

  centerOn(p: Vec2) {
    this.camera.x = clamp(p.x, 0, MAP_W)
    this.camera.y = clamp(p.y, 0, MAP_H)
  }

  /**
   * 初期視点。自軍の主力（最大の機動部隊、なければ全艦）が画面に収まるよう
   * 中心とズームを合わせる。
   */
  focusOwnFleet() {
    const tfs = this.world.taskForces.filter((t) => t.side === 'blue')
    const main = tfs.slice().sort((a, b) => b.memberIds.length - a.memberIds.length)[0]
    const group = main
      ? this.world.tfMembers(main)
      : this.world.units.filter((u) => u.alive && u.side === 'blue' && isShipClass(u.kind))
    if (group.length === 0) return
    const xs = group.map((u) => u.x)
    const ys = group.map((u) => u.y)
    const minX = Math.min(...xs)
    const maxX = Math.max(...xs)
    const minY = Math.min(...ys)
    const maxY = Math.max(...ys)
    const pad = 700
    const fit = Math.min(this.width / (maxX - minX + pad), this.height / (maxY - minY + pad))
    this.camera.zoom = clamp(fit, 0.4, 1.1)
    this.centerOn({ x: (minX + maxX) / 2, y: (minY + maxY) / 2 })
  }

  /** ミニマップ領域（スクリーン座標）。クリック判定に使う */
  minimapRect() {
    const h = MINIMAP_SIZE * (MAP_H / MAP_W)
    return { x: this.width - MINIMAP_SIZE - MINIMAP_PAD, y: this.height - h - MINIMAP_PAD, w: MINIMAP_SIZE, h }
  }

  /** スクリーン座標に最も近い自軍/探知済みユニット */
  pickUnit(screen: Vec2, ownOnly = false): Unit | null {
    const wp = this.screenToWorld(screen)
    const tolerance = 22 / this.camera.zoom
    let best: Unit | null = null
    let bd = Infinity
    for (const u of this.world.units) {
      if (!u.alive) continue
      if (ownOnly && u.side !== 'blue') continue
      if (u.side !== 'blue' && !this.world.detected.blue.has(u.id)) continue
      const size = isShipClass(u.kind) ? unitShipSpec(u).length : PLANE_SPECS[u.kind as PlaneClass].length * 2
      const r = Math.max(tolerance, size * 0.6)
      const d = dist(wp, u)
      if (d < r && d < bd) {
        bd = d
        best = u
      }
    }
    return best
  }

  unitsInRect(a: Vec2, b: Vec2, side: Side = 'blue'): Unit[] {
    const p1 = this.screenToWorld(a)
    const p2 = this.screenToWorld(b)
    const x1 = Math.min(p1.x, p2.x)
    const x2 = Math.max(p1.x, p2.x)
    const y1 = Math.min(p1.y, p2.y)
    const y2 = Math.max(p1.y, p2.y)
    return this.world.units.filter(
      (u) => u.alive && u.side === side && u.x >= x1 && u.x <= x2 && u.y >= y1 && u.y <= y2,
    )
  }

  // ------------------------------------------------------------- 描画

  private draw() {
    if (this.destroyed) return
    const w = this.width
    const h = this.height

    this.fade.clear()
    this.fade.rect(0, 0, w, h).fill({ color: 0x000000, alpha: this.view.persistence ? 0.3 : 1 })

    this.root.position.set(w / 2 - this.camera.x * this.camera.zoom, h / 2 - this.camera.y * this.camera.zoom)
    this.root.scale.set(this.camera.zoom)

    this.usedLabels.clear()
    this.drawGrid()
    this.drawSweep()
    this.drawRanges()
    this.drawTracks()
    this.drawEffects()
    this.drawUnits()
    this.drawUi()
    this.drawMinimap()

    // 使わなかったラベルを隠す
    for (const [key, t] of this.labels) {
      if (!this.usedLabels.has(key)) t.visible = false
    }
  }

  // --- グリッド

  private drawGrid() {
    const g = this.gGrid
    g.clear()
    const step = this.camera.zoom > 0.85 ? 250 : this.camera.zoom > 0.35 ? 500 : 1000
    const tl = this.screenToWorld({ x: 0, y: 0 })
    const br = this.screenToWorld({ x: this.width, y: this.height })
    const x0 = Math.floor(tl.x / step) * step
    const y0 = Math.floor(tl.y / step) * step
    for (let x = x0; x <= br.x; x += step) {
      const major = x % 1000 === 0
      g.moveTo(x, Math.max(0, tl.y)).lineTo(x, Math.min(MAP_H, br.y))
      g.stroke({ color: 0x1c7a4e, width: (major ? 1.2 : 0.7) / this.camera.zoom, alpha: major ? 0.42 : 0.2 })
    }
    for (let y = y0; y <= br.y; y += step) {
      const major = y % 1000 === 0
      g.moveTo(Math.max(0, tl.x), y).lineTo(Math.min(MAP_W, br.x), y)
      g.stroke({ color: 0x1c7a4e, width: (major ? 1.2 : 0.7) / this.camera.zoom, alpha: major ? 0.42 : 0.2 })
    }
    // 作戦海域の外周
    g.rect(0, 0, MAP_W, MAP_H).stroke({ color: COL.friend, width: 2 / this.camera.zoom, alpha: 0.5 })
    // 隅のコーナーマーク
    const c = 220
    const corners: [number, number, number, number][] = [
      [0, 0, 1, 1],
      [MAP_W, 0, -1, 1],
      [0, MAP_H, 1, -1],
      [MAP_W, MAP_H, -1, -1],
    ]
    for (const [cx, cy, sx, sy] of corners) {
      g.moveTo(cx, cy + sy * c).lineTo(cx, cy).lineTo(cx + sx * c, cy)
      g.stroke({ color: COL.friend, width: 3 / this.camera.zoom, alpha: 0.8 })
    }
  }

  // --- レーダースイープ（旗艦中心）

  private drawSweep() {
    const g = this.gSweep
    g.clear()
    const flag =
      this.world.units.find((u) => u.alive && u.side === 'blue' && u.kind === 'carrier') ??
      this.world.units.find((u) => u.alive && u.side === 'blue' && isShipClass(u.kind))
    if (!flag) return
    const spec = unitShipSpec(flag)
    this.sweepAngle = (this.sweepAngle + 0.012) % (Math.PI * 2)
    const r = spec.radar
    for (let i = 0; i < 10; i++) {
      const a = this.sweepAngle - i * 0.055
      g.moveTo(flag.x, flag.y).lineTo(flag.x + Math.cos(a) * r, flag.y + Math.sin(a) * r)
      g.stroke({ color: COL.friend, width: 2 / this.camera.zoom, alpha: 0.1 * (1 - i / 10) })
    }
    for (const rr of [r * 0.33, r * 0.66, r]) {
      g.circle(flag.x, flag.y, rr).stroke({ color: COL.friend, width: 1 / this.camera.zoom, alpha: 0.09 })
    }
  }

  // --- 射程/索敵レンジ

  private drawRanges() {
    const g = this.gRange
    g.clear()
    if (!this.view.showRanges) return
    for (const id of this.view.selected) {
      const u = this.world.getUnit(id)
      if (!u) continue
      if (isShipClass(u.kind)) {
        const s = unitShipSpec(u)
        if (s.gunRange > 0) this.dashedCircle(g, u.x, u.y, s.gunRange, COL.friend, 0.42)
        if (s.torpedo) this.dashedCircle(g, u.x, u.y, s.torpedo.range, COL.neutral, 0.3)
        this.dashedCircle(g, u.x, u.y, u.submerged ? s.sonar : s.radar, COL.friendDim, 0.28)
      } else {
        const s = PLANE_SPECS[u.kind as PlaneClass]
        this.dashedCircle(g, u.x, u.y, s.radar, COL.friendDim, 0.3)
      }
    }
  }

  private dashedCircle(g: Graphics, cx: number, cy: number, r: number, color: number, alpha: number) {
    const seg = Math.max(24, Math.min(140, Math.floor(r / 12)))
    for (let i = 0; i < seg; i += 2) {
      const a1 = (i / seg) * Math.PI * 2
      const a2 = ((i + 1) / seg) * Math.PI * 2
      g.moveTo(cx + Math.cos(a1) * r, cy + Math.sin(a1) * r)
      g.lineTo(cx + Math.cos(a2) * r, cy + Math.sin(a2) * r)
    }
    g.stroke({ color, width: 1.2 / this.camera.zoom, alpha })
  }

  // --- 針路線・命令線・ロスト接触

  private drawTracks() {
    const g = this.gTracks
    g.clear()
    const iz = 1 / this.camera.zoom

    // 機動部隊の隊形リンク
    for (const tf of this.world.taskForces) {
      if (tf.side !== 'blue') continue
      const m = this.world.tfMembers(tf)
      if (m.length < 2) continue
      const cx = m.reduce((s, u) => s + u.x, 0) / m.length
      const cy = m.reduce((s, u) => s + u.y, 0) / m.length
      for (const u of m) {
        g.moveTo(cx, cy).lineTo(u.x, u.y)
      }
      g.stroke({ color: COL.friendDim, width: 1 * iz, alpha: 0.22 })
      g.circle(cx, cy, 8 * iz).stroke({ color: COL.friendDim, width: 1 * iz, alpha: 0.4 })
    }

    // 航空部隊の編隊リンク（隊の外周を結ぶ）
    for (const ag of this.world.airGroups) {
      if (ag.side !== 'blue') continue
      const m = this.world.agMembers(ag)
      if (m.length < 2) continue
      const c = this.world.airGroupCenter(ag)
      for (const u of m) {
        g.moveTo(c.x, c.y).lineTo(u.x, u.y)
      }
      g.stroke({ color: COL.neutral, width: 1 * iz, alpha: 0.26 })
      const r = Math.max(...m.map((u) => dist(c, u))) + 40
      this.dashedCircle(g, c.x, c.y, r, COL.neutral, 0.22)
    }

    // 機動部隊は隊として動くので、命令線は旗艦（先頭艦）から1本だけ引く。
    // 隊内のどの艦を選んでいても旗艦の線を出す
    const tfFlagships = new Set<number>()
    for (const tf of this.world.taskForces) {
      const flag = tf.memberIds[0]
      if (flag == null) continue
      if (tf.memberIds.some((id) => this.view.selected.has(id))) tfFlagships.add(flag)
    }

    // 命令線
    for (const u of this.world.units) {
      if (!u.alive || u.side !== 'blue') continue
      const inTf = u.taskForceId != null
      const sel = inTf ? tfFlagships.has(u.id) : this.view.selected.has(u.id)
      if (!sel) continue
      const o = u.order
      if (o.type === 'move' || o.type === 'strike') {
        this.dashedLine(g, u.x, u.y, o.to.x, o.to.y, COL.friend, 0.5)
        g.moveTo(o.to.x - 10 * iz, o.to.y).lineTo(o.to.x + 10 * iz, o.to.y)
        g.moveTo(o.to.x, o.to.y - 10 * iz).lineTo(o.to.x, o.to.y + 10 * iz)
        g.stroke({ color: COL.friend, width: 1.4 * iz, alpha: 0.7 })
      } else if (o.type === 'attack') {
        const t = this.world.getUnit(o.targetId)
        if (t) this.dashedLine(g, u.x, u.y, t.x, t.y, COL.hostile, 0.6)
      } else if (o.type === 'patrol') {
        this.dashedCircle(g, o.center.x, o.center.y, o.radius, COL.friendDim, 0.35)
      } else if (o.type === 'rtb') {
        const t = o.homeId != null ? this.world.getUnit(o.homeId) : null
        if (t) this.dashedLine(g, u.x, u.y, t.x, t.y, COL.neutral, 0.4)
      }
    }

    // 司令部の作戦目標と、部隊ごとの個別目標
    const objective = this.world.hq.blue.objective
    if (objective) this.objectiveMark(g, objective, 'OBJECTIVE', 'hq', COL.neutral, 0.75)
    for (const tf of this.world.taskForces) {
      if (tf.side !== 'blue' || !tf.directive.point) continue
      this.objectiveMark(g, tf.directive.point, tf.name, `tf${tf.id}`, COL.friendDim, 0.55)
    }

    // ロストした敵接触（記憶）
    for (const c of this.world.contacts.blue.values()) {
      if (c.live) continue
      const age = this.world.time - c.seenAt
      const alpha = Math.max(0, 0.5 - age / 90)
      if (alpha <= 0.02) continue
      const r = 14 * iz
      g.moveTo(c.x, c.y - r).lineTo(c.x + r, c.y).lineTo(c.x, c.y + r).lineTo(c.x - r, c.y).lineTo(c.x, c.y - r)
      g.stroke({ color: COL.hostileDim, width: 1.2 * iz, alpha })
      this.label(`lost${c.unitId}`, `LOST ${Math.floor(age)}s`, c.x + r + 4 * iz, c.y - 8 * iz, COL.hostileDim, alpha, 11.5)
    }
  }

  /** 作戦目標のマーク（照準環と十字） */
  private objectiveMark(g: Graphics, p: Vec2, text: string, key: string, color: number, alpha: number) {
    const iz = 1 / this.camera.zoom
    const r = 26 * iz
    this.dashedCircle(g, p.x, p.y, r, color, alpha)
    for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as [number, number][]) {
      g.moveTo(p.x + dx * r * 0.5, p.y + dy * r * 0.5).lineTo(p.x + dx * r * 1.5, p.y + dy * r * 1.5)
    }
    g.stroke({ color, width: 1.4 * iz, alpha })
    this.label(`obj:${key}`, text, p.x + r * 1.7, p.y - r, color, alpha, 12)
  }

  private dashedLine(g: Graphics, x1: number, y1: number, x2: number, y2: number, color: number, alpha: number) {
    const d = Math.hypot(x2 - x1, y2 - y1)
    const dash = 14 / this.camera.zoom
    const n = Math.max(1, Math.floor(d / (dash * 2)))
    const ux = (x2 - x1) / d
    const uy = (y2 - y1) / d
    for (let i = 0; i < n; i++) {
      const a = i * dash * 2
      g.moveTo(x1 + ux * a, y1 + uy * a).lineTo(x1 + ux * (a + dash), y1 + uy * (a + dash))
    }
    g.stroke({ color, width: 1.2 / this.camera.zoom, alpha })
  }

  // --- 爆発・曳光・魚雷

  private drawEffects() {
    const g = this.gFx
    g.clear()
    const iz = 1 / this.camera.zoom

    for (const p of this.world.projectiles) {
      const friendly = p.side === 'blue'
      const col = friendly ? COL.friend : COL.hostile
      if (p.kind === 'shell') {
        const len = 10 * iz
        const a = Math.atan2(p.vy, p.vx)
        g.moveTo(p.x, p.y).lineTo(p.x - Math.cos(a) * len, p.y - Math.sin(a) * len)
        g.stroke({ color: col, width: 1.6 * iz, alpha: 0.9 })
      } else if (p.kind === 'torpedo') {
        const a = Math.atan2(p.vy, p.vx)
        const len = 26 * iz
        g.moveTo(p.x, p.y).lineTo(p.x - Math.cos(a) * len, p.y - Math.sin(a) * len)
        g.stroke({ color: col, width: 1 * iz, alpha: 0.45 })
        g.circle(p.x, p.y, 2.5 * iz).stroke({ color: col, width: 1.2 * iz, alpha: 0.9 })
      }
    }

    for (const e of this.world.effects) {
      const k = e.t / e.life
      const col = e.side === 'blue' ? COL.friend : COL.hostile
      if (e.kind === 'blast') {
        for (let i = 0; i < 3; i++) {
          const r = e.size * (0.25 + k * (1 + i * 0.35))
          g.circle(e.x, e.y, r).stroke({ color: col, width: (2 - i * 0.5) * iz, alpha: (1 - k) * (0.8 - i * 0.22) })
        }
        // 破片
        for (let i = 0; i < 6; i++) {
          const a = (i / 6) * Math.PI * 2 + e.x
          const r0 = e.size * 0.3 * (1 + k)
          const r1 = r0 + e.size * 0.4 * (1 - k)
          g.moveTo(e.x + Math.cos(a) * r0, e.y + Math.sin(a) * r0).lineTo(e.x + Math.cos(a) * r1, e.y + Math.sin(a) * r1)
        }
        g.stroke({ color: col, width: 1.2 * iz, alpha: (1 - k) * 0.6 })
      } else if (e.kind === 'tracer' && e.x2 != null && e.y2 != null) {
        g.moveTo(e.x, e.y).lineTo(e.x2, e.y2)
        g.stroke({ color: col, width: 1 * iz, alpha: (1 - k) * 0.5 })
      } else if (e.kind === 'splash') {
        const r = e.size * (0.5 + k)
        g.moveTo(e.x - r, e.y).lineTo(e.x + r, e.y)
        g.moveTo(e.x, e.y - r).lineTo(e.x, e.y + r)
        g.stroke({ color: col, width: 1.2 * iz, alpha: (1 - k) * 0.7 })
      }
    }
  }

  // --- ユニット本体

  private drawUnits() {
    const g = this.gUnits
    g.clear()
    const iz = 1 / this.camera.zoom

    for (const u of this.world.units) {
      if (!u.alive) continue
      const friendly = u.side === 'blue'
      if (!friendly && !this.world.detected.blue.has(u.id)) continue
      const col = friendly ? COL.friend : COL.hostile
      const selected = this.view.selected.has(u.id)
      const hovered = this.view.hoverId === u.id

      const isShip = isShipClass(u.kind)
      const len = isShip ? unitShipSpec(u).length : PLANE_SPECS[u.kind as PlaneClass].length * 1.35
      const shapes = UNIT_SHAPES[u.kind]
      const cos = Math.cos(u.angle)
      const sin = Math.sin(u.angle)
      // ズームアウト時も潰れないよう最小サイズを確保（航空機は艦艇より小さく）
      const scale = Math.max(len, (isShip ? 26 : 14) * iz)

      const submerged = u.kind === 'submarine' && u.submerged
      const alpha = submerged ? 0.5 : 1

      for (const poly of shapes) {
        const pts = poly.pts
        for (let i = 0; i < pts.length; i++) {
          const p = pts[i]!
          const px = p[0]! * scale
          const py = p[1]! * scale
          const wx = u.x + px * cos - py * sin
          const wy = u.y + px * sin + py * cos
          if (i === 0) g.moveTo(wx, wy)
          else g.lineTo(wx, wy)
        }
        if (poly.closed) {
          const p0 = pts[0]!
          const wx = u.x + p0[0]! * scale * cos - p0[1]! * scale * sin
          const wy = u.y + p0[0]! * scale * sin + p0[1]! * scale * cos
          g.lineTo(wx, wy)
        }
      }
      // グロー（太く薄く） → 本線
      g.stroke({ color: col, width: 4 * iz, alpha: 0.13 * alpha })
      for (const poly of shapes) {
        const pts = poly.pts
        for (let i = 0; i < pts.length; i++) {
          const p = pts[i]!
          const px = p[0]! * scale
          const py = p[1]! * scale
          const wx = u.x + px * cos - py * sin
          const wy = u.y + px * sin + py * cos
          if (i === 0) g.moveTo(wx, wy)
          else g.lineTo(wx, wy)
        }
        if (poly.closed) {
          const p0 = pts[0]!
          const wx = u.x + p0[0]! * scale * cos - p0[1]! * scale * sin
          const wy = u.y + p0[0]! * scale * sin + p0[1]! * scale * cos
          g.lineTo(wx, wy)
        }
      }
      g.stroke({ color: col, width: 1.5 * iz, alpha })

      // 速度ベクトル
      if (u.speed > 1) {
        const vlen = u.speed * 2.2
        g.moveTo(u.x + cos * scale * 0.5, u.y + sin * scale * 0.5)
          .lineTo(u.x + cos * (scale * 0.5 + vlen), u.y + sin * (scale * 0.5 + vlen))
        g.stroke({ color: col, width: 1 * iz, alpha: 0.45 })
      }

      // 潜航マーカー
      if (submerged) {
        const r = scale * 0.62
        for (let i = 0; i < 3; i++) {
          const yy = u.y + (i - 1) * 5 * iz
          g.moveTo(u.x - r, yy).lineTo(u.x - r + 6 * iz, yy)
          g.moveTo(u.x + r - 6 * iz, yy).lineTo(u.x + r, yy)
        }
        g.stroke({ color: col, width: 1 * iz, alpha: 0.5 })
      }

      // 選択ブラケット
      if (selected || hovered) {
        const r = scale * 0.75 + 8 * iz
        const c = r * 0.45
        const quads: [number, number][] = [[1, 1], [1, -1], [-1, 1], [-1, -1]]
        for (const [sx, sy] of quads) {
          g.moveTo(u.x + sx * r, u.y + sy * (r - c))
            .lineTo(u.x + sx * r, u.y + sy * r)
            .lineTo(u.x + sx * (r - c), u.y + sy * r)
        }
        g.stroke({ color: col, width: (selected ? 2 : 1.2) * iz, alpha: selected ? 0.95 : 0.5 })
      }

      // 損傷バー
      const hpRatio = u.hp / u.maxHp
      if (hpRatio < 0.999) {
        const bw = scale * 0.9
        const by = u.y + scale * 0.62 + 6 * iz
        g.moveTo(u.x - bw / 2, by).lineTo(u.x + bw / 2, by)
        g.stroke({ color: col, width: 1 * iz, alpha: 0.25 })
        g.moveTo(u.x - bw / 2, by).lineTo(u.x - bw / 2 + bw * hpRatio, by)
        g.stroke({ color: hpRatio < 0.34 ? COL.hostile : col, width: 2.4 * iz, alpha: 0.9 })
      }

      // ラベル
      if (this.camera.zoom > 0.3) {
        const lx = u.x + scale * 0.6
        const ly = u.y - scale * 0.55
        if (friendly) {
          const code = isShip ? unitShipSpec(u).code : PLANE_SPECS[u.kind as PlaneClass].code
          const extra = isPlaneClass(u.kind) ? ` x${u.count}` : ''
          this.label(`u${u.id}`, `${code} ${u.name}${extra}`, lx, ly, col, 0.85, 12.5)
        } else {
          const code = isShip ? unitShipSpec(u).code : PLANE_SPECS[u.kind as PlaneClass].code
          this.label(`u${u.id}`, `?${code}`, lx, ly, col, 0.8, 12.5)
        }
      }
    }
  }

  // --- 画面固定 UI（選択矩形・スケール・方位）

  private drawUi() {
    const g = this.gUi
    g.clear()
    const w = this.width
    const h = this.height

    // 選択矩形
    const ds = this.view.dragStart
    const dn = this.view.dragNow
    if (ds && dn && Math.hypot(dn.x - ds.x, dn.y - ds.y) > 4) {
      const x = Math.min(ds.x, dn.x)
      const y = Math.min(ds.y, dn.y)
      const bw = Math.abs(dn.x - ds.x)
      const bh = Math.abs(dn.y - ds.y)
      g.rect(x, y, bw, bh).stroke({ color: COL.friend, width: 1, alpha: 0.8 })
      g.rect(x, y, bw, bh).fill({ color: COL.friend, alpha: 0.05 })
    }

    // 十字の照準マーク（画面中心）
    g.moveTo(w / 2 - 10, h / 2).lineTo(w / 2 - 3, h / 2)
    g.moveTo(w / 2 + 3, h / 2).lineTo(w / 2 + 10, h / 2)
    g.moveTo(w / 2, h / 2 - 10).lineTo(w / 2, h / 2 - 3)
    g.moveTo(w / 2, h / 2 + 3).lineTo(w / 2, h / 2 + 10)
    g.stroke({ color: COL.friend, width: 1, alpha: 0.25 })

    // 外枠
    g.rect(6, 6, w - 12, h - 12).stroke({ color: COL.friend, width: 1, alpha: 0.28 })

    // スケールバー
    const target = 140
    const worldLen = target / this.camera.zoom
    const nice = niceRound(worldLen)
    const px = nice * this.camera.zoom
    const bx = 22
    const by = h - 26
    g.moveTo(bx, by).lineTo(bx + px, by)
    g.moveTo(bx, by - 5).lineTo(bx, by + 5)
    g.moveTo(bx + px, by - 5).lineTo(bx + px, by + 5)
    g.stroke({ color: COL.friend, width: 1.2, alpha: 0.6 })
    this.uiLabel('scale', `${nice} nm`, bx + px + 8, by - 8, COL.friend, 0.6, 12.5)

    // 方位（上が北）
    this.uiLabel('north', 'N', 22, 18, COL.friend, 0.5, 14)
  }

  private drawMinimap() {
    const g = this.gMinimap
    g.clear()
    const r = this.minimapRect()
    g.rect(r.x, r.y, r.w, r.h).fill({ color: 0x001a0c, alpha: 0.72 })
    g.rect(r.x, r.y, r.w, r.h).stroke({ color: COL.friend, width: 1, alpha: 0.55 })
    const sx = r.w / MAP_W
    const sy = r.h / MAP_H
    for (const u of this.world.units) {
      if (!u.alive || isPlaneClass(u.kind)) continue
      const friendly = u.side === 'blue'
      if (!friendly && !this.world.detected.blue.has(u.id)) continue
      const px = r.x + u.x * sx
      const py = r.y + u.y * sy
      const size = u.kind === 'carrier' || u.kind === 'battleship' ? 2.6 : 1.6
      g.rect(px - size / 2, py - size / 2, size, size).fill({ color: friendly ? COL.friend : COL.hostile, alpha: 0.95 })
    }
    // 表示範囲
    const tl = this.screenToWorld({ x: 0, y: 0 })
    const br = this.screenToWorld({ x: this.width, y: this.height })
    g.rect(r.x + Math.max(0, tl.x) * sx, r.y + Math.max(0, tl.y) * sy, (Math.min(MAP_W, br.x) - Math.max(0, tl.x)) * sx, (Math.min(MAP_H, br.y) - Math.max(0, tl.y)) * sy)
      .stroke({ color: COL.friend, width: 1, alpha: 0.7 })
  }

  // --- テキスト

  private label(key: string, text: string, wx: number, wy: number, color: number, alpha: number, size: number) {
    const t = this.getText(key, this.labelLayer, size, color)
    if (t.text !== text) t.text = text
    t.visible = true
    t.alpha = alpha
    t.position.set(wx, wy)
    t.scale.set(1 / this.camera.zoom)
    t.style.fill = color
    this.usedLabels.add(key)
  }

  private uiLabel(key: string, text: string, x: number, y: number, color: number, alpha: number, size: number) {
    const t = this.getText(`ui:${key}`, this.uiLayer, size, color)
    if (t.text !== text) t.text = text
    t.visible = true
    t.alpha = alpha
    t.position.set(x, y)
    t.scale.set(1)
    this.usedLabels.add(`ui:${key}`)
  }

  private getText(key: string, parent: Container, size: number, color: number) {
    let t = this.labels.get(key)
    if (!t) {
      t = new Text({
        text: '',
        style: new TextStyle({
          fill: color,
          fontFamily: 'DSEG, "Share Tech Mono", "SFMono-Regular", Menlo, monospace',
          fontSize: size,
          letterSpacing: 1,
        }),
      })
      t.resolution = 2
      parent.addChild(t)
      this.labels.set(key, t)
    }
    return t
  }
}

function clamp(v: number, lo: number, hi: number) {
  return v < lo ? lo : v > hi ? hi : v
}

function niceRound(v: number) {
  const pow = Math.pow(10, Math.floor(Math.log10(v)))
  const n = v / pow
  const c = n < 1.5 ? 1 : n < 3.5 ? 2 : n < 7.5 ? 5 : 10
  return c * pow
}
