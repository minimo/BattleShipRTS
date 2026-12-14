import { computed, ref } from 'vue'
import { CRTRenderer, type ViewState } from '~/game/render/renderer'
import {
  START_POINTS,
  autoPlan,
  defaultPlan,
  emptyPlan,
  hangarCapacity,
  hangarFree,
  hangarTotal,
  makeForce,
  makeShip,
  nextUid,
  planCarriers,
  planCost,
  planWingCount,
  type FleetPlan,
  type ForceType,
  type PlannedShip,
  type PlannedWing,
} from '~/game/plan'
import { setupScenario } from '~/game/scenario'
import {
  AIR_MISSIONS,
  FLEET_MISSIONS,
  HQ_MISSIONS,
  MISSION_DESC,
  MISSION_LABEL,
  ROE_DESC,
  ROE_LABEL,
  SUB_MISSIONS,
  type Doctrine,
  type Mission,
  type Roe,
} from '~/game/command'
import { PLANE_COST, resolveShipType } from '~/game/shiptypes'
import { ALL_PLANE_CLASSES, PLANE_SPECS, isPlaneClass, isShipClass } from '~/game/specs'
import { unitShipSpec } from '~/game/shiptypes'
import type { PlaneClass, ShipClass, ShipTypeId, Vec2 } from '~/game/types'
import {
  AIR_FORMATION_LABEL,
  FORMATION_DESC,
  FORMATION_LABEL,
  FORMATION_ORDER,
  MAP_H,
  MAP_W,
  World,
  damageSummary,
  type AirGroup,
  type TfFormation,
  type Unit,
} from '~/game/world'

/** 固定タイムステップ (sec) */
const STEP = 1 / 30

interface GameStore {
  world: World
  renderer: CRTRenderer | null
}

const store: GameStore = { world: null as unknown as World, renderer: null }

const uiTick = ref(0)
const selectedIds = ref<number[]>([])
const paused = ref(false)
const speed = ref(1)
const showRanges = ref(true)
const persistence = ref(true)
const ready = ref(false)
/** ボタンを押さずに範囲選択している最中か（HUD表示用） */
const boxSelecting = ref(false)
/**
 * 範囲選択モードの明示的な武装。
 * トラックパッドのダブルタップ＆ドラッグは OS が「左ボタン長押しドラッグ」に変換してしまい、
 * 通常の左ドラッグと区別できないため、B キー／HUDボタンで切り替えられるようにしている。
 */
const boxArmed = ref(false)

/**
 * 地点指定モード。
 * 「目標地点」ボタンを押すと立ち、次にマップをクリックしたところが
 * 司令部の作戦目標／部隊の個別目標になる。
 */
const pickMode = ref<null | { kind: 'hq' } | { kind: 'tf'; id: number; name: string } | { kind: 'ag'; id: number; name: string }>(
  null,
)

/** 開いているダイアログ。開いている間はゲーム時間を止める */
const modal = ref<null | { type: 'form'; carrierId: number } | { type: 'sortie' }>(null)

/** 'setup' = 初期設定（編成）画面、'battle' = 作戦中 */
const phase = ref<'setup' | 'battle'>('setup')
/** 編成計画。作戦開始時にこの内容で艦隊が編成される */
const plan = ref<FleetPlan>(defaultPlan())
/** カタログから艦を追加する先の部隊 */
const activeForceUid = ref<number>(plan.value.forces[0]?.uid ?? 0)

const view: ViewState = {
  selected: new Set<number>(),
  hoverId: null,
  dragStart: null,
  dragNow: null,
  showRanges: true,
  persistence: true,
  followId: null,
}

function syncSelection() {
  view.selected = new Set(selectedIds.value)
}

export function useGame() {
  const world = () => store.world

  // ------------------------------------------------------------ 初期化

  async function init(host: HTMLElement) {
    store.world = setupScenario(plan.value)
    const r = new CRTRenderer(store.world, view)
    await r.init(host)
    store.renderer = r
    r.focusOwnFleet()
    bindInput(host, r)
    ready.value = true
    startLoop()
  }

  function dispose() {
    stopLoop()
    detachInput()
    store.renderer?.destroy()
    store.renderer = null
    ready.value = false
  }

  /** 同じ編成でもう一度 */
  function restart() {
    stopLoop()
    selectedIds.value = []
    syncSelection()
    modal.value = null
    store.world = setupScenario(plan.value)
    if (store.renderer) {
      store.renderer.world = store.world
      store.renderer.focusOwnFleet()
    }
    paused.value = false
    startLoop()
  }

  // ------------------------------------------------------------ 初期設定（編成）

  /** 編成を確定して作戦を開始する */
  function startOperation() {
    if (!canStart.value) return
    phase.value = 'battle'
  }

  /** 編成画面へ戻る（作戦中の艦隊は破棄される） */
  function returnToSetup() {
    phase.value = 'setup'
    selectedIds.value = []
    syncSelection()
    modal.value = null
  }

  const pointsUsed = computed(() => planCost(plan.value))
  const pointsLeft = computed(() => START_POINTS - pointsUsed.value)
  /** 1隻でもあれば出撃できる */
  const canStart = computed(() => plan.value.forces.some((f) => f.ships.length > 0) && pointsLeft.value >= 0)

  function findForce(uid: number) {
    return plan.value.forces.find((f) => f.uid === uid) ?? null
  }

  function findPlannedShip(uid: number): PlannedShip | null {
    for (const f of plan.value.forces) {
      const s = f.ships.find((x) => x.uid === uid)
      if (s) return s
    }
    return null
  }

  /** カタログから艦を追加する。ポイント不足なら何もしない */
  function addShip(typeId: ShipTypeId, forceUid = activeForceUid.value): boolean {
    const t = resolveShipType(typeId)
    const force = findForce(forceUid) ?? plan.value.forces[0]
    if (!force) return false
    if (t.cost > pointsLeft.value) return false
    force.ships.push(makeShip(t.id))
    return true
  }

  function removeShip(shipUid: number) {
    for (const f of plan.value.forces) {
      const i = f.ships.findIndex((s) => s.uid === shipUid)
      if (i >= 0) {
        f.ships.splice(i, 1)
        return
      }
    }
  }

  function addForce(type: ForceType) {
    const n = plan.value.forces.filter((f) => f.type === type).length + 1
    const f = makeForce(type, type === 'sub' ? `第${n}潜水戦隊` : `第${n}機動部隊`)
    plan.value.forces.push(f)
    activeForceUid.value = f.uid
  }

  function removeForce(uid: number) {
    const i = plan.value.forces.findIndex((f) => f.uid === uid)
    if (i < 0) return
    plan.value.forces.splice(i, 1)
    if (activeForceUid.value === uid) activeForceUid.value = plan.value.forces[0]?.uid ?? 0
  }

  function renameForce(uid: number, name: string) {
    const f = findForce(uid)
    if (f) f.name = name.slice(0, 16) || f.name
  }

  /** 空母の艦載機を増減する。定員とポイント、編成済み航空隊の割当分の範囲に収める */
  function addPlane(shipUid: number, kind: PlaneClass, delta: number) {
    const ship = findPlannedShip(shipUid)
    if (!ship) return
    if (delta > 0) {
      const cap = hangarCapacity(ship)
      if (hangarTotal(ship) + delta > cap) return
      if (PLANE_COST[kind] * delta > pointsLeft.value) return
      ship.extraAir[kind] += delta
    } else {
      // 航空隊に割り当て済みの機体は降ろせない
      const free = hangarFree(ship)[kind]
      const room = Math.min(ship.extraAir[kind], free)
      ship.extraAir[kind] -= Math.min(-delta, room)
    }
  }

  /** 定員いっぱいまで買えるだけ積む */
  function fillHangar(shipUid: number, kind: PlaneClass) {
    const ship = findPlannedShip(shipUid)
    if (!ship) return
    const room = hangarCapacity(ship) - hangarTotal(ship)
    const afford = Math.floor(pointsLeft.value / PLANE_COST[kind])
    const n = Math.max(0, Math.min(room, afford))
    if (n > 0) ship.extraAir[kind] += n
  }

  // ---- 出撃前の航空隊（編成画面の航空部隊タブ）

  /**
   * 格納庫の機体から航空隊を編成する。
   * 作戦開始時には母艦の甲板で待機した状態から始まる。
   */
  function formPlanWing(shipUid: number, planes: Partial<Record<PlaneClass, number>>, name?: string) {
    const ship = findPlannedShip(shipUid)
    if (!ship) return null
    const free = hangarFree(ship)
    const req = { fighter: 0, patrol: 0, bomber: 0 } as Record<PlaneClass, number>
    for (const k of ALL_PLANE_CLASSES) req[k] = Math.max(0, Math.min(free[k], Math.floor(planes[k] ?? 0)))
    if (ALL_PLANE_CLASSES.reduce((s, k) => s + req[k], 0) <= 0) return null
    const wing: PlannedWing = {
      uid: nextUid(),
      name: name || `第${planWingCount(plan.value) + 1}航空隊`,
      planes: req,
    }
    ship.wings.push(wing)
    return wing
  }

  /** 編成を解いて機体を格納庫へ戻す */
  function removePlanWing(shipUid: number, wingUid: number) {
    const ship = findPlannedShip(shipUid)
    if (!ship) return
    const i = ship.wings.findIndex((w) => w.uid === wingUid)
    if (i >= 0) ship.wings.splice(i, 1)
  }

  function renamePlanWing(shipUid: number, wingUid: number, name: string) {
    const w = findPlannedShip(shipUid)?.wings.find((x) => x.uid === wingUid)
    if (w) w.name = name.slice(0, 16) || w.name
  }

  function resetPlan() {
    plan.value = defaultPlan()
    activeForceUid.value = plan.value.forces[0]?.uid ?? 0
  }

  function clearPlan() {
    plan.value = emptyPlan()
    activeForceUid.value = plan.value.forces[0]?.uid ?? 0
  }

  /** おまかせ編成。残ポイントをすべて使い切る */
  function autoFillPlan() {
    plan.value = autoPlan(START_POINTS)
    activeForceUid.value = plan.value.forces[0]?.uid ?? 0
  }

  /** 編成画面の航空部隊タブに出す空母の一覧 */
  const planCarrierList = computed(() =>
    planCarriers(plan.value).map(({ force, ship }) => ({
      uid: ship.uid,
      forceName: force.name,
      spec: resolveShipType(ship.type),
      extraAir: ship.extraAir,
      total: hangarTotal(ship),
      capacity: hangarCapacity(ship),
      /** 航空隊に割り当てていない機体 */
      free: hangarFree(ship),
      wings: ship.wings,
    })),
  )

  // ------------------------------------------------------------ ループ

  let raf = 0
  let last = 0
  let acc = 0
  let uiAcc = 0

  function startLoop() {
    last = performance.now()
    const loop = (now: number) => {
      raf = requestAnimationFrame(loop)
      const dt = Math.min(0.25, (now - last) / 1000)
      last = now
      view.showRanges = showRanges.value
      view.persistence = persistence.value
      // ダイアログを開いている間は時間を止める（手動の一時停止とは独立）
      if (!paused.value && !modal.value && !store.world.gameOver) {
        acc += dt * speed.value
        let guard = 0
        while (acc >= STEP && guard++ < 12) {
          store.world.update(STEP)
          acc -= STEP
        }
      }
      handleKeyPan(dt)
      uiAcc += dt
      if (uiAcc > 0.12) {
        uiAcc = 0
        // 死んだユニットを選択から外す
        const alive = selectedIds.value.filter((id) => store.world.getUnit(id))
        if (alive.length !== selectedIds.value.length) {
          selectedIds.value = alive
          syncSelection()
        }
        uiTick.value++
      }
    }
    raf = requestAnimationFrame(loop)
  }

  function stopLoop() {
    if (raf) cancelAnimationFrame(raf)
    raf = 0
  }

  // ------------------------------------------------------------ 入力

  const keys = new Set<string>()
  let panDrag: { x: number; y: number } | null = null
  let downPos: Vec2 | null = null
  /** ダブルクリック直後の一定時間だけ「次のドラッグは範囲選択」に切り替える */
  let boxArmedAt = 0
  /** 直前の左ボタン操作がドラッグだったか（ドラッグ終わりの dblclick では武装しない） */
  let lastWasDrag = false
  const BOX_ARM_MS = 1500
  /**
   * ボタンを押し続けずに範囲選択する「粘着モード」の始点。
   * タッチパッドのタップはボタンが押しっぱなしにならないため、
   * ダブルタップ → 指を動かす → タップで確定、という操作を可能にする。
   */
  let stickyBox: Vec2 | null = null
  /** 自前のダブルクリック判定用 */
  let lastClickAt = 0
  let lastClickPos: Vec2 | null = null
  /** いま押している左ボタンが範囲選択モードで始まったか */
  let armedDown = false

  function cancelStickyBox() {
    stickyBox = null
    view.dragStart = null
    view.dragNow = null
    boxSelecting.value = false
  }

  /** 範囲選択モードの ON/OFF。B キーと HUD ボタンから使う */
  function toggleBoxSelect() {
    if (boxArmed.value || stickyBox) {
      boxArmed.value = false
      cancelStickyBox()
    } else {
      boxArmed.value = true
    }
  }
  let hostEl: HTMLElement | null = null
  const listeners: [string, EventListener][] = []
  const winListeners: [string, EventListener][] = []

  function bindInput(host: HTMLElement, r: CRTRenderer) {
    hostEl = host
    const rectPos = (e: MouseEvent): Vec2 => {
      const b = host.getBoundingClientRect()
      return { x: e.clientX - b.left, y: e.clientY - b.top }
    }

    const on = (type: string, fn: (e: any) => void, target: 'host' | 'win' = 'host') => {
      const l = fn as EventListener
      if (target === 'host') {
        host.addEventListener(type, l, { passive: type !== 'wheel' && type !== 'contextmenu' })
        listeners.push([type, l])
      } else {
        window.addEventListener(type, l)
        winListeners.push([type, l])
      }
    }

    on('contextmenu', (e: MouseEvent) => e.preventDefault())

    const onMinimap = (p: Vec2) => {
      const mm = r.minimapRect()
      return p.x >= mm.x && p.x <= mm.x + mm.w && p.y >= mm.y && p.y <= mm.y + mm.h
    }

    const beginStickyBox = (p: Vec2) => {
      if (onMinimap(p)) return
      boxArmedAt = performance.now()
      stickyBox = p
      view.dragStart = p
      view.dragNow = p
      boxSelecting.value = true
    }

    // ダブルクリック／ダブルタップで範囲選択を開始する。
    // マウスなら押し直してドラッグ、タッチパッドなら指を動かして再タップで確定できる。
    // ブラウザの dblclick に頼らず mouseup 側でも自前判定するため、ここは保険。
    on('dblclick', (e: MouseEvent) => {
      if (lastWasDrag) {
        boxArmedAt = 0
        return
      }
      if (!stickyBox) beginStickyBox(rectPos(e))
    })

    on('mousedown', (e: MouseEvent) => {
      const p = rectPos(e)
      if (stickyBox && e.button === 0) {
        const spread = Math.hypot(p.x - stickyBox.x, p.y - stickyBox.y)
        if (spread > 6) {
          // 粘着モードで矩形が開いている:このクリックで確定する
          const inside = r.unitsInRect(stickyBox, p, 'blue')
          setSelection(inside.map((u) => u.id), e.ctrlKey || e.metaKey)
          cancelStickyBox()
          boxArmedAt = 0
          return
        }
        // まだ広がっていなければ通常処理へ（押したままのドラッグ選択に移行できる）
        cancelStickyBox()
      }
      if (e.button === 1 || (e.button === 0 && keys.has(' '))) {
        panDrag = { x: e.clientX, y: e.clientY }
        return
      }
      if (e.button === 0) {
        // ミニマップ上なら視点移動
        const mm = r.minimapRect()
        if (p.x >= mm.x && p.x <= mm.x + mm.w && p.y >= mm.y && p.y <= mm.y + mm.h) {
          const to = { x: ((p.x - mm.x) / mm.w) * MAP_W, y: ((p.y - mm.y) / mm.h) * MAP_H }
          if (pickMode.value) applyPick(to)
          else r.centerOn(to)
          return
        }
        // 目標地点の指定中は、クリックした先が指令の目標になる
        if (pickMode.value) {
          applyPick(r.screenToWorld(p))
          return
        }
        downPos = p
        // B キー／HUDボタンでの明示的な武装、ダブルクリックの2回目を押したままドラッグ、
        // またはダブルクリック直後の押し直しドラッグ
        const armed =
          boxArmed.value || e.detail >= 2 || performance.now() - boxArmedAt < BOX_ARM_MS
        boxArmedAt = 0
        armedDown = armed
        if (e.shiftKey || armed) {
          // 範囲選択
          view.dragStart = p
          view.dragNow = p
        } else {
          // 左ドラッグ:視点移動
          panDrag = { x: e.clientX, y: e.clientY }
        }
      }
    })

    on('mousemove', (e: MouseEvent) => {
      const p = rectPos(e)
      if (panDrag) {
        r.panBy(-(e.clientX - panDrag.x), -(e.clientY - panDrag.y))
        panDrag = { x: e.clientX, y: e.clientY }
        return
      }
      if (view.dragStart) view.dragNow = p
      const hit = r.pickUnit(p)
      view.hoverId = hit ? hit.id : null
    })

    on('mouseup', (e: MouseEvent) => {
      if (e.button === 1) {
        panDrag = null
        return
      }
      if (e.button === 2) {
        // 粘着モード中の右クリックは範囲選択のキャンセル
        if (stickyBox) {
          cancelStickyBox()
          return
        }
        issueOrderAt(rectPos(e), e.shiftKey)
        return
      }
      if (e.button !== 0) return
      panDrag = null
      const p = rectPos(e)
      const start = downPos
      const boxing = view.dragStart != null
      view.dragStart = null
      view.dragNow = null
      downPos = null
      if (!start) return
      const moved = Math.hypot(p.x - start.x, p.y - start.y)
      lastWasDrag = moved > 6
      const wasArmed = armedDown
      armedDown = false
      if (moved > 6) {
        // 範囲選択モードのドラッグのみ。通常ドラッグは視点移動なので何もしない
        if (boxing) {
          const inside = r.unitsInRect(start, p, 'blue')
          setSelection(inside.map((u) => u.id), e.ctrlKey || e.metaKey)
          boxArmed.value = false
        }
      } else if (wasArmed && !e.shiftKey) {
        // 武装中のタップ（動かさず離した）:粘着モードを開始し、次のクリックで確定させる
        beginStickyBox(p)
        boxArmed.value = false
      } else {
        const hit = r.pickUnit(p)
        if (!hit) {
          if (!e.shiftKey) setSelection([], false)
        } else if (hit.side === 'blue') {
          // 部隊所属のユニットは Ctrl でなければ部隊ごと選択
          if (hit.taskForceId != null && !e.ctrlKey && !e.metaKey) {
            const tf = store.world.taskForces.find((t) => t.id === hit.taskForceId)
            setSelection(tf ? tf.memberIds.slice() : [hit.id], e.shiftKey)
          } else if (hit.airGroupId != null && !e.ctrlKey && !e.metaKey) {
            const ag = store.world.airGroups.find((g) => g.id === hit.airGroupId)
            setSelection(ag ? ag.memberIds.slice() : [hit.id], e.shiftKey)
          } else {
            setSelection([hit.id], e.shiftKey)
          }
        } else {
          setSelection([hit.id], false)
        }
        // ブラウザの dblclick / e.detail に頼らない自前のダブルクリック判定。
        // タッチパッドのタップでも確実に範囲選択モードへ入れるようにする。
        const now = performance.now()
        const isDouble =
          !!lastClickPos &&
          now - lastClickAt < 600 &&
          Math.hypot(p.x - lastClickPos.x, p.y - lastClickPos.y) < 12
        lastClickAt = isDouble ? 0 : now
        lastClickPos = p
        if (isDouble) beginStickyBox(p)
      }
    })

    on('mouseleave', () => {
      panDrag = null
      cancelStickyBox()
      downPos = null
    })

    on('wheel', (e: WheelEvent) => {
      e.preventDefault()
      const b = host.getBoundingClientRect()
      r.zoomAt({ x: e.clientX - b.left, y: e.clientY - b.top }, e.deltaY < 0 ? 1.14 : 1 / 1.14)
    })

    on('keydown', (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT') return
      // ダイアログ表示中は Esc で閉じるだけ
      if (modal.value) {
        if (e.key === 'Escape') closeModal()
        return
      }
      keys.add(e.key.toLowerCase())
      if (e.key.toLowerCase() === 'b') {
        toggleBoxSelect()
        return
      }
      if (e.key === ' ') {
        e.preventDefault()
        paused.value = !paused.value
      } else if (e.key === 'Escape') {
        if (pickMode.value) {
          pickMode.value = null
          uiTick.value++
        } else if (stickyBox || boxArmed.value) {
          boxArmed.value = false
          cancelStickyBox()
        } else setSelection([], false)
      } else if (e.key.toLowerCase() === 'g') {
        formTaskForce()
      } else if (e.key.toLowerCase() === 'r') {
        showRanges.value = !showRanges.value
      } else if (e.key.toLowerCase() === 'x') {
        dive()
      } else if (e.key.toLowerCase() === 'h') {
        stop()
      } else if (/^Digit[1-9]$/.test(e.code)) {
        // 数字キーで機動部隊、Shift+数字で航空部隊を選択
        const idx = Number(e.code.slice(5)) - 1
        if (e.shiftKey) {
          const ag = store.world.airGroups.filter((g) => g.side === 'blue')[idx]
          if (ag) selectAirGroup(ag.id)
        } else {
          const tf = store.world.taskForces.filter((t) => t.side === 'blue')[idx]
          if (tf) selectTaskForce(tf.id)
        }
      }
    }, 'win')

    on('keyup', (e: KeyboardEvent) => keys.delete(e.key.toLowerCase()), 'win')
    on('blur', () => keys.clear(), 'win')
  }

  function detachInput() {
    if (hostEl) for (const [t, l] of listeners) hostEl.removeEventListener(t, l)
    for (const [t, l] of winListeners) {
      window.removeEventListener(t, l)
      window.removeEventListener(t, l, true)
    }
    listeners.length = 0
    winListeners.length = 0
    hostEl = null
  }

  function handleKeyPan(dt: number) {
    const r = store.renderer
    if (!r) return
    const v = 900 * dt
    let dx = 0
    let dy = 0
    if (keys.has('a') || keys.has('arrowleft')) dx -= v
    if (keys.has('d') || keys.has('arrowright')) dx += v
    if (keys.has('w') || keys.has('arrowup')) dy -= v
    if (keys.has('s') || keys.has('arrowdown')) dy += v
    if (dx || dy) r.panBy(dx, dy)
  }

  // ------------------------------------------------------------ 操作

  function setSelection(ids: number[], additive: boolean) {
    if (additive) {
      const s = new Set(selectedIds.value)
      for (const id of ids) s.add(id)
      selectedIds.value = [...s]
    } else {
      selectedIds.value = ids
    }
    syncSelection()
    uiTick.value++
  }

  // ------------------------------------------------------------ 司令部

  /** 全軍への指令 */
  function setDoctrine(patch: Partial<Doctrine>) {
    store.world.setDoctrine('blue', patch)
    uiTick.value++
  }

  /** 部隊への個別指令。null で全軍指令に従わせる */
  function setForceMission(tfId: number, mission: Mission | null) {
    store.world.setForceDirective(tfId, { mission })
    uiTick.value++
  }

  function setForcePoint(tfId: number, point: Vec2 | null) {
    store.world.setForceDirective(tfId, { point })
    uiTick.value++
  }

  function setAirMission(agId: number, mission: Mission | null) {
    store.world.setAirDirective(agId, { mission })
    uiTick.value++
  }

  /** 手動指揮を解いて司令部の指揮下へ戻す */
  function releaseForce(tfId: number) {
    const tf = store.world.taskForces.find((t) => t.id === tfId)
    if (tf) store.world.releaseManual(tf.memberIds.slice())
    uiTick.value++
  }

  function releaseAirGroup(agId: number) {
    const ag = store.world.airGroups.find((g) => g.id === agId)
    if (ag) store.world.releaseManual(ag.memberIds.slice())
    uiTick.value++
  }

  /** 目標地点の指定を始める。次のマップクリックで確定する */
  function beginPick(target: NonNullable<typeof pickMode.value>) {
    pickMode.value = target
    uiTick.value++
  }

  function cancelPick() {
    pickMode.value = null
    uiTick.value++
  }

  function applyPick(to: Vec2) {
    const m = pickMode.value
    pickMode.value = null
    if (!m) return
    if (m.kind === 'hq') store.world.setDoctrine('blue', { objective: { ...to } })
    else if (m.kind === 'tf') store.world.setForceDirective(m.id, { point: { ...to } })
    else store.world.setAirDirective(m.id, { point: { ...to } })
    uiTick.value++
  }

  /** UI のプルダウン用。'' は「全軍指令に従う」 */
  const INHERIT = { id: '', label: '全軍指令に従う', desc: '司令部の方針をそのまま実行する' }
  const missionOption = (m: Mission) => ({ id: m, label: MISSION_LABEL[m], desc: MISSION_DESC[m] })
  const hqMissionOptions = HQ_MISSIONS.map(missionOption)
  const fleetMissionOptions = [INHERIT, ...FLEET_MISSIONS.map(missionOption)]
  const subMissionOptions = [INHERIT, ...SUB_MISSIONS.map(missionOption)]
  const airMissionOptions = [
    {
      id: '',
      label: '自動（編成に応じる）',
      desc: '爆撃機主体なら攻撃、哨戒機だけなら索敵、戦闘機だけなら防空と、隊の編成から決める',
    },
    ...AIR_MISSIONS.map(missionOption),
  ]
  const roeOptions = (['free', 'careful', 'hold'] as Roe[]).map((r) => ({
    id: r,
    label: ROE_LABEL[r],
    desc: ROE_DESC[r],
  }))

  const doctrine = computed(() => {
    void uiTick.value
    const hq = store.world?.hq.blue
    return {
      mission: hq?.mission ?? 'search',
      missionLabel: MISSION_LABEL[hq?.mission ?? 'search'],
      missionDesc: MISSION_DESC[hq?.mission ?? 'search'],
      objective: hq?.objective ? { ...hq.objective } : null,
      roe: hq?.roe ?? 'free',
      roeLabel: ROE_LABEL[hq?.roe ?? 'free'],
      retireDamaged: hq?.retireDamaged ?? true,
    }
  })

  /** 地点指定モードの案内文（HUD 用） */
  const pickHint = computed(() => {
    void uiTick.value
    const m = pickMode.value
    if (!m) return ''
    if (m.kind === 'hq') return '作戦目標を指定 — マップをクリックして地点を決定 / ESCで中止'
    return `${m.name}の目標を指定 — マップをクリックして地点を決定 / ESCで中止`
  })

  function issueOrderAt(screen: Vec2, queue: boolean) {
    const r = store.renderer
    if (!r || selectedIds.value.length === 0) return
    void queue
    const hit = r.pickUnit(screen)
    // 直接命令を出した部隊は司令部の自動指揮から外れる
    store.world.markManual(selectedIds.value)
    if (hit && hit.side !== 'blue') {
      store.world.orderAttack(selectedIds.value, hit.id)
      store.world.log(`${actorLabel()}が敵${labelOf(hit)}を攻撃目標とした。`, 'order')
    } else {
      const to = r.screenToWorld(screen)
      store.world.orderMove(selectedIds.value, to)
      store.world.log(`${actorLabel()}が座標 ${Math.round(to.x)},${Math.round(to.y)} へ移動を開始した。`, 'order')
    }
    uiTick.value++
  }

  function labelOf(u: Unit) {
    return isShipClass(u.kind) ? unitShipSpec(u).label : PLANE_SPECS[u.kind as PlaneClass].label
  }

  /**
   * ログに出す「誰が」。部隊でまとまっていれば部隊名、
   * 1 個だけならその艦名、混在していれば隻数・編隊数でまとめる。
   */
  function actorLabel(): string {
    const units = selectedIds.value.map((id) => store.world.getUnit(id)).filter((u): u is Unit => !!u)
    if (units.length === 0) return '選択部隊'
    if (units.every((u) => u.taskForceId != null)) {
      const ids = new Set(units.map((u) => u.taskForceId))
      const tf = ids.size === 1 ? store.world.taskForces.find((t) => t.id === units[0]!.taskForceId) : null
      if (tf) return tf.name
    }
    if (units.every((u) => u.airGroupId != null)) {
      const ids = new Set(units.map((u) => u.airGroupId))
      const ag = ids.size === 1 ? store.world.airGroups.find((g) => g.id === units[0]!.airGroupId) : null
      if (ag) return ag.name
    }
    if (units.length === 1) {
      const u = units[0]!
      return isShipClass(u.kind) ? `${labelOf(u)} ${u.name}` : `${labelOf(u)}編隊`
    }
    const ships = units.filter((u) => isShipClass(u.kind)).length
    const wings = units.length - ships
    return [ships > 0 ? `${ships}隻` : '', wings > 0 ? `${wings}個編隊` : ''].filter(Boolean).join('と')
  }

  /** [G]。艦を選んでいれば機動部隊、航空隊だけを選んでいれば航空部隊を編成する */
  function formTaskForce() {
    const own = selectedIds.value
      .map((id) => store.world.getUnit(id))
      .filter((u): u is Unit => !!u && u.side === 'blue')
    const ships = own.filter((u) => isShipClass(u.kind))
    if (ships.length === 0) {
      formAirGroup()
      return
    }
    if (ships.length < 2) {
      store.world.log('機動部隊の編成には2隻以上を選択する必要がある。', 'warn')
      uiTick.value++
      return
    }
    store.world.createTaskForce(ships.map((u) => u.id))
    uiTick.value++
  }

  /** 選択中の編隊をまとめて航空部隊にする */
  function formAirGroup() {
    const planes = selectedIds.value.filter((id) => {
      const u = store.world.getUnit(id)
      return u && u.side === 'blue' && isPlaneClass(u.kind)
    })
    if (planes.length < 2) {
      store.world.log('航空部隊の編成には2個以上の編隊を選択する必要がある。', 'warn')
      uiTick.value++
      return
    }
    store.world.createAirGroup(planes)
    uiTick.value++
  }

  function disband(tfId: number) {
    store.world.disbandTaskForce(tfId)
    uiTick.value++
  }

  function disbandAirGroup(agId: number) {
    store.world.disbandAirGroup(agId)
    uiTick.value++
  }

  function selectAirGroup(agId: number) {
    const ag = store.world.airGroups.find((g) => g.id === agId)
    if (!ag) return
    setSelection(ag.memberIds.slice(), false)
    if (ag.memberIds.length && store.renderer) {
      store.renderer.centerOn(store.world.airGroupCenter(ag))
    }
  }

  function cycleAirFormation(agId: number) {
    const ag = store.world.airGroups.find((g) => g.id === agId)
    if (!ag) return
    const order: AirGroup['formation'][] = ['strike', 'echelon', 'spread']
    const next = order[(order.indexOf(ag.formation) + 1) % order.length]!
    store.world.setAirFormation(agId, next)
    uiTick.value++
  }

  function selectTaskForce(tfId: number) {
    const tf = store.world.taskForces.find((t) => t.id === tfId)
    if (!tf) return
    setSelection(tf.memberIds.slice(), false)
    const m = store.world.tfMembers(tf)
    if (m.length && store.renderer) {
      store.renderer.centerOn({
        x: m.reduce((s, u) => s + u.x, 0) / m.length,
        y: m.reduce((s, u) => s + u.y, 0) / m.length,
      })
    }
  }

  function setFormation(tfId: number, formation: TfFormation) {
    // 手で選んだ陣形は AI に上書きさせない
    store.world?.setFormation(tfId, formation, true)
    uiTick.value++
  }

  /** UI の陣形ピッカー用の一覧 */
  const formationOptions = FORMATION_ORDER.map((f) => ({
    id: f,
    label: FORMATION_LABEL[f],
    desc: FORMATION_DESC[f],
  }))

  function stop() {
    if (selectedIds.value.length > 0) store.world.log(`${actorLabel()}が現在地で待機に入った。`, 'order')
    store.world.markManual(selectedIds.value)
    store.world.orderStop(selectedIds.value)
    uiTick.value++
  }

  function dive() {
    store.world.toggleDive(selectedIds.value)
    uiTick.value++
  }

  function rtb() {
    if (selectedIds.value.length > 0) store.world.log(`${actorLabel()}が帰投に移った。`, 'order')
    store.world.orderRTB(selectedIds.value)
    uiTick.value++
  }

  function patrolHere() {
    const ids = selectedIds.value
    const who = actorLabel()
    store.world.markManual(ids)
    for (const id of ids) {
      const u = store.world.getUnit(id)
      if (!u) continue
      store.world.orderPatrol([id], { x: u.x, y: u.y }, isPlaneClass(u.kind) ? 500 : 400)
    }
    store.world.log(`${who}が現在地で哨戒に移った。`, 'order')
    uiTick.value++
  }

  /**
   * 発艦。目標の決め方は
   *   1. 敵ユニットを選択中ならその位置
   *   2. 直近の敵接触地点
   *   3. どちらもなければ現在の画面中心
   */
  function launch(carrierId: number, kind: PlaneClass) {
    store.world.launch(carrierId, kind, strikeTarget())
    uiTick.value++
  }

  // ---- 航空隊の編成ダイアログ

  function openWingForm(carrierId: number) {
    modal.value = { type: 'form', carrierId }
  }

  function openWingSortie() {
    modal.value = { type: 'sortie' }
  }

  function closeModal() {
    modal.value = null
    uiTick.value++
  }

  /** ダイアログで決めた編成を登録する。出撃はしない */
  function formWing(carrierId: number, planes: Partial<Record<PlaneClass, number>>) {
    const w = store.world.formAirWing(carrierId, planes)
    uiTick.value++
    return w
  }

  function disbandWing(wingId: number) {
    store.world.disbandAirWing(wingId)
    uiTick.value++
  }

  /** 編成済み航空隊を出撃させる */
  function sortieWing(wingId: number) {
    store.world.sortieAirWing(wingId, strikeTarget())
    uiTick.value++
  }

  function strikeTarget(): Vec2 | null {
    const r = store.renderer
    const sel = selectedIds.value.map((id) => store.world.getUnit(id)).find((u) => u && u.side !== 'blue')
    if (sel) return { x: sel.x, y: sel.y }
    const recent = [...store.world.contacts.blue.values()].sort((a, b) => b.seenAt - a.seenAt)[0]
    if (recent) return { x: recent.x, y: recent.y }
    return r ? { x: r.camera.x, y: r.camera.y } : null
  }

  function focusUnit(id: number) {
    const u = store.world.getUnit(id)
    if (u && store.renderer) store.renderer.centerOn(u)
  }

  // ------------------------------------------------------------ 派生状態

  const selectedUnits = computed<Unit[]>(() => {
    void uiTick.value
    if (!store.world) return []
    return selectedIds.value.map((id) => store.world.getUnit(id)).filter((u): u is Unit => !!u)
  })

  const taskForces = computed(() => {
    void uiTick.value
    if (!store.world) return []
    return store.world.taskForces
      .filter((t) => t.side === 'blue')
      .map((tf) => {
        const m = store.world.tfMembers(tf)
        return {
          id: tf.id,
          name: tf.name,
          kind: tf.kind,
          /** '' = 全軍指令に従う */
          mission: tf.directive.mission ?? '',
          /** 実際に従っている任務の表示名 */
          missionLabel: MISSION_LABEL[tf.directive.mission ?? store.world.hq.blue.mission],
          /** 全軍指令をそのまま実行しているか */
          inherited: tf.directive.mission == null,
          manual: tf.directive.mission === 'manual',
          point: tf.directive.point ? { ...tf.directive.point } : null,
          /** AI がいま何をしているか */
          note: tf.aiNote,
          formation: tf.formation,
          formationLabel: FORMATION_LABEL[tf.formation],
          formationDesc: FORMATION_DESC[tf.formation],
          count: m.length,
          hp: m.length ? m.reduce((s, u) => s + u.hp / u.maxHp, 0) / m.length : 0,
          composition: summarize(m),
          /** 「中破2 小破1」形式の損傷内訳 */
          damage: damageSummary(m),
          memberIds: tf.memberIds.slice(),
        }
      })
  })

  const looseShips = computed(() => {
    void uiTick.value
    if (!store.world) return []
    return store.world.units.filter((u) => u.alive && u.side === 'blue' && isShipClass(u.kind) && u.taskForceId == null)
  })

  /** 編成済みの航空部隊 */
  const airGroups = computed(() => {
    void uiTick.value
    if (!store.world) return []
    return store.world.airGroups
      .filter((g) => g.side === 'blue')
      .map((ag) => {
        const m = store.world.agMembers(ag)
        const fuel = m.length ? Math.min(...m.map((u) => u.fuel)) : 0
        return {
          id: ag.id,
          name: ag.name,
          mission: ag.directive.mission ?? '',
          // 指令がなければ、隊の編成（爆撃機なら攻撃、哨戒機なら索敵…）に応じて AI が決める
          missionLabel: ag.directive.mission ? MISSION_LABEL[ag.directive.mission] : '自動',
          inherited: ag.directive.mission == null,
          manual: ag.directive.mission === 'manual',
          note: ag.aiNote,
          formation: ag.formation,
          formationLabel: AIR_FORMATION_LABEL[ag.formation],
          squadrons: m.length,
          planes: store.world.airPlaneCount(ag),
          composition: summarizeAir(m),
          /** 隊内で最も残燃料が少ない編隊に合わせた残時間 */
          fuel,
          rtb: m.length > 0 && m.every((u) => u.order.type === 'rtb'),
          memberIds: ag.memberIds.slice(),
        }
      })
  })

  /** 部隊に属していない単独の編隊 */
  const looseAir = computed(() => {
    void uiTick.value
    if (!store.world) return []
    return store.world.units.filter(
      (u) => u.alive && u.side === 'blue' && isPlaneClass(u.kind) && u.airGroupId == null,
    )
  })

  /** 出撃前の編成済み航空隊 */
  const airWings = computed(() => {
    void uiTick.value
    if (!store.world) return []
    return store.world.airWings
      .filter((w) => w.side === 'blue')
      .map((w) => {
        const cv = store.world.getUnit(w.homeId)
        return {
          id: w.id,
          name: w.name,
          planes: { ...w.planes },
          total: store.world.wingTotal(w),
          composition: store.world.wingSummary(w),
          homeName: cv ? cv.name : '—',
          /** 母艦が健在で甲板が空いていれば出撃できる */
          ready: !!cv && cv.launchCd <= 0,
          deckBusy: !!cv && cv.launchCd > 0,
        }
      })
  })

  const carriers = computed(() => {
    void uiTick.value
    if (!store.world) return []
    return store.world.units.filter((u) => u.alive && u.side === 'blue' && u.kind === 'carrier')
  })

  /** 新しい順。絞り込みは表示側で行うので多めに渡す */
  const logs = computed(() => {
    void uiTick.value
    if (!store.world) return []
    return store.world.logs.slice(-200).reverse()
  })

  const stats = computed(() => {
    void uiTick.value
    return store.world ? store.world.stats() : { blueShips: 0, redShips: 0, bluePlanes: 0, redPlanes: 0 }
  })

  /** 我が方の通算戦果 */
  const score = computed(() => {
    void uiTick.value
    return store.world ? store.world.score.blue : { sunk: 0, downed: 0, lostShips: 0, lostPlanes: 0 }
  })

  const clock = computed(() => {
    void uiTick.value
    const t = store.world ? store.world.time : 0
    const h = Math.floor(t / 3600)
    const m = Math.floor((t % 3600) / 60)
    const s = Math.floor(t % 60)
    return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
  })

  const gameOver = computed(() => {
    void uiTick.value
    return store.world?.gameOver ?? null
  })

  return {
    // 初期設定
    phase,
    plan,
    activeForceUid,
    pointsUsed,
    pointsLeft,
    canStart,
    planCarrierList,
    startOperation,
    returnToSetup,
    addShip,
    removeShip,
    addForce,
    removeForce,
    renameForce,
    addPlane,
    fillHangar,
    formPlanWing,
    removePlanWing,
    renamePlanWing,
    resetPlan,
    clearPlan,
    autoFillPlan,
    // state
    ready,
    paused,
    speed,
    showRanges,
    persistence,
    selectedIds,
    selectedUnits,
    boxSelecting,
    boxArmed,
    toggleBoxSelect,
    taskForces,
    looseShips,
    airGroups,
    looseAir,
    airWings,
    carriers,
    modal,
    logs,
    stats,
    // 司令部
    doctrine,
    pickMode,
    pickHint,
    hqMissionOptions,
    fleetMissionOptions,
    subMissionOptions,
    airMissionOptions,
    roeOptions,
    setDoctrine,
    setForceMission,
    setForcePoint,
    setAirMission,
    releaseForce,
    releaseAirGroup,
    beginPick,
    cancelPick,
    score,
    clock,
    gameOver,
    world,
    // actions
    init,
    dispose,
    restart,
    setSelection,
    formTaskForce,
    formAirGroup,
    disband,
    disbandAirGroup,
    selectTaskForce,
    selectAirGroup,
    setFormation,
    formationOptions,
    cycleAirFormation,
    stop,
    dive,
    rtb,
    patrolHere,
    launch,
    openWingForm,
    openWingSortie,
    closeModal,
    formWing,
    disbandWing,
    sortieWing,
    focusUnit,
  }
}

function summarizeAir(units: Unit[]) {
  const c: Record<string, number> = {}
  for (const u of units) {
    if (!isPlaneClass(u.kind)) continue
    const code = PLANE_SPECS[u.kind as PlaneClass].code
    c[code] = (c[code] ?? 0) + u.count
  }
  return Object.entries(c)
    .map(([k, v]) => `${k}x${v}`)
    .join(' ')
}

function summarize(units: Unit[]) {
  const c: Record<string, number> = {}
  for (const u of units) {
    if (!isShipClass(u.kind)) continue
    const code = unitShipSpec(u).code
    c[code] = (c[code] ?? 0) + 1
  }
  return Object.entries(c)
    .map(([k, v]) => `${k}x${v}`)
    .join(' ')
}

export { MAP_H, MAP_W }
