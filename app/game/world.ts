import {
  ALL_PLANE_CLASSES,
  DAMAGE_LABEL,
  DAMAGE_ORDER,
  PLANE_SPECS,
  SUB_SUBMERGED_SIGNATURE_MUL,
  SUB_SUBMERGED_SPEED_MUL,
  damageStateOf,
  isPlaneClass,
  pickHitZone,
  planeWeapon,
  isShipClass,
} from './specs'
import { initialHangar, resolveShipType, unitShipSpec } from './shiptypes'
import { MAP_H, MAP_W } from './field'
import { runCommandAI } from './ai'
import {
  MISSION_LABEL,
  ROE_LABEL,
  defaultDoctrine,
  emptyDirective,
  type Directive,
  type Doctrine,
  type Mission,
  type Roe,
} from './command'
import type {
  CombatRecord,
  DamageState,
  OrderType,
  PlaneClass,
  PlaneSpec,
  ShipClass,
  ShipSpec,
  ShipTypeId,
  Side,
  UnitKind,
  Vec2,
  Weapon,
} from './types'

export { MAP_H, MAP_W }

/** 潜水艦が雷撃で自己位置を暴露している時間 */
const REVEAL_TIME = 14
/** 航空機が帰投を始める残燃料の割合 */
const RTB_FUEL_RATIO = 0.32
/** 接触（ロスト後の航跡）を保持する時間 */
const CONTACT_MEMORY = 45
/** 各部隊が状況を見て行動を決め直す間隔 */
const AI_INTERVAL = 2.5

export interface Unit {
  id: number
  side: Side
  kind: UnitKind
  /** 艦型 id（艦艇のみ。航空機は null） */
  type: ShipTypeId | null
  name: string
  x: number
  y: number
  /** 進行方向 (rad, 0 = +X) */
  angle: number
  /** 現在速度 (units/sec) */
  speed: number
  hp: number
  maxHp: number
  alive: boolean
  order: OrderType
  taskForceId: number | null
  /** 所属する航空部隊（編隊をまとめた航空隊） */
  airGroupId: number | null
  /** 編隊内の相対配置（機動部隊 / 航空部隊行動時） */
  slot: Vec2

  // --- 艦艇 ---
  gunCd: number
  torpCd: number
  /** 爆雷投射のクールダウン */
  dcCd: number
  /** 潜航中か（潜水艦のみ） */
  submerged: boolean
  /** 露頂・雷撃などで暴露している残り時間 */
  revealTimer: number
  /** 空母の格納庫 */
  hangar?: Record<PlaneClass, number>
  launchCd: number

  // --- 航空機（1ユニット = 1編隊） ---
  /** 残機数 */
  count: number
  /** 残燃料 (sec) */
  fuel: number
  /** 母艦 id */
  homeId: number | null
  attackCd: number

  /** 直近に射撃した目標（描画のトレーサー用） */
  lastFireAt: number

  // --- 指揮
  /**
   * 司令部の手を離れているか。
   * プレイヤーが直接命令を下すと立ち、AI はこのユニットに触れなくなる。
   */
  manual: boolean
  /** 交戦規定「交戦回避」。主砲・魚雷を撃たない（対空・爆雷の自衛は行う） */
  holdFire: boolean
  /** AI が次にこのユニットを再指定してよい時刻（索敵機の哨区替えなどの間引き） */
  aiCd: number

  /** 戦果・被害の累計 */
  combat: CombatRecord
}

export function newCombatRecord(): CombatRecord {
  return { shots: 0, hits: 0, dealt: 0, taken: 0, suffered: 0, sunk: 0, downed: 0 }
}

/** 水上部隊の陣形 */
export type TfFormation = 'line' | 'double' | 'abreast' | 'echelon' | 'diamond' | 'circle' | 'screen'

export interface TaskForce {
  id: number
  side: Side
  /** 水上部隊か潜水戦隊か。潜水戦隊は陣形を組まず、各艦が単独で展開する */
  kind: 'surface' | 'sub'
  name: string
  memberIds: number[]
  formation: TfFormation
  /** この部隊への指令。各項目 null なら司令部の全軍指令に従う */
  directive: Directive
  /** AI が最後に適用した任務（陣形の切り替え判定に使う） */
  aiMission: Mission | null
  /** AI がいま何をしているか。UI と作戦ログに出す一行 */
  aiNote: string
  /** プレイヤーが陣形を手で選んだ部隊。AI は陣形に触れない */
  formationLocked: boolean
  /** 部隊全体の目的地 */
  destination: Vec2 | null
  heading: number
  /** 陣形の基準点（仮想旗艦）。各艦はここからのスロット位置を保つ */
  anchor: Vec2 | null
  /** 基準点の現在速力。各艦はこれに合わせて航進する */
  speed: number
}

/**
 * 航空部隊。複数の編隊（= 航空機ユニット）をひとつの航空隊としてまとめ、
 * 隊形を保ったまま一括で命令できるようにする。
 */
export interface AirGroup {
  id: number
  side: Side
  name: string
  memberIds: number[]
  formation: 'strike' | 'echelon' | 'spread'
  /** 部隊全体の目的地 */
  destination: Vec2 | null
  heading: number
  /** 最も遅い機種に合わせた巡航速度 */
  cruise: number
  /** この航空部隊への指令 */
  directive: Directive
  /** AI がいま何をしているか */
  aiNote: string
}

/**
 * 編成済み航空隊。出撃前に空母の甲板で待機している状態を表す。
 * 編成した時点で機体は格納庫から引き当てられ、出撃するまでそのまま保持される。
 */
export interface AirWing {
  id: number
  side: Side
  name: string
  /** 母艦 */
  homeId: number
  /** 機種ごとの機数 */
  planes: Record<PlaneClass, number>
}

export interface Projectile {
  id: number
  kind: 'shell' | 'torpedo' | 'bomb'
  side: Side
  x: number
  y: number
  vx: number
  vy: number
  life: number
  damage: number
  /** 魚雷が狙っている相手（外れ判定つき） */
  targetId: number | null
  shooterId: number
}

export interface Effect {
  kind: 'blast' | 'tracer' | 'splash' | 'ping'
  x: number
  y: number
  x2?: number
  y2?: number
  t: number
  life: number
  size: number
  side: Side
}

/** 敵ユニットの最終確認位置 */
export interface Contact {
  unitId: number
  kind: UnitKind
  x: number
  y: number
  /** 最後に探知した時刻 */
  seenAt: number
  /** いま現在も探知中か */
  live: boolean
}

/** ログの種類 */
export type LogEvent =
  /** 発砲から命中までをひとまとめにした交戦報告 */
  | 'engage'
  /** 損傷段階の変化 */
  | 'damage'
  | 'sink'
  /** 編隊の一部が撃墜された */
  | 'shootdown'
  | 'order'
  | 'info'
  /** 敵を新たに探知した */
  | 'detect'
  /** 探知していた敵を見失った */
  | 'lost'

/** ログ絞り込み用の区分 */
export type LogCategory = 'combat' | 'damage' | 'scout' | 'order' | 'info'

/** ログに載るユニットの参照 */
export interface LogRef {
  id: number
  kind: UnitKind
  side: Side
  /** 「敵巡洋艦 SALEM」「駆逐艦 YUKIKAZE」「爆撃機編隊」など、そのまま出せる表示名 */
  label: string
}

export interface LogEntry {
  id: number
  t: number
  text: string
  level: 'info' | 'warn' | 'kill' | 'order'
  event: LogEvent
  cat: LogCategory
  actor?: LogRef
  target?: LogRef
  weapon?: Weapon
  /** 交戦報告：発射回数（斉射・射線・投弾） */
  shots?: number
  /** 交戦報告：命中回数 */
  hits?: number
  /** 交戦報告：命中判定が確定した発射回数 */
  resolved?: number
  /** 与えた累計ダメージ */
  damage?: number
  /** 撃墜した機数 */
  downed?: number
  /** 撃墜された側の残機数 */
  remain?: number
  /** 被弾箇所（表示専用の描写。重複は除いてある） */
  zones?: string[]
  /** この交戦で目標が沈んだ／全滅したか */
  sunk?: boolean
  /** 損傷段階（damage / sink イベント） */
  state?: DamageState
  /** 残 HP 割合 */
  hpRatio?: number
  /** 交戦報告を更新した最後の時刻 */
  updatedAt?: number
}

/** 同一の攻撃者→目標→武器を、この秒数以内なら 1 本の交戦報告にまとめる */
const ENGAGE_MERGE_WINDOW = 5
/** 1 本の交戦報告が伸び続けられる上限 */
const ENGAGE_MAX_SPAN = 20
/** 魚雷は走るのに時間がかかるので、発射と命中を長めの窓で同じ報告に載せる */
const TORPEDO_MERGE_WINDOW = 30
const TORPEDO_MAX_SPAN = 60
/** 損傷段階の報告をまとめる窓。連続被弾で小破→中破→大破が同時に出るのを防ぐ */
const DAMAGE_MERGE_WINDOW = 3
/** 探知が切れてから「見失った」と報告するまでの猶予。射程の縁でのちらつき対策 */
const CONTACT_LOST_GRACE = 10
/** 保持するログの本数 */
const LOG_CAPACITY = 400

export interface WorldStats {
  blueShips: number
  redShips: number
  bluePlanes: number
  redPlanes: number
}

/** 陣営ごとの通算戦果。ユニットが破棄されても残るよう World 側で積む */
export interface Scoreboard {
  /** 撃沈した敵艦数 */
  sunk: number
  /** 撃墜した敵機数 */
  downed: number
  /** 失った艦艇 */
  lostShips: number
  /** 失った機体 */
  lostPlanes: number
}

const NAMES: Record<UnitKind, string[]> = {
  battleship: ['NAGATO', 'YAMASHIRO', 'KIRISHIMA', 'MUTSU'],
  cruiser: ['MYOKO', 'ATAGO', 'TONE', 'CHOKAI', 'MOGAMI', 'AOBA'],
  destroyer: ['YUKIKAZE', 'SHIMAKAZE', 'AKIZUKI', 'HATSUZUKI', 'ASASHIO', 'KAGERO', 'FUBUKI', 'AYANAMI'],
  carrier: ['AKAGI', 'SORYU', 'ZUIKAKU', 'HIRYU'],
  submarine: ['I-19', 'I-58', 'I-168', 'I-401'],
  fighter: ['戦闘機'],
  patrol: ['哨戒機'],
  bomber: ['爆撃機'],
}
const RED_NAMES: Record<UnitKind, string[]> = {
  battleship: ['IOWA', 'MISSOURI', 'DAKOTA', 'WASHINGTON'],
  cruiser: ['SALEM', 'BALTIMORE', 'HELENA', 'ASTORIA', 'QUINCY', 'PORTLAND'],
  destroyer: ['FLETCHER', 'JOHNSTON', 'HOEL', 'HEERMANN', 'SIMS', 'GEARING', 'BENSON', 'PORTER'],
  carrier: ['ENTERPRISE', 'HORNET', 'LEXINGTON', 'YORKTOWN'],
  submarine: ['SS-212', 'SS-287', 'SS-311', 'SS-403'],
  fighter: ['戦闘機'],
  patrol: ['哨戒機'],
  bomber: ['爆撃機'],
}

export const FORMATION_LABEL: Record<TfFormation, string> = {
  line: '単縦陣',
  double: '複縦陣',
  abreast: '単横陣',
  echelon: '梯形陣',
  diamond: '方錐陣',
  circle: '環状陣',
  screen: '輪形陣',
}

/** 陣形の用途。UI のツールチップに出す */
export const FORMATION_DESC: Record<TfFormation, string> = {
  line: '砲戦の基本。全艦が舷側砲を指向できる縦列',
  double: '二列縦隊。展開が速く、雷撃回避の変針に強い',
  abreast: '横一線。前方を広く捜索し、突撃・掃討に向く',
  echelon: '斜めの梯列。射線を塞がず追撃・追躡に向く',
  diamond: '菱形の方錐。主力を中心に前後左右を固める汎用陣',
  circle: '等間隔の環。全周を均等に警戒する',
  screen: '空母・戦艦を中核に、駆逐・巡洋が対空対潜の輪を張る',
}

/** 陣形変更ボタンで巡回する順序 */
export const FORMATION_ORDER: TfFormation[] = ['screen', 'line', 'double', 'abreast', 'echelon', 'diamond', 'circle']

export const AIR_FORMATION_LABEL: Record<AirGroup['formation'], string> = {
  strike: '攻撃隊形',
  echelon: '梯団',
  spread: '索敵散開',
}

/** 護衛戦闘機が隊を離れて追撃してよい距離 */
const ESCORT_LEASH = 900

/**
 * 艦の最小旋回半径 (world units)。
 * 艦は面舵を切っても前進しなければ向きを変えられないので、
 * 全速時の旋回率から半径を割り出し、実際の回頭はこの半径に縛る。
 * 大型艦ほど半径は大きく、駆逐艦や海防艦は小さく回れる。
 */
export function turnRadiusOf(spec: ShipSpec): number {
  return spec.speed / spec.turnRate
}

/** ある速力で切れる旋回率 (rad/sec)。停止中は 0 = その場では回頭できない */
function turnRateAt(spec: ShipSpec, speed: number): number {
  return Math.min(spec.turnRate, Math.abs(speed) / turnRadiusOf(spec))
}

/** 損傷段階の内訳を「中破2 小破1」のようにまとめる（健全は省く） */
export function damageSummary(units: Unit[]): string {
  const c: Partial<Record<DamageState, number>> = {}
  for (const u of units) {
    if (!isShipClass(u.kind)) continue
    const s = damageStateOf(u.hp, u.maxHp)
    if (s === 'intact') continue
    c[s] = (c[s] ?? 0) + 1
  }
  return DAMAGE_ORDER.filter((s) => c[s])
    .map((s) => `${DAMAGE_LABEL[s]}${c[s]}`)
    .join(' ')
}

/** 動詞句。文の途中では cont（連用形）、文を結ぶときは end（過去形）を使う */
interface Clause {
  cont: string
  end: string
}

/**
 * 攻撃そのものの言い方。
 * 事実だけを述べる。「浴びせる」「挑む」のような主観の混じる語は使わない。
 * 回数の数えようがない継続的な攻撃（対空射撃・空戦）は回数を出さない。
 */
function attackClause(weapon: Weapon, n: number): Clause {
  switch (weapon) {
    case 'gun':
      return n > 0
        ? { cont: `主砲を${n}回斉射し`, end: `主砲を${n}回斉射した` }
        : { cont: '砲撃を行い', end: '砲撃を行った' }
    case 'torpedo':
      return n > 0
        ? { cont: `魚雷${n}射線を発射し`, end: `魚雷${n}射線を発射した` }
        : { cont: '雷撃を行い', end: '雷撃を行った' }
    case 'bomb':
      return n > 0
        ? { cont: `爆撃を${n}回行い`, end: `爆撃を${n}回行った` }
        : { cont: '爆撃を行い', end: '爆撃を行った' }
    case 'strafe':
      return n > 0
        ? { cont: `機銃掃射を${n}回行い`, end: `機銃掃射を${n}回行った` }
        : { cont: '機銃掃射を行い', end: '機銃掃射を行った' }
    case 'depthcharge':
      return n > 0
        ? { cont: `爆雷を${n}回投射し`, end: `爆雷を${n}回投射した` }
        : { cont: '爆雷攻撃を行い', end: '爆雷攻撃を行った' }
    case 'aa':
      return { cont: '対空射撃を行い', end: '対空射撃を行った' }
    case 'airattack':
      return { cont: '空戦を行い', end: '空戦を行った' }
  }
}

/** 命中の数え方（発 / 本 / 回） */
function hitCounter(weapon: Weapon): string {
  return weapon === 'torpedo' ? '本' : weapon === 'strafe' ? '回' : '発'
}

/** 被弾箇所の並べ方。3 箇所以上は代表 1 つと数でまとめる */
function zonePhrase(zones: string[] | undefined): string {
  if (!zones || zones.length === 0) return ''
  if (zones.length === 1) return `${zones[0]}に`
  if (zones.length === 2) return `${zones[0]}と${zones[1]}に`
  return `${zones[0]}ほか${zones.length - 1}箇所に`
}

/**
 * 交戦報告を一文にまとめる。
 * 「A が B に 攻撃。命中と被弾箇所。被害。撃沈の有無。」の順で並べる。
 * 例: 「超弩級戦艦 NAGATO が敵駆逐艦 SIMS に主砲3斉射。2発が艦橋と機関室に命中、損害 260。撃沈。」
 */
export function composeEngageText(e: LogEntry): string {
  const w = e.weapon ?? 'gun'
  const actor = e.actor?.label ?? '不明'
  const target = e.target?.label ?? '不明'
  const damage = Math.round(e.damage ?? 0)
  const hits = e.hits ?? 0
  const downed = e.downed ?? 0
  const counter = hitCounter(w)

  const clauses: Clause[] = [attackClause(w, e.shots ?? 0)]

  // 命中と被弾箇所
  if (hits > 0) {
    const z = zonePhrase(e.zones)
    clauses.push({ cont: `${hits}${counter}が${z}命中し`, end: `${hits}${counter}が${z}命中した` })
  } else if ((e.resolved ?? 0) > 0) {
    clauses.push({ cont: '命中はなく', end: '命中しなかった' })
  }

  // 被害
  if (damage > 0) {
    clauses.push({ cont: `${damage}の損害を与え`, end: `${damage}の損害を与えた` })
  }

  // 撃墜（対空砲火・空戦）
  if (downed > 0) {
    clauses.push({ cont: `${downed}機を撃墜し`, end: `${downed}機を撃墜した` })
    if (e.remain != null && e.remain > 0) {
      clauses.push({ cont: `残りは${e.remain}機となり`, end: `残りは${e.remain}機となった` })
    }
  }

  // 撃沈の有無。ここで主語が目標に移るので、そのぶんを言葉で補う
  if (e.sunk) {
    const own = e.target?.side === 'blue'
    const isShip = e.target ? isShipClass(e.target.kind) : true
    const sunk = isShip
      ? own
        ? '同艦は轟沈した'
        : 'これを撃沈した'
      : own
        ? '同編隊は全滅した'
        : 'これを全滅させた'
    clauses.push({ cont: sunk, end: sunk })
  }

  const head = `${actor}が${target}に`
  const body = clauses.map((c, i) => (i === clauses.length - 1 ? c.end : c.cont)).join('、')
  return `${head}${body}。`
}

export function dist(a: Vec2, b: Vec2) {
  return Math.hypot(a.x - b.x, a.y - b.y)
}
function angleDiff(a: number, b: number) {
  let d = b - a
  while (d > Math.PI) d -= Math.PI * 2
  while (d < -Math.PI) d += Math.PI * 2
  return d
}
function clamp(v: number, lo: number, hi: number) {
  return v < lo ? lo : v > hi ? hi : v
}

export class World {
  time = 0
  units: Unit[] = []
  taskForces: TaskForce[] = []
  airGroups: AirGroup[] = []
  /** 出撃前の編成済み航空隊 */
  airWings: AirWing[] = []
  projectiles: Projectile[] = []
  effects: Effect[] = []
  logs: LogEntry[] = []
  /** side -> (enemy unit id -> contact) */
  contacts: Record<Side, Map<number, Contact>> = { blue: new Map(), red: new Map() }
  /** side -> 現在探知中の敵 id 集合 */
  detected: Record<Side, Set<number>> = { blue: new Set(), red: new Set() }
  gameOver: null | { winner: Side } = null
  /**
   * 司令部指令。青はプレイヤーが決め、赤は AI が戦況を見て自分で決める。
   * 各部隊はこの方針を自分の状況に翻訳して自律的に動く。
   */
  hq: Record<Side, Doctrine> = { blue: defaultDoctrine(), red: defaultDoctrine() }
  /** 陣営ごとの通算戦果 */
  score: Record<Side, Scoreboard> = {
    blue: { sunk: 0, downed: 0, lostShips: 0, lostPlanes: 0 },
    red: { sunk: 0, downed: 0, lostShips: 0, lostPlanes: 0 },
  }

  private nextId = 1
  private nextTfId = 1
  private nextAgId = 1
  private nextAwId = 1
  private nextLogId = 1
  /** 集約中の交戦報告（key = 攻撃者:目標:武器） */
  private engageLogs = new Map<string, LogEntry>()
  /** 集約中の損傷報告（key = ユニット id） */
  private damageLogs = new Map<number, LogEntry>()
  /** 敵ごとの探知報告の状態（key = 敵ユニット id） */
  private contactLog = new Map<number, { reported: boolean; lostAt: number | null; label: string }>()
  private nameCursor: Record<string, number> = {}
  private aiTimer = 0

  /** UI 側が購読する変更通知 */
  onChange: (() => void) | null = null

  // ---------------------------------------------------------------- 生成

  /** 艦種名（既定の型）でも艦型 id でも生成できる */
  spawnShip(side: Side, kindOrType: ShipClass | ShipTypeId, x: number, y: number, angle = 0): Unit {
    const spec = resolveShipType(kindOrType)
    const kind = spec.kind
    const u: Unit = {
      id: this.nextId++,
      side,
      kind,
      type: spec.id,
      name: this.pickName(side, kind),
      x,
      y,
      angle,
      speed: 0,
      hp: spec.hp,
      maxHp: spec.hp,
      alive: true,
      order: { type: 'idle' },
      taskForceId: null,
      airGroupId: null,
      slot: { x: 0, y: 0 },
      gunCd: 0,
      torpCd: 0,
      dcCd: 0,
      submerged: false,
      revealTimer: 0,
      launchCd: 0,
      count: 1,
      fuel: 0,
      homeId: null,
      attackCd: 0,
      lastFireAt: -99,
      manual: false,
      holdFire: false,
      aiCd: 0,
      combat: newCombatRecord(),
    }
    if (kind === 'carrier') {
      u.hangar = initialHangar(spec)
    }
    this.units.push(u)
    return u
  }

  spawnSquadron(side: Side, kind: PlaneClass, x: number, y: number, homeId: number | null, count?: number): Unit {
    const spec = PLANE_SPECS[kind]
    const n = count ?? spec.squadron
    const u: Unit = {
      id: this.nextId++,
      side,
      kind,
      type: null,
      name: `${spec.code}-${this.nextId}`,
      x,
      y,
      angle: Math.random() * Math.PI * 2,
      speed: spec.speed,
      hp: spec.hp * n,
      maxHp: spec.hp * n,
      alive: true,
      order: { type: 'idle' },
      taskForceId: null,
      airGroupId: null,
      slot: { x: 0, y: 0 },
      gunCd: 0,
      torpCd: 0,
      dcCd: 0,
      submerged: false,
      revealTimer: 0,
      launchCd: 0,
      count: n,
      fuel: spec.fuel,
      homeId,
      attackCd: 0,
      lastFireAt: -99,
      manual: false,
      holdFire: false,
      aiCd: 0,
      combat: newCombatRecord(),
    }
    this.units.push(u)
    return u
  }

  private pickName(side: Side, kind: UnitKind) {
    const table = side === 'blue' ? NAMES : RED_NAMES
    const list = table[kind]
    const key = `${side}:${kind}`
    const i = this.nameCursor[key] ?? 0
    this.nameCursor[key] = i + 1
    return list[i % list.length] + (i >= list.length ? ` ${Math.floor(i / list.length) + 1}` : '')
  }

  // ---------------------------------------------------------------- ログ

  /** 命令・報告など、ユニットに紐づかない一行を記録する */
  log(text: string, level: LogEntry['level'] = 'info') {
    this.pushLog({
      id: 0,
      t: this.time,
      text,
      level,
      event: level === 'order' ? 'order' : 'info',
      cat: level === 'order' ? 'order' : 'info',
    })
  }

  private pushLog(e: LogEntry) {
    e.id = this.nextLogId++
    this.logs.push(e)
    if (this.logs.length > LOG_CAPACITY) this.logs.splice(0, this.logs.length - LOG_CAPACITY)
    return e
  }

  /**
   * 我が方から見えている出来事か。
   * 自軍が絡むもの、または探知済みの敵が絡むものだけをログに載せる。
   */
  private observable(a: Unit | null, b: Unit | null = null): boolean {
    for (const u of [a, b]) {
      if (!u) continue
      if (u.side === 'blue') return true
      if (this.detected.blue.has(u.id)) return true
    }
    return false
  }

  /** ログ表示用の名前。未探知の敵は固有名を伏せて艦種だけを出す */
  logRef(u: Unit): LogRef {
    const label = isShipClass(u.kind)
      ? unitShipSpec(u).label
      : PLANE_SPECS[u.kind as PlaneClass].label
    let name: string
    if (isPlaneClass(u.kind)) {
      name = `${label}編隊`
    } else if (u.side === 'blue' || this.detected.blue.has(u.id)) {
      name = `${label} ${u.name}`
    } else {
      name = label
    }
    return { id: u.id, kind: u.kind, side: u.side, label: u.side === 'blue' ? name : `敵${name}` }
  }

  /**
   * 発砲・命中・撃墜を 1 本の交戦報告にまとめて記録する。
   * 同じ攻撃者→目標→武器の続きなら、既存の行を書き換えて数を積む。
   */
  private logEngage(
    actor: Unit,
    target: Unit,
    weapon: Weapon,
    part: {
      shots?: number
      resolved?: number
      hits?: number
      damage?: number
      downed?: number
      remain?: number
      zone?: string | null
    },
  ) {
    if (!this.observable(actor, target)) return
    const cur = this.openEngage(actor, target, weapon)
    if (cur) {
      cur.shots = (cur.shots ?? 0) + (part.shots ?? 0)
      cur.resolved = (cur.resolved ?? 0) + (part.resolved ?? 0)
      cur.hits = (cur.hits ?? 0) + (part.hits ?? 0)
      cur.damage = (cur.damage ?? 0) + (part.damage ?? 0)
      cur.downed = (cur.downed ?? 0) + (part.downed ?? 0)
      if (part.remain != null) cur.remain = part.remain
      if (part.zone && !cur.zones?.includes(part.zone)) (cur.zones ??= []).push(part.zone)
      cur.updatedAt = this.time
      cur.text = composeEngageText(cur)
      return
    }
    const key = `${actor.id}:${target.id}:${weapon}`
    const e: LogEntry = {
      id: 0,
      t: this.time,
      text: '',
      level: target.side === 'blue' ? 'warn' : 'info',
      event: 'engage',
      cat: 'combat',
      actor: this.logRef(actor),
      target: this.logRef(target),
      weapon,
      shots: part.shots ?? 0,
      resolved: part.resolved ?? 0,
      hits: part.hits ?? 0,
      damage: part.damage ?? 0,
      downed: part.downed ?? 0,
      remain: part.remain,
      zones: part.zone ? [part.zone] : undefined,
      updatedAt: this.time,
    }
    e.text = composeEngageText(e)
    this.engageLogs.set(key, this.pushLog(e))
  }

  /** まだ書き足せる交戦報告があれば返す */
  private openEngage(actor: Unit, target: Unit, weapon: Weapon): LogEntry | null {
    const cur = this.engageLogs.get(`${actor.id}:${target.id}:${weapon}`)
    if (!cur) return null
    const window = weapon === 'torpedo' ? TORPEDO_MERGE_WINDOW : ENGAGE_MERGE_WINDOW
    const span = weapon === 'torpedo' ? TORPEDO_MAX_SPAN : ENGAGE_MAX_SPAN
    const fresh = this.time - (cur.updatedAt ?? cur.t) <= window && this.time - cur.t <= span
    return fresh ? cur : null
  }

  /**
   * 撃沈・全滅を、それを起こした交戦報告の末尾に書き加える。
   * 「〜が〜に主砲3斉射。2発が艦橋に命中、損害 260。撃沈。」と 1 文で完結させるため。
   * 書き加えられたら true を返し、呼び出し側は独立した行を出さない。
   */
  private markEngageSunk(from: Unit | null, target: Unit, weapon: Weapon | null): boolean {
    if (!from || !weapon) return false
    const cur = this.openEngage(from, target, weapon)
    if (!cur) return false
    cur.sunk = true
    cur.level = 'kill'
    cur.event = isShipClass(target.kind) ? 'sink' : 'shootdown'
    cur.cat = 'damage'
    cur.updatedAt = this.time
    cur.text = composeEngageText(cur)
    return true
  }

  /** まとめ終わった交戦報告を捨てる */
  private pruneEngageLogs() {
    for (const [k, e] of this.engageLogs) {
      const window = e.weapon === 'torpedo' ? TORPEDO_MERGE_WINDOW : ENGAGE_MERGE_WINDOW
      if (this.time - (e.updatedAt ?? e.t) > window) this.engageLogs.delete(k)
    }
    for (const [k, e] of this.damageLogs) {
      if (this.time - (e.updatedAt ?? e.t) > DAMAGE_MERGE_WINDOW) this.damageLogs.delete(k)
    }
  }

  /**
   * 損傷段階の変化を報告する。連続被弾で一気に悪化したときは
   * 直前の行を書き換えて、最終的な段階だけを見せる。
   */
  private logDamageState(target: Unit, state: DamageState) {
    if (!this.observable(target)) return
    const ref = this.logRef(target)
    const pct = Math.max(0, Math.round((target.hp / target.maxHp) * 100))
    const text = `${ref.label}が${DAMAGE_LABEL[state]}した（残存 HULL ${pct}%）。`
    const level: LogEntry['level'] = state === 'heavy' ? 'kill' : 'warn'
    const cur = this.damageLogs.get(target.id)
    if (cur && this.time - (cur.updatedAt ?? cur.t) <= DAMAGE_MERGE_WINDOW) {
      cur.text = text
      cur.state = state
      cur.level = level
      cur.hpRatio = target.hp / target.maxHp
      cur.updatedAt = this.time
      return
    }
    const e = this.pushLog({
      id: 0,
      t: this.time,
      text,
      level,
      event: 'damage',
      cat: 'damage',
      target: ref,
      state,
      hpRatio: target.hp / target.maxHp,
      updatedAt: this.time,
    })
    this.damageLogs.set(target.id, e)
  }

  // ---------------------------------------------------------------- 命令

  getUnit(id: number) {
    return this.units.find((u) => u.id === id && u.alive)
  }

  orderMove(ids: number[], to: Vec2) {
    const tfs = new Set<number>()
    const ags = new Set<number>()
    for (const id of ids) {
      const u = this.getUnit(id)
      if (!u) continue
      if (u.taskForceId != null) {
        tfs.add(u.taskForceId)
        continue
      }
      if (u.airGroupId != null) {
        ags.add(u.airGroupId)
        continue
      }
      if (isPlaneClass(u.kind)) {
        u.order = { type: 'strike', to: { ...to }, homeId: u.homeId ?? -1 }
      } else {
        u.order = { type: 'move', to: { ...to } }
      }
    }
    for (const tfId of tfs) this.orderTaskForceMove(tfId, to)
    for (const agId of ags) this.orderAirGroupMove(agId, to)
  }

  orderTaskForceMove(tfId: number, to: Vec2) {
    const tf = this.taskForces.find((t) => t.id === tfId)
    if (!tf) return
    tf.destination = { ...to }
    const members = this.tfMembers(tf)
    if (members.length === 0) return
    // 基準点は今の隊の位置に置き、針路も現針路から回頭させる。
    // ここで目的地方向へ向き直してしまうと、下命した瞬間に陣形が飛ぶ
    if (!tf.anchor) {
      tf.anchor = this.tfCenter(members)
      tf.heading = members[0]!.angle
    }
    this.assignFormationSlots(tf)
    if (tf.kind === 'sub') {
      // 潜水戦隊は陣形を組まないので、同じ点に重ならないよう哨区をずらす
      members.forEach((m, i) => {
        const off = (i - (members.length - 1) / 2) * 420
        m.order = { type: 'move', to: { x: to.x, y: clamp(to.y + off, 20, MAP_H - 20) } }
      })
      return
    }
    for (const m of members) m.order = { type: 'move', to: { ...to } }
  }

  orderAttack(ids: number[], targetId: number) {
    const target = this.getUnit(targetId)
    if (!target) return
    for (const id of ids) {
      const u = this.getUnit(id)
      if (!u || u.side === target.side) continue
      u.order = { type: 'attack', targetId }
      if (u.taskForceId != null) {
        const tf = this.taskForces.find((t) => t.id === u.taskForceId)
        if (tf) tf.destination = null
      }
    }
  }

  orderPatrol(ids: number[], center: Vec2, radius = 420) {
    for (const id of ids) {
      const u = this.getUnit(id)
      if (!u) continue
      u.order = { type: 'patrol', center: { ...center }, radius, phase: Math.atan2(u.y - center.y, u.x - center.x) }
    }
  }

  orderStop(ids: number[]) {
    for (const id of ids) {
      const u = this.getUnit(id)
      if (!u) continue
      if (isPlaneClass(u.kind)) {
        u.order = { type: 'patrol', center: { x: u.x, y: u.y }, radius: 260, phase: 0 }
      } else {
        u.order = { type: 'idle' }
        if (u.taskForceId != null) {
          const tf = this.taskForces.find((t) => t.id === u.taskForceId)
          if (tf) tf.destination = null
        }
      }
    }
  }

  orderRTB(ids: number[]) {
    // 部隊の一部を選んでいても、帰投は隊ごと下命する
    const expanded = new Set<number>()
    for (const id of ids) {
      const u = this.getUnit(id)
      if (!u) continue
      if (u.airGroupId != null) {
        const ag = this.airGroups.find((g) => g.id === u.airGroupId)
        if (ag) {
          for (const m of ag.memberIds) expanded.add(m)
          ag.destination = null
          continue
        }
      }
      expanded.add(id)
    }
    for (const id of expanded) {
      const u = this.getUnit(id)
      if (!u || !isPlaneClass(u.kind) || u.homeId == null) continue
      u.order = { type: 'rtb', homeId: u.homeId }
    }
  }

  toggleDive(ids: number[]) {
    for (const id of ids) {
      const u = this.getUnit(id)
      if (!u || u.kind !== 'submarine') continue
      u.submerged = !u.submerged
      if (u.side === 'blue') {
        this.log(`${u.name}が${u.submerged ? '潜航した' : '浮上した'}。`, 'order')
      }
    }
  }

  // ---------------------------------------------------------------- 司令部

  /**
   * 全軍への指令。方針・作戦目標・交戦規定を変えると、
   * 個別指令を受けていない部隊はすべてこれに従って動き直す。
   */
  setDoctrine(side: Side, patch: Partial<Doctrine>) {
    const hq = this.hq[side]
    const missionChanged = patch.mission != null && patch.mission !== hq.mission
    Object.assign(hq, patch)
    // 方針が変わったら、各部隊に判断をやり直させる
    for (const tf of this.taskForces) {
      if (tf.side !== side) continue
      tf.aiMission = null
      tf.aiNote = ''
    }
    for (const ag of this.airGroups) if (ag.side === side) ag.aiNote = ''
    if (side !== 'blue') return
    if (missionChanged) this.log(`司令部は全軍に「${MISSION_LABEL[hq.mission]}」を下令した。`, 'order')
    if (patch.objective !== undefined) {
      this.log(
        hq.objective
          ? `作戦目標を ${Math.round(hq.objective.x)},${Math.round(hq.objective.y)} に設定した。`
          : '作戦目標を解除した。',
        'order',
      )
    }
    if (patch.roe !== undefined) this.log(`交戦規定を「${ROE_LABEL[hq.roe]}」に改めた。`, 'order')
  }

  /** 部隊への個別指令。mission に null を渡すと全軍指令に従う */
  setForceDirective(tfId: number, patch: Partial<Directive>) {
    const tf = this.taskForces.find((t) => t.id === tfId)
    if (!tf) return
    Object.assign(tf.directive, patch)
    tf.aiMission = null
    tf.aiNote = ''
    // 部隊に指令を出した＝再び司令部の指揮下に入る
    if (patch.mission !== undefined && patch.mission !== 'manual') {
      for (const m of this.tfMembers(tf)) m.manual = false
    }
    if (tf.side !== 'blue') return
    if (patch.mission !== undefined) {
      const m = tf.directive.mission
      this.log(m ? `${tf.name}に「${MISSION_LABEL[m]}」を下令した。` : `${tf.name}を全軍指令の下に戻した。`, 'order')
    }
    if (patch.point !== undefined) {
      this.log(
        tf.directive.point
          ? `${tf.name}の目標を ${Math.round(tf.directive.point.x)},${Math.round(tf.directive.point.y)} に指定した。`
          : `${tf.name}の個別目標を解除した。`,
        'order',
      )
    }
  }

  /** 航空部隊への個別指令 */
  setAirDirective(agId: number, patch: Partial<Directive>) {
    const ag = this.airGroups.find((g) => g.id === agId)
    if (!ag) return
    Object.assign(ag.directive, patch)
    ag.aiNote = ''
    if (patch.mission !== undefined && patch.mission !== 'manual') {
      for (const m of this.agMembers(ag)) m.manual = false
    }
    if (ag.side !== 'blue') return
    if (patch.mission !== undefined) {
      const m = ag.directive.mission
      this.log(m ? `${ag.name}に「${MISSION_LABEL[m]}」を下令した。` : `${ag.name}を全軍指令の下に戻した。`, 'order')
    }
    if (patch.point !== undefined && ag.directive.point) {
      const p = ag.directive.point
      this.log(`${ag.name}の目標を ${Math.round(p.x)},${Math.round(p.y)} に指定した。`, 'order')
    }
  }

  /**
   * プレイヤーが直接命令を下したユニットを手動指揮に切り替える。
   * 部隊の一部でも直接動かしたら、その部隊ごと AI の手を離れる。
   */
  markManual(ids: number[]) {
    const tfs = new Set<number>()
    const ags = new Set<number>()
    for (const id of ids) {
      const u = this.getUnit(id)
      if (!u) continue
      u.manual = true
      if (u.taskForceId != null) tfs.add(u.taskForceId)
      if (u.airGroupId != null) ags.add(u.airGroupId)
    }
    for (const tf of this.taskForces) {
      if (!tfs.has(tf.id)) continue
      tf.directive.mission = 'manual'
      tf.aiMission = null
      tf.aiNote = ''
      for (const m of this.tfMembers(tf)) m.manual = true
    }
    for (const ag of this.airGroups) {
      if (!ags.has(ag.id)) continue
      ag.directive.mission = 'manual'
      ag.aiNote = ''
      for (const m of this.agMembers(ag)) m.manual = true
    }
  }

  /** 手動指揮を解いて、司令部の指揮下に戻す */
  releaseManual(ids: number[]) {
    for (const id of ids) {
      const u = this.getUnit(id)
      if (!u) continue
      u.manual = false
      if (u.taskForceId != null) {
        const tf = this.taskForces.find((t) => t.id === u.taskForceId)
        if (tf && tf.directive.mission === 'manual') this.setForceDirective(tf.id, { mission: null })
      }
      if (u.airGroupId != null) {
        const ag = this.airGroups.find((g) => g.id === u.airGroupId)
        if (ag && ag.directive.mission === 'manual') this.setAirDirective(ag.id, { mission: null })
      }
    }
  }

  // ---------------------------------------------------------------- 機動部隊

  createTaskForce(ids: number[], name?: string, kind: TaskForce['kind'] = 'surface'): TaskForce | null {
    const members = ids.map((id) => this.getUnit(id)).filter((u): u is Unit => !!u && isShipClass(u.kind))
    if (members.length === 0) return null
    const side = members[0]!.side
    // 既存部隊から抜けさせる
    for (const m of members) this.removeFromTaskForce(m.id)
    const tf: TaskForce = {
      id: this.nextTfId++,
      side,
      kind,
      name: name ?? `第${this.nextTfId - 1}機動部隊`,
      memberIds: members.filter((m) => m.side === side).map((m) => m.id),
      formation: 'screen',
      directive: emptyDirective(),
      aiMission: null,
      aiNote: '',
      formationLocked: false,
      destination: null,
      heading: members[0]!.angle,
      anchor: null,
      speed: 0,
    }
    this.taskForces.push(tf)
    for (const m of members) m.taskForceId = tf.id
    this.assignFormationSlots(tf)
    if (side === 'blue') this.log(`${tf.name}を編成した（${tf.memberIds.length}隻）。`, 'order')
    return tf
  }

  disbandTaskForce(tfId: number) {
    const idx = this.taskForces.findIndex((t) => t.id === tfId)
    if (idx < 0) return
    const tf = this.taskForces[idx]!
    for (const id of tf.memberIds) {
      const u = this.getUnit(id)
      if (u) u.taskForceId = null
    }
    this.taskForces.splice(idx, 1)
    if (tf.side === 'blue') this.log(`${tf.name}を解散した。`, 'order')
  }

  removeFromTaskForce(unitId: number) {
    for (const tf of this.taskForces) {
      const i = tf.memberIds.indexOf(unitId)
      if (i >= 0) {
        tf.memberIds.splice(i, 1)
        const u = this.units.find((x) => x.id === unitId)
        if (u) u.taskForceId = null
        this.assignFormationSlots(tf)
      }
    }
    this.taskForces = this.taskForces.filter((tf) => tf.memberIds.length > 0)
  }

  /**
   * 陣形変更はログに残さない（切り替えるたびに履歴が埋まるため）。
   * プレイヤーが選んだ陣形はそのまま保たれ、以後 AI は陣形に手を出さない。
   */
  setFormation(tfId: number, formation: TfFormation, byPlayer = false) {
    const tf = this.taskForces.find((t) => t.id === tfId)
    if (!tf) return
    if (byPlayer) tf.formationLocked = true
    if (tf.formation === formation) return
    tf.formation = formation
    this.assignFormationSlots(tf)
    if (tf.destination) this.orderTaskForceMove(tf.id, tf.destination)
  }

  tfMembers(tf: TaskForce): Unit[] {
    return tf.memberIds.map((id) => this.getUnit(id)).filter((u): u is Unit => !!u)
  }

  /** 隊の中心（基準点の初期値・追従先） */
  private tfCenter(members: Unit[]): Vec2 {
    const n = members.length
    return {
      x: members.reduce((s, u) => s + u.x, 0) / n,
      y: members.reduce((s, u) => s + u.y, 0) / n,
    }
  }

  /**
   * 基準点（仮想旗艦）を進める。
   * 速力・回頭ともに隊内で最も鈍い艦に合わせ、さらに定位置から遅れている艦があれば
   * その分だけ減速する。こうすると隊は陣形を保ったまま航進する。
   */
  private advanceTaskForces(dt: number) {
    for (const tf of this.taskForces) {
      const members = this.tfMembers(tf).filter((u) => u.alive)
      if (members.length === 0) continue
      const center = this.tfCenter(members)
      if (!tf.anchor) {
        tf.anchor = center
        tf.heading = members[0]!.angle
      }

      if (!tf.destination) {
        // 停止中や個別命令中は、隊の実位置へゆっくり基準点を寄せる
        const k = Math.min(1, dt * 0.5)
        tf.anchor.x += (center.x - tf.anchor.x) * k
        tf.anchor.y += (center.y - tf.anchor.y) * k
        tf.speed += (0 - tf.speed) * Math.min(1, dt * 0.5)
        continue
      }

      const dest = tf.destination
      const specs = members.map((u) => unitShipSpec(u))
      // 最鈍艦にも余力を残す速力で航進する（遅れた艦が追いつけるように）
      const fleetSpeed = Math.min(...specs.map((s) => s.speed)) * 0.88
      // 隊の旋回半径は最も鈍重な艦（＝最大半径）に合わせる。
      // 外側を回る艦はさらに大回りになるので、少し余裕を持たせる
      const fleetRadius = Math.max(...specs.map((s) => turnRadiusOf(s))) * 1.3

      const d = dist(tf.anchor, dest)
      const want = Math.atan2(dest.y - tf.anchor.y, dest.x - tf.anchor.x)
      const diff = angleDiff(tf.heading, want)
      // 基準点も艦と同じく、進んだ分しか向きを変えられない
      const fleetTurn = tf.speed / fleetRadius
      tf.heading += clamp(diff, -fleetTurn * dt, fleetTurn * dt)

      // 定位置から最も離れている艦を待つ
      let lag = 0
      for (const m of members) {
        if (m.order.type !== 'move') continue
        const st = this.stationPoint(tf, m)
        lag = Math.max(lag, dist(m, st))
      }
      const throttle = clamp(1 - (lag - 70) / 320, 0.2, 1)
      const turnPenalty = 1 - Math.min(0.55, Math.abs(diff) / Math.PI)
      const arrive = Math.min(1, d / 120)
      const target = fleetSpeed * throttle * turnPenalty * arrive
      tf.speed += (target - tf.speed) * Math.min(1, dt * 0.7)

      tf.anchor.x = clamp(tf.anchor.x + Math.cos(tf.heading) * tf.speed * dt, 20, MAP_W - 20)
      tf.anchor.y = clamp(tf.anchor.y + Math.sin(tf.heading) * tf.speed * dt, 20, MAP_H - 20)

      if (dist(tf.anchor, dest) < 20) {
        tf.destination = null
        for (const m of members) {
          if (m.order.type === 'move') m.order = { type: 'idle' }
        }
      }
    }
  }

  /** tf の陣形上で u が占めるべき絶対座標 */
  private stationPoint(tf: TaskForce, u: Unit): Vec2 {
    const base = tf.anchor ?? { x: u.x, y: u.y }
    const c = Math.cos(tf.heading)
    const s = Math.sin(tf.heading)
    return { x: base.x + u.slot.x * c - u.slot.y * s, y: base.y + u.slot.x * s + u.slot.y * c }
  }

  /** 陣形を組んでいる艦の定位置。組んでいなければ null */
  private station(u: Unit): { p: Vec2; heading: number; speed: number } | null {
    if (u.taskForceId == null) return null
    const tf = this.taskForces.find((t) => t.id === u.taskForceId)
    if (!tf || !tf.anchor) return null
    // 潜水戦隊は隊としてまとまらず、各艦が自分の哨区で行動する
    if (tf.kind === 'sub') return null
    if (tf.memberIds.length < 2 && !tf.destination) return null
    return { p: this.stationPoint(tf, u), heading: tf.heading, speed: tf.speed }
  }

  /**
   * 陣形スロットを割り当てる。slot は進行方向を +x とするローカル座標。
   * line:    単縦陣（縦一列）
   * double:  複縦陣（二列縦隊）
   * abreast: 単横陣（横一線）
   * echelon: 梯形陣（右方への斜め梯列）
   * diamond: 方錐陣（主力を中心に菱形の環を重ねる）
   * circle:  環状陣（等間隔の円）
   * screen:  輪形陣（空母/戦艦を中核に護衛が円を張る）
   */
  private assignFormationSlots(tf: TaskForce) {
    const members = this.tfMembers(tf)
    const gap = 130
    if (tf.formation === 'line') {
      members.forEach((m, i) => {
        m.slot = { x: -i * gap, y: 0 }
      })
      return
    }
    if (tf.formation === 'double') {
      members.forEach((m, i) => {
        const col = i % 2 === 0 ? -1 : 1
        m.slot = { x: -Math.floor(i / 2) * gap, y: col * gap * 0.55 }
      })
      return
    }
    if (tf.formation === 'abreast') {
      const mid = (members.length - 1) / 2
      members.forEach((m, i) => {
        m.slot = { x: 0, y: (i - mid) * gap }
      })
      return
    }
    if (tf.formation === 'echelon') {
      members.forEach((m, i) => {
        m.slot = { x: -i * gap * 0.8, y: i * gap * 0.6 }
      })
      return
    }
    if (tf.formation === 'diamond') {
      // 主力を内側に、護衛を外側の環に置く
      const ordered = [
        ...members.filter((m) => m.kind === 'carrier' || m.kind === 'battleship'),
        ...members.filter((m) => m.kind !== 'carrier' && m.kind !== 'battleship'),
      ]
      let idx = 0
      let ring = 0
      while (idx < ordered.length) {
        const slots = ring === 0 ? 1 : ring * 4
        const r = ring * gap * 1.1
        for (let k = 0; k < slots && idx < ordered.length; k++, idx++) {
          const a = (k / slots) * Math.PI * 2
          const c = Math.cos(a)
          const s = Math.sin(a)
          // L1 ノルムで正規化して菱形（方錐）に整える
          const n = Math.abs(c) + Math.abs(s) || 1
          ordered[idx]!.slot = { x: (c / n) * r, y: (s / n) * r }
        }
        ring++
      }
      return
    }
    if (tf.formation === 'circle') {
      const r = gap * (0.9 + members.length * 0.14)
      members.forEach((m, i) => {
        const a = (i / members.length) * Math.PI * 2
        m.slot = { x: Math.cos(a) * r, y: Math.sin(a) * r }
      })
      return
    }
    // screen（輪形陣）
    const core = members.filter((m) => m.kind === 'carrier' || m.kind === 'battleship')
    const escort = members.filter((m) => m.kind !== 'carrier' && m.kind !== 'battleship')
    core.forEach((m, i) => {
      m.slot = { x: -i * gap, y: i % 2 === 0 ? 0 : gap * 0.5 }
    })
    const r = gap * (1.6 + escort.length * 0.1)
    escort.forEach((m, i) => {
      const a = (i / Math.max(1, escort.length)) * Math.PI * 2 - Math.PI / 2
      m.slot = { x: Math.cos(a) * r, y: Math.sin(a) * r }
    })
  }

  // ---------------------------------------------------------------- 航空部隊

  /** 展開中の編隊をまとめて航空部隊を編成する */
  createAirGroup(ids: number[], name?: string, quiet = false): AirGroup | null {
    const members = ids.map((id) => this.getUnit(id)).filter((u): u is Unit => !!u && isPlaneClass(u.kind))
    if (members.length === 0) return null
    const side = members[0]!.side
    const crew = members.filter((m) => m.side === side)
    for (const m of crew) this.removeFromAirGroup(m.id)
    const ag: AirGroup = {
      id: this.nextAgId++,
      side,
      name: name ?? `第${this.nextAgId - 1}航空部隊`,
      memberIds: crew.map((m) => m.id),
      formation: 'strike',
      destination: null,
      heading: crew[0]!.angle,
      cruise: 0,
      directive: emptyDirective(),
      aiNote: '',
    }
    this.airGroups.push(ag)
    for (const m of crew) m.airGroupId = ag.id
    this.assignAirSlots(ag)
    this.refreshCruise(ag)
    if (side === 'blue' && !quiet) {
      this.log(`${ag.name}を編成した（${this.airPlaneCount(ag)}機・${ag.memberIds.length}編隊）。`, 'order')
    }
    return ag
  }

  disbandAirGroup(agId: number) {
    const idx = this.airGroups.findIndex((g) => g.id === agId)
    if (idx < 0) return
    const ag = this.airGroups[idx]!
    for (const id of ag.memberIds) {
      const u = this.getUnit(id)
      if (u) u.airGroupId = null
    }
    this.airGroups.splice(idx, 1)
    if (ag.side === 'blue') this.log(`${ag.name}を解散した。`, 'order')
  }

  removeFromAirGroup(unitId: number) {
    for (const ag of this.airGroups) {
      const i = ag.memberIds.indexOf(unitId)
      if (i >= 0) {
        ag.memberIds.splice(i, 1)
        const u = this.units.find((x) => x.id === unitId)
        if (u) u.airGroupId = null
        this.assignAirSlots(ag)
        this.refreshCruise(ag)
      }
    }
    this.airGroups = this.airGroups.filter((ag) => ag.memberIds.length > 0)
  }

  setAirFormation(agId: number, formation: AirGroup['formation']) {
    const ag = this.airGroups.find((g) => g.id === agId)
    if (!ag) return
    ag.formation = formation
    this.assignAirSlots(ag)
    if (ag.destination) this.orderAirGroupMove(ag.id, ag.destination)
    if (ag.side === 'blue') this.log(`${ag.name}が${AIR_FORMATION_LABEL[formation]}に隊形を変えた。`, 'order')
  }

  agMembers(ag: AirGroup): Unit[] {
    return ag.memberIds.map((id) => this.getUnit(id)).filter((u): u is Unit => !!u)
  }

  /** 部隊の総機数 */
  airPlaneCount(ag: AirGroup): number {
    return this.agMembers(ag).reduce((s, u) => s + u.count, 0)
  }

  orderAirGroupMove(agId: number, to: Vec2) {
    const ag = this.airGroups.find((g) => g.id === agId)
    if (!ag) return
    ag.destination = { ...to }
    const members = this.agMembers(ag)
    if (members.length === 0) return
    const c = this.airGroupCenter(ag)
    ag.heading = Math.atan2(to.y - c.y, to.x - c.x)
    this.assignAirSlots(ag)
    for (const m of members) m.order = { type: 'strike', to: { ...to }, homeId: m.homeId ?? -1 }
  }

  airGroupCenter(ag: AirGroup): Vec2 {
    const m = this.agMembers(ag)
    if (m.length === 0) return { x: 0, y: 0 }
    return {
      x: m.reduce((s, u) => s + u.x, 0) / m.length,
      y: m.reduce((s, u) => s + u.y, 0) / m.length,
    }
  }

  /** 隊内で最も遅い機種に巡航速度を合わせる（速い戦闘機が置き去りにしない） */
  private refreshCruise(ag: AirGroup) {
    const m = this.agMembers(ag)
    ag.cruise = m.length ? Math.min(...m.map((u) => PLANE_SPECS[u.kind as PlaneClass].speed)) : 0
  }

  /**
   * 航空隊形のスロット。
   * strike:  爆撃機を中央に固め、戦闘機を前方左右に、哨戒機は後方
   * echelon: 斜めの梯団
   * spread:  横一線に大きく広げた索敵隊形
   */
  private assignAirSlots(ag: AirGroup) {
    const members = this.agMembers(ag)
    const gap = 150
    if (ag.formation === 'echelon') {
      members.forEach((m, i) => {
        m.slot = { x: -i * gap * 0.8, y: i * gap * 0.6 }
      })
      return
    }
    if (ag.formation === 'spread') {
      const wide = 420
      members.forEach((m, i) => {
        const off = i - (members.length - 1) / 2
        m.slot = { x: -Math.abs(off) * 60, y: off * wide }
      })
      return
    }
    // strike（攻撃隊形）
    const strikers = members.filter((m) => m.kind === 'bomber')
    const escorts = members.filter((m) => m.kind === 'fighter')
    const scouts = members.filter((m) => m.kind === 'patrol')
    strikers.forEach((m, i) => {
      const off = i - (strikers.length - 1) / 2
      m.slot = { x: -Math.abs(off) * gap * 0.5, y: off * gap * 0.8 }
    })
    escorts.forEach((m, i) => {
      const side = i % 2 === 0 ? -1 : 1
      const rank = Math.floor(i / 2)
      m.slot = { x: gap * (0.7 - rank * 0.4), y: side * gap * (1.1 + rank * 0.5) }
    })
    scouts.forEach((m, i) => {
      m.slot = { x: -gap * (1.4 + i * 0.5), y: 0 }
    })
  }

  private updateAirGroups() {
    for (const ag of this.airGroups) {
      const before = ag.memberIds.length
      ag.memberIds = ag.memberIds.filter((id) => !!this.getUnit(id))
      const m = this.agMembers(ag)
      if (m.length === 0) continue
      if (ag.memberIds.length !== before) {
        this.assignAirSlots(ag)
        this.refreshCruise(ag)
      }
      if (ag.cruise <= 0) this.refreshCruise(ag)
      ag.heading = m[0]!.angle
    }
    for (const ag of this.airGroups.filter((g) => g.memberIds.length === 0)) {
      if (ag.side === 'blue') this.log(`${ag.name}は全機を失い、消滅した。`, 'kill')
    }
    this.airGroups = this.airGroups.filter((ag) => ag.memberIds.length > 0)
  }

  // ---------------------------------------------------------------- 航空運用

  /** 空母から発艦させる。戻り値は編隊 or null */
  launch(carrierId: number, kind: PlaneClass, target: Vec2 | null, ignoreCd = false): Unit | null {
    const cv = this.getUnit(carrierId)
    if (!cv || cv.kind !== 'carrier' || !cv.hangar) return null
    if (cv.launchCd > 0 && !ignoreCd) return null
    const spec = PLANE_SPECS[kind]
    const avail = cv.hangar[kind]
    if (avail <= 0) {
      if (cv.side === 'blue') this.log(`${cv.name}に${spec.label}の在庫がない。`, 'warn')
      return null
    }
    const n = Math.min(spec.squadron, avail)
    cv.hangar[kind] -= n
    cv.launchCd = 4
    const sq = this.deploySquadron(cv, kind, n, target)
    if (cv.side === 'blue') this.log(`${cv.name}から${spec.label}${n}機が発艦した。`, 'order')
    return sq
  }

  /**
   * 甲板から編隊を送り出す。格納庫の増減はしない（呼び出し側の責任）。
   */
  private deploySquadron(cv: Unit, kind: PlaneClass, n: number, target: Vec2 | null): Unit {
    const off = 60
    // 同時発艦した編隊が重ならないよう横方向に少し散らす
    const lat = (Math.random() - 0.5) * 70
    const sq = this.spawnSquadron(
      cv.side,
      kind,
      cv.x + Math.cos(cv.angle) * off - Math.sin(cv.angle) * lat,
      cv.y + Math.sin(cv.angle) * off + Math.cos(cv.angle) * lat,
      cv.id,
      n,
    )
    sq.angle = cv.angle
    if (target) {
      sq.order = { type: 'strike', to: { ...target }, homeId: cv.id }
    } else {
      sq.order = { type: 'patrol', center: { x: cv.x, y: cv.y }, radius: 500, phase: 0 }
    }
    return sq
  }

  /**
   * 攻撃隊の一斉発艦。複数の空母から爆撃機と直掩戦闘機を上げ、
   * そのまま 1 個の航空部隊に編成して目標へ向かわせる。
   */
  launchPackage(
    carrierIds: number[],
    target: Vec2 | null,
    plan: Partial<Record<PlaneClass, number>> = { bomber: 2, fighter: 1 },
    name?: string,
  ): AirGroup | null {
    const carriers = carrierIds
      .map((id) => this.getUnit(id))
      .filter((cv): cv is Unit => !!cv && cv.kind === 'carrier' && !!cv.hangar)
    if (carriers.length === 0) return null

    const launched: Unit[] = []
    // 機種ごとに、空母を順ぐりに使って所要編隊数を揃える
    for (const kind of ['bomber', 'fighter', 'patrol'] as PlaneClass[]) {
      const want = plan[kind] ?? 0
      for (let i = 0; i < want; i++) {
        const cv = carriers
          .filter((c) => c.hangar![kind] > 0)
          .sort((a, b) => b.hangar![kind] - a.hangar![kind])[0]
        if (!cv) break
        const sq = this.launch(cv.id, kind, target, true)
        if (sq) launched.push(sq)
      }
    }
    if (launched.length === 0) {
      const cv = carriers[0]!
      if (cv.side === 'blue') this.log(`${cv.name}に発艦できる機がない。`, 'warn')
      return null
    }
    // 一斉発艦した分の甲板作業時間
    for (const cv of carriers) cv.launchCd = Math.max(cv.launchCd, 6)

    if (launched.length === 1) {
      // 1 編隊だけなら部隊にする意味がない
      return null
    }
    const ag = this.createAirGroup(launched.map((u) => u.id), name)
    if (ag && target) this.orderAirGroupMove(ag.id, target)
    return ag
  }

  // ---------------------------------------------------------------- 航空隊の編成

  /** 空母の格納庫から機体を引き当てて、出撃前の航空隊を編成する */
  formAirWing(carrierId: number, planes: Partial<Record<PlaneClass, number>>, name?: string): AirWing | null {
    const cv = this.getUnit(carrierId)
    if (!cv || cv.kind !== 'carrier' || !cv.hangar) return null
    const req = { fighter: 0, patrol: 0, bomber: 0 } as Record<PlaneClass, number>
    for (const k of ALL_PLANE_CLASSES) req[k] = Math.max(0, Math.floor(planes[k] ?? 0))
    const total = ALL_PLANE_CLASSES.reduce((s, k) => s + req[k], 0)
    if (total <= 0) return null
    for (const k of ALL_PLANE_CLASSES) {
      if (req[k] > cv.hangar[k]) {
        if (cv.side === 'blue') this.log(`${cv.name}は${PLANE_SPECS[k].label}の在庫が足りない。`, 'warn')
        return null
      }
    }
    for (const k of ALL_PLANE_CLASSES) cv.hangar[k] -= req[k]
    const wing: AirWing = {
      id: this.nextAwId++,
      side: cv.side,
      name: name ?? `第${this.nextAwId - 1}航空隊`,
      homeId: cv.id,
      planes: req,
    }
    this.airWings.push(wing)
    if (cv.side === 'blue') {
      this.log(`${cv.name}で${wing.name}を編成した（${this.wingSummary(wing)}／計${total}機）。`, 'order')
    }
    return wing
  }

  /** 編成を解いて機体を格納庫へ戻す */
  disbandAirWing(wingId: number) {
    const idx = this.airWings.findIndex((w) => w.id === wingId)
    if (idx < 0) return
    const wing = this.airWings[idx]!
    const cv = this.getUnit(wing.homeId)
    if (cv && cv.hangar) {
      for (const k of ALL_PLANE_CLASSES) cv.hangar[k] += wing.planes[k]
    }
    this.airWings.splice(idx, 1)
    if (wing.side === 'blue') this.log(`${wing.name}を解体し、機体を格納庫に戻した。`, 'order')
  }

  /** 編成済み航空隊の出撃。機種ごとに編隊へ分けて発艦し、航空部隊として送り出す */
  sortieAirWing(wingId: number, target: Vec2 | null): AirGroup | null {
    const idx = this.airWings.findIndex((w) => w.id === wingId)
    if (idx < 0) return null
    const wing = this.airWings[idx]!
    const cv = this.getUnit(wing.homeId)
    if (!cv || cv.kind !== 'carrier') {
      if (wing.side === 'blue') this.log(`${wing.name}は母艦を失い、出撃できない。`, 'warn')
      return null
    }
    if (cv.launchCd > 0) {
      if (wing.side === 'blue') this.log(`${cv.name}は甲板作業中で発艦できない。`, 'warn')
      return null
    }
    const launched: Unit[] = []
    for (const kind of ALL_PLANE_CLASSES) {
      // 定数（1編隊の機数）を超える分は複数の編隊に分ける
      let left = wing.planes[kind]
      const per = PLANE_SPECS[kind].squadron
      while (left > 0) {
        const take = Math.min(per, left)
        left -= take
        launched.push(this.deploySquadron(cv, kind, take, target))
      }
    }
    if (launched.length === 0) return null
    cv.launchCd = 6
    this.airWings.splice(idx, 1)
    // 編成時に告知済みなので、ここでは出撃だけを記録する
    const ag = this.createAirGroup(launched.map((u) => u.id), wing.name, true)
    if (ag && target) this.orderAirGroupMove(ag.id, target)
    if (wing.side === 'blue') {
      this.log(`${cv.name}から${wing.name}が出撃した（${this.wingSummary(wing)}）。`, 'order')
    }
    return ag
  }

  /** 「戦闘機x3 爆撃機x6」形式の編成内訳 */
  wingSummary(wing: AirWing): string {
    return ALL_PLANE_CLASSES.filter((k) => wing.planes[k] > 0)
      .map((k) => `${PLANE_SPECS[k].code}x${wing.planes[k]}`)
      .join(' ')
  }

  wingTotal(wing: AirWing): number {
    return ALL_PLANE_CLASSES.reduce((s, k) => s + wing.planes[k], 0)
  }

  private land(sq: Unit, cv: Unit) {
    if (cv.hangar && isPlaneClass(sq.kind)) {
      cv.hangar[sq.kind] += sq.count
    }
    sq.alive = false
    if (sq.airGroupId != null) {
      // 帰投で隊が空になった場合は「消滅」ではなく解散扱いにする
      const ag = this.airGroups.find((g) => g.id === sq.airGroupId)
      this.removeFromAirGroup(sq.id)
      if (ag && ag.memberIds.length === 0 && ag.side === 'blue') {
        this.log(`${ag.name}は全機が帰投した。`, 'info')
      }
    }
    if (sq.side === 'blue') this.log(`${PLANE_SPECS[sq.kind as PlaneClass].label}編隊が${cv.name}に着艦した（${sq.count}機）。`, 'info')
  }

  // ---------------------------------------------------------------- 更新

  update(dt: number) {
    if (this.gameOver) return
    this.time += dt

    this.updateDetection()
    this.advanceTaskForces(dt)
    for (const u of this.units) {
      if (!u.alive) continue
      if (isPlaneClass(u.kind)) this.updatePlane(u, dt)
      else this.updateShip(u, dt)
    }
    this.updateProjectiles(dt)
    this.updateEffects(dt)
    this.updateTaskForces()
    this.updateAirGroups()
    this.aiTimer -= dt
    if (this.aiTimer <= 0) {
      this.aiTimer = AI_INTERVAL
      // 両軍とも同じ機構で動く。違うのは司令部指令を誰が決めるかだけ
      runCommandAI(this, 'blue')
      runCommandAI(this, 'red')
    }
    this.pruneEngageLogs()
    this.cleanup()
    this.checkVictory()
  }

  // -------- 索敵

  private sensorRange(u: Unit, forSubmerged: boolean): number {
    if (isPlaneClass(u.kind)) {
      const s = PLANE_SPECS[u.kind as PlaneClass]
      // 航空機は潜航中の潜水艦を浅深度でしか見つけられない
      return forSubmerged ? (u.kind === 'patrol' ? s.radar * 0.45 : 0) : s.radar
    }
    const s = unitShipSpec(u)
    if (u.kind === 'submarine' && u.submerged) {
      return forSubmerged ? s.sonar : s.sonar * 1.1
    }
    return forSubmerged ? s.sonar : s.radar
  }

  private updateDetection() {
    for (const side of ['blue', 'red'] as Side[]) {
      const enemy: Side = side === 'blue' ? 'red' : 'blue'
      const sensors = this.units.filter((u) => u.alive && u.side === side)
      const targets = this.units.filter((u) => u.alive && u.side === enemy)
      const now = new Set<number>()
      /** 我が方の分だけ、どの艦がどの手段で捉えたかを控えておく */
      const finders = side === 'blue' ? new Map<number, { by: Unit; sonar: boolean }>() : null
      for (const t of targets) {
        const submerged = t.kind === 'submarine' && t.submerged && t.revealTimer <= 0
        let sig = isPlaneClass(t.kind) ? 0.9 : unitShipSpec(t).signature
        if (submerged) sig *= SUB_SUBMERGED_SIGNATURE_MUL
        if (t.revealTimer > 0) sig *= 2.2
        for (const s of sensors) {
          const r = this.sensorRange(s, submerged) * sig
          if (r <= 0) continue
          if (dist(s, t) <= r) {
            now.add(t.id)
            finders?.set(t.id, { by: s, sonar: submerged })
            break
          }
        }
      }
      this.detected[side] = now
      if (finders) this.reportContacts(now, finders)
      const mem = this.contacts[side]
      for (const t of targets) {
        if (now.has(t.id)) {
          mem.set(t.id, { unitId: t.id, kind: t.kind, x: t.x, y: t.y, seenAt: this.time, live: true })
        } else {
          const c = mem.get(t.id)
          if (c) {
            c.live = false
            if (this.time - c.seenAt > CONTACT_MEMORY) mem.delete(t.id)
          }
        }
      }
    }
  }

  /**
   * 敵の発見と喪失を報告する。
   * 探知は射程の縁で途切れやすいので、見失った報告は数秒待ってから出す。
   */
  private reportContacts(now: Set<number>, finders: Map<number, { by: Unit; sonar: boolean }>) {
    for (const id of now) {
      const st = this.contactLog.get(id)
      if (st?.reported) {
        // 一瞬切れただけなら、再探知の報告は出さない
        st.lostAt = null
        continue
      }
      const t = this.getUnit(id)
      const f = finders.get(id)
      const label = t ? this.logRef(t).label : ''
      if (t && f) {
        const sensor = f.sonar ? '聴音' : '電探'
        this.pushLog({
          id: 0,
          t: this.time,
          text: `${this.logRef(f.by).label}が${this.logRef(t).label}を${sensor}で探知した。`,
          level: 'info',
          event: 'detect',
          cat: 'scout',
          actor: this.logRef(f.by),
          target: this.logRef(t),
        })
      }
      this.contactLog.set(id, { reported: true, lostAt: null, label })
    }

    for (const [id, st] of this.contactLog) {
      if (now.has(id)) continue
      const t = this.getUnit(id)
      if (!t) {
        // 沈んだ相手は「見失った」ではないので黙って忘れる
        this.contactLog.delete(id)
        continue
      }
      if (!st.reported) continue
      if (st.lostAt == null) {
        st.lostAt = this.time
        continue
      }
      if (this.time - st.lostAt >= CONTACT_LOST_GRACE) {
        this.pushLog({
          id: 0,
          t: this.time,
          text: `${st.label || this.logRef(t).label}を見失った。`,
          level: 'info',
          event: 'lost',
          cat: 'scout',
          target: this.logRef(t),
        })
        st.reported = false
        st.lostAt = null
      }
    }
  }

  /** side から見て見えている敵ユニット */
  visibleEnemies(side: Side): Unit[] {
    const set = this.detected[side]
    return this.units.filter((u) => u.alive && u.side !== side && set.has(u.id))
  }

  // -------- 艦艇

  private updateShip(u: Unit, dt: number) {
    const spec = unitShipSpec(u)
    u.gunCd = Math.max(0, u.gunCd - dt)
    u.torpCd = Math.max(0, u.torpCd - dt)
    u.dcCd = Math.max(0, u.dcCd - dt)
    u.launchCd = Math.max(0, u.launchCd - dt)
    u.revealTimer = Math.max(0, u.revealTimer - dt)

    // --- 移動目標の決定
    let goal: Vec2 | null = null
    // 陣形を組んでいる場合の保持情報（定位置での針路と隊速）
    let hold: { heading: number; speed: number } | null = null
    const o = u.order
    if (o.type === 'move') {
      const st = this.station(u)
      if (st) {
        goal = st.p
        hold = { heading: st.heading, speed: st.speed }
      } else {
        goal = { ...o.to }
      }
    } else if (o.type === 'idle') {
      // 停止中も定位置に就いて陣形を保つ
      const st = this.station(u)
      if (st) {
        goal = st.p
        hold = { heading: st.heading, speed: st.speed }
      }
    } else if (o.type === 'attack') {
      const t = this.getUnit(o.targetId)
      if (!t || !t.alive) {
        u.order = { type: 'idle' }
      } else {
        // 潜航中の相手には爆雷しか届かないので、その射程まで肉薄する
        const asw = t.kind === 'submarine' && t.submerged && spec.depthCharge
        const weaponRange = asw
          ? spec.depthCharge!.range
          : Math.max(spec.gunRange, spec.torpedo?.range ?? 0)
        const d = dist(u, t)
        // 射程の 85% まで詰める
        if (d > weaponRange * 0.85) goal = { x: t.x, y: t.y }
      }
    } else if (o.type === 'patrol') {
      o.phase += (dt * spec.speed) / Math.max(60, o.radius)
      goal = {
        x: o.center.x + Math.cos(o.phase) * o.radius,
        y: o.center.y + Math.sin(o.phase) * o.radius,
      }
    }

    // --- 操艦
    let maxSpeed = spec.speed
    if (u.kind === 'submarine' && u.submerged) maxSpeed *= SUB_SUBMERGED_SPEED_MUL
    if (goal) {
      const d = dist(u, goal)
      let want: number
      let target: number
      if (hold) {
        // 定位置そのものではなく、その少し前方を狙う。
        // こうすると横のずれを詰めながら自然に隊の針路へ揃う
        const c = Math.cos(hold.heading)
        const s = Math.sin(hold.heading)
        want = Math.atan2(goal.y + s * 70 - u.y, goal.x + c * 70 - u.x)
        // 隊速を基準に、前に出ていれば落とし、遅れていれば増速する。
        // 横にずれている分は、回り込むための行き足として足す
        const along = (u.x - goal.x) * c + (u.y - goal.y) * s
        const lateral = Math.abs((u.y - goal.y) * c - (u.x - goal.x) * s)
        target = clamp(hold.speed - along * 0.6 + Math.max(0, lateral - 12) * 0.4, 0, maxSpeed)
        // 定位置より前に出過ぎた艦は止まっても戻れないので、行き足を残して回り込ませる
        if (along > 25 && d > 90) target = Math.max(target, Math.min(maxSpeed * 0.5, along * 0.2))
      } else {
        want = Math.atan2(goal.y - u.y, goal.x - u.x)
        target = maxSpeed * Math.min(1, d / 90)
      }
      const diff = angleDiff(u.angle, want)
      // 大きく回頭中は減速する
      const turnPenalty = 1 - Math.min(0.55, Math.abs(diff) / Math.PI)
      // 舵を切っても速力がなければ回頭できない。回頭は最小旋回半径に縛られる
      const rate = turnRateAt(spec, u.speed)
      u.angle += clamp(diff, -rate * dt, rate * dt)
      // 真後ろへ向かうときも、行き足を保ったまま半径いっぱいで回り込む
      if (Math.abs(diff) > 0.6) target = Math.max(target, maxSpeed * 0.3)
      u.speed += (target * turnPenalty - u.speed) * Math.min(1, dt * 0.7)
      // 単艦行動時のみ、自艦で到着を判定する（隊は基準点の到着で解く）
      if (!hold && d < 25 && o.type === 'move') u.order = { type: 'idle' }
    } else {
      u.speed += (0 - u.speed) * Math.min(1, dt * 0.5)
    }
    u.x = clamp(u.x + Math.cos(u.angle) * u.speed * dt, 20, MAP_W - 20)
    u.y = clamp(u.y + Math.sin(u.angle) * u.speed * dt, 20, MAP_H - 20)

    // --- 交戦
    this.shipCombat(u, spec, dt)
  }

  private shipCombat(u: Unit, spec: ShipSpec, dt: number) {
    const enemies = this.visibleEnemies(u.side)
    if (enemies.length === 0) return
    const surface = enemies.filter((e) => isShipClass(e.kind))
    const air = enemies.filter((e) => isPlaneClass(e.kind))

    // 命令で指定された目標を優先
    const ordered = u.order.type === 'attack' ? this.getUnit(u.order.targetId) : null
    // 交戦回避を命じられている艦は、こちらからは撃たない（対空・爆雷の自衛は続ける）
    const holdFire = u.holdFire && u.order.type !== 'attack'

    // --- 主砲
    if (spec.gunRange > 0 && u.gunCd <= 0 && !holdFire) {
      const cands = surface.filter((e) => !(e.kind === 'submarine' && e.submerged))
      const t = pickTarget(u, ordered && cands.includes(ordered) ? [ordered] : cands, spec.gunRange)
      if (t) {
        u.gunCd = spec.gunReload
        u.lastFireAt = this.time
        u.combat.shots++
        this.logEngage(u, t, 'gun', { shots: 1 })
        if (u.kind === 'submarine') u.revealTimer = REVEAL_TIME
        const d = dist(u, t)
        const lead = leadPoint(u, t, 400)
        this.projectiles.push({
          id: this.nextId++,
          kind: 'shell',
          side: u.side,
          x: u.x,
          y: u.y,
          vx: ((lead.x - u.x) / d) * 400,
          vy: ((lead.y - u.y) / d) * 400,
          life: d / 400 + 0.05,
          damage: spec.gunDamage * (0.8 + Math.random() * 0.4),
          targetId: t.id,
          shooterId: u.id,
        })
        this.effects.push({ kind: 'tracer', x: u.x, y: u.y, x2: lead.x, y2: lead.y, t: 0, life: 0.16, size: 1, side: u.side })
      }
    }

    // --- 魚雷
    if (spec.torpedo && u.torpCd <= 0 && !holdFire) {
      const tp = spec.torpedo
      const cands = surface.filter((e) => e.kind !== 'submarine' || !e.submerged || u.kind === 'submarine')
      const t = pickTarget(u, ordered && cands.includes(ordered) ? [ordered] : cands, tp.range)
      // 潜水艦は潜航中のみ雷撃する（浮上中は自重）
      if (t && (u.kind !== 'submarine' || u.submerged)) {
        u.torpCd = tp.reload
        u.lastFireAt = this.time
        if (u.kind === 'submarine') u.revealTimer = REVEAL_TIME
        const lead = leadPoint(u, t, tp.speed)
        const base = Math.atan2(lead.y - u.y, lead.x - u.x)
        for (let i = 0; i < tp.salvo; i++) {
          const spread = (i - (tp.salvo - 1) / 2) * 0.045
          const a = base + spread
          this.projectiles.push({
            id: this.nextId++,
            kind: 'torpedo',
            side: u.side,
            x: u.x + Math.cos(u.angle) * 10,
            y: u.y + Math.sin(u.angle) * 10,
            vx: Math.cos(a) * tp.speed,
            vy: Math.sin(a) * tp.speed,
            life: tp.range / tp.speed,
            damage: tp.damage,
            targetId: t.id,
            shooterId: u.id,
          })
        }
        u.combat.shots++
        this.logEngage(u, t, 'torpedo', { shots: tp.salvo })
      }
    }

    // --- 爆雷。探知できている潜水艦にだけ有効
    if (spec.depthCharge && u.dcCd <= 0) {
      const dc = spec.depthCharge
      const subs = surface.filter((e) => e.kind === 'submarine')
      const t = pickTarget(u, subs, dc.range)
      if (t) {
        u.dcCd = dc.reload
        const dmg = dc.damage * (0.7 + Math.random() * 0.6)
        u.combat.shots++
        u.combat.hits++
        this.logEngage(u, t, 'depthcharge', {
          shots: 1,
          resolved: 1,
          hits: 1,
          damage: dmg,
          zone: pickHitZone('depthcharge', t.kind),
        })
        this.damage(t, dmg, u, 'depthcharge')
        this.effects.push({ kind: 'blast', x: t.x + (Math.random() - 0.5) * 40, y: t.y + (Math.random() - 0.5) * 40, t: 0, life: 0.5, size: 26, side: u.side })
      }
    }

    // --- 対空砲火
    if (spec.aaRange > 0 && air.length > 0) {
      for (const a of air) {
        const d = dist(u, a)
        if (d > spec.aaRange) continue
        const dmg = spec.aaPower * dt * (1 - (d / spec.aaRange) * 0.5) * 24
        this.damage(a, dmg, u, 'aa')
        if (Math.random() < dt * 3) {
          this.effects.push({ kind: 'splash', x: a.x + (Math.random() - 0.5) * 40, y: a.y + (Math.random() - 0.5) * 40, t: 0, life: 0.35, size: 6, side: u.side })
        }
      }
    }
  }

  // -------- 航空機

  private updatePlane(u: Unit, dt: number) {
    const spec = PLANE_SPECS[u.kind as PlaneClass]
    u.attackCd = Math.max(0, u.attackCd - dt)
    u.fuel -= dt

    const home = u.homeId != null ? this.getUnit(u.homeId) : null
    // 燃料切れ間近なら自動帰投
    if (u.order.type !== 'rtb' && home && u.fuel < spec.fuel * RTB_FUEL_RATIO) {
      u.order = { type: 'rtb', homeId: home.id }
      if (u.side === 'blue') this.log(`${spec.label}編隊は残燃料が規定を下回り、帰投に移った。`, 'warn')
    }
    if (u.fuel <= 0) {
      u.alive = false
      this.score[u.side].lostPlanes += u.count
      if (u.side === 'blue') this.log(`${spec.label}編隊が燃料切れで未帰還となった（${u.count}機）。`, 'kill')
      return
    }

    const ag = u.airGroupId != null ? this.airGroups.find((g) => g.id === u.airGroupId) : null

    let goal: Vec2 | null = null
    const o = u.order
    if (o.type === 'rtb') {
      if (!home) {
        // 母艦喪失。他の空母を探す
        const alt = this.units.find((x) => x.alive && x.side === u.side && x.kind === 'carrier')
        if (alt) {
          u.homeId = alt.id
          u.order = { type: 'rtb', homeId: alt.id }
        } else {
          goal = null
        }
      } else {
        goal = { x: home.x, y: home.y }
        if (dist(u, home) < 55) {
          this.land(u, home)
          return
        }
      }
    } else if (o.type === 'strike') {
      // 部隊行動中は自分の隊形スロットを目指す
      goal = ag ? this.airSlotGoal(u, ag, o.to) : o.to
      if (dist(u, goal) < 120) {
        // 到達したら現場で哨戒に移行して交戦
        u.order = { type: 'patrol', center: { ...goal }, radius: u.kind === 'patrol' ? 460 : 260, phase: 0 }
      }
    } else if (o.type === 'attack') {
      const t = this.getUnit(o.targetId)
      if (!t) u.order = { type: 'patrol', center: { x: u.x, y: u.y }, radius: 260, phase: 0 }
      else goal = { x: t.x, y: t.y }
    } else if (o.type === 'patrol') {
      o.phase += (dt * spec.speed) / Math.max(120, o.radius)
      goal = { x: o.center.x + Math.cos(o.phase) * o.radius, y: o.center.y + Math.sin(o.phase) * o.radius }
    } else if (o.type === 'move') {
      goal = ag ? this.airSlotGoal(u, ag, o.to) : o.to
    }

    // 交戦目標があれば優先して向かう
    const engage = this.planePickTarget(u, spec, ag)
    if (engage && (o.type === 'patrol' || o.type === 'attack' || o.type === 'strike')) {
      goal = { x: engage.x, y: engage.y }
    }

    if (goal) {
      const want = Math.atan2(goal.y - u.y, goal.x - u.x)
      u.angle += clamp(angleDiff(u.angle, want), -spec.turnRate * dt, spec.turnRate * dt)
    }
    u.speed = spec.speed * (0.75 + 0.25 * u.count / spec.squadron)
    // 部隊行動中は隊列を崩さないよう最鈍機に合わせる（遅れていれば増速して追いつく）
    if (ag && ag.cruise > 0 && !engage && o.type !== 'rtb') {
      const c = this.airGroupCenter(ag)
      const lag = clamp(dist(u, c) / 500, 0, 1)
      u.speed = Math.min(u.speed, ag.cruise * (0.85 + 0.35 * lag))
    }
    u.x = clamp(u.x + Math.cos(u.angle) * u.speed * dt, 10, MAP_W - 10)
    u.y = clamp(u.y + Math.sin(u.angle) * u.speed * dt, 10, MAP_H - 10)

    // --- 攻撃
    if (engage && u.attackCd <= 0 && dist(u, engage) <= spec.attackRange) {
      if (isPlaneClass(engage.kind)) {
        // 空戦は継続ダメージ
        const dmg = spec.airAttack * u.count * 0.5
        this.logEngage(u, engage, 'airattack', { damage: dmg })
        this.damage(engage, dmg, u, 'airattack')
        u.attackCd = 0.5
        u.lastFireAt = this.time
        this.effects.push({ kind: 'tracer', x: u.x, y: u.y, x2: engage.x, y2: engage.y, t: 0, life: 0.12, size: 1, side: u.side })
      } else {
        u.attackCd = spec.reload
        u.lastFireAt = this.time
        const dmg = spec.antiShip * u.count * (0.7 + Math.random() * 0.6)
        this.projectiles.push({
          id: this.nextId++,
          kind: 'bomb',
          side: u.side,
          x: u.x,
          y: u.y,
          vx: 0,
          vy: 0,
          life: 0.9,
          damage: dmg,
          targetId: engage.id,
          shooterId: u.id,
        })
        u.combat.shots++
        this.logEngage(u, engage, planeWeapon(u.kind as PlaneClass), { shots: 1 })
      }
    }
  }

  /** 航空部隊の隊形スロットを考慮した実際の移動先 */
  private airSlotGoal(u: Unit, ag: AirGroup, dest: Vec2): Vec2 {
    const c = Math.cos(ag.heading)
    const s = Math.sin(ag.heading)
    return { x: dest.x + u.slot.x * c - u.slot.y * s, y: dest.y + u.slot.x * s + u.slot.y * c }
  }

  private planePickTarget(u: Unit, spec: PlaneSpec, ag: AirGroup | null = null): Unit | null {
    const enemies = this.visibleEnemies(u.side)
    if (enemies.length === 0) return null
    const searchR = spec.radar * 1.2
    if (u.kind === 'fighter') {
      let air = enemies.filter((e) => isPlaneClass(e.kind))
      if (ag) {
        // 直掩機は隊を置き去りにしてまで追わない
        const c = this.airGroupCenter(ag)
        air = air.filter((e) => dist(c, e) <= ESCORT_LEASH)
      }
      return pickTarget(u, air, searchR) ?? pickTarget(u, enemies.filter((e) => isShipClass(e.kind) && !(e.kind === 'submarine' && e.submerged)), spec.attackRange * 2)
    }
    if (u.kind === 'bomber') {
      const ships = enemies.filter((e) => isShipClass(e.kind) && !(e.kind === 'submarine' && e.submerged))
      // 空母 > 戦艦 > その他 の優先度
      const pri = (k: UnitKind) => (k === 'carrier' ? 0 : k === 'battleship' ? 1 : 2)
      const inRange = ships.filter((e) => dist(u, e) < searchR)
      inRange.sort((a, b) => pri(a.kind) - pri(b.kind) || dist(u, a) - dist(u, b))
      return inRange[0] ?? null
    }
    // 哨戒機は潜水艦狩り。それ以外は索敵に徹する
    const subs = enemies.filter((e) => e.kind === 'submarine')
    return pickTarget(u, subs, searchR * 0.5)
  }

  // -------- 投射体

  private updateProjectiles(dt: number) {
    for (const p of this.projectiles) {
      if (p.life <= 0) continue
      p.life -= dt
      if (p.kind === 'bomb') {
        if (p.life <= 0) {
          const t = this.getUnit(p.targetId!)
          const shooter = this.getUnit(p.shooterId) ?? null
          const w = shooter && isPlaneClass(shooter.kind) ? planeWeapon(shooter.kind as PlaneClass) : 'bomb'
          if (t) {
            // 対空砲火の激しさは無視、単純な命中判定
            if (Math.random() < 0.72) {
              if (shooter) {
                shooter.combat.hits++
                this.logEngage(shooter, t, w, {
                  resolved: 1,
                  hits: 1,
                  damage: p.damage,
                  zone: pickHitZone(w, t.kind),
                })
              }
              this.damage(t, p.damage, shooter, w)
              this.effects.push({ kind: 'blast', x: t.x, y: t.y, t: 0, life: 0.6, size: 46, side: p.side })
            } else {
              if (shooter) this.logEngage(shooter, t, w, { resolved: 1 })
              this.effects.push({ kind: 'splash', x: t.x + (Math.random() - 0.5) * 70, y: t.y + (Math.random() - 0.5) * 70, t: 0, life: 0.5, size: 16, side: p.side })
            }
          }
        }
        continue
      }
      p.x += p.vx * dt
      p.y += p.vy * dt

      if (p.kind === 'shell') {
        if (p.life <= 0) {
          const t = this.getUnit(p.targetId!)
          const shooter = this.getUnit(p.shooterId)
          if (t && shooter && isShipClass(shooter.kind)) {
            const spec = unitShipSpec(shooter)
            const d = dist(shooter, t)
            const sizeMod = clamp(unitShipSpec(t).length / 72, 0.6, 1.5)
            const speedMod = 1 - clamp(t.speed / 40, 0, 1) * 0.28
            const hitP = clamp(spec.gunAccuracy * (1 - d / (spec.gunRange * 1.25)) * sizeMod * speedMod, 0.03, 0.92)
            if (Math.random() < hitP) {
              shooter.combat.hits++
              this.logEngage(shooter, t, 'gun', {
                resolved: 1,
                hits: 1,
                damage: p.damage,
                zone: pickHitZone('gun', t.kind),
              })
              this.damage(t, p.damage, shooter, 'gun')
              this.effects.push({ kind: 'blast', x: t.x, y: t.y, t: 0, life: 0.45, size: 28, side: p.side })
            } else {
              this.logEngage(shooter, t, 'gun', { resolved: 1 })
              this.effects.push({ kind: 'splash', x: p.x, y: p.y, t: 0, life: 0.5, size: 12, side: p.side })
            }
          }
        }
        continue
      }

      // torpedo: 進路上の敵艦に接触判定
      let struck = false
      for (const t of this.units) {
        if (!t.alive || t.side === p.side || !isShipClass(t.kind)) continue
        const r = unitShipSpec(t).length * 0.42
        if (dist(p, t) <= r) {
          const shooter = this.getUnit(p.shooterId) ?? null
          if (shooter) {
            shooter.combat.hits++
            this.logEngage(shooter, t, 'torpedo', {
              resolved: 1,
              hits: 1,
              damage: p.damage,
              zone: pickHitZone('torpedo', t.kind),
            })
          }
          this.damage(t, p.damage, shooter, 'torpedo')
          this.effects.push({ kind: 'blast', x: p.x, y: p.y, t: 0, life: 0.8, size: 54, side: p.side })
          p.life = 0
          struck = true
          break
        }
      }
      // 走り切って外れた魚雷も「命中なし」として報告に反映する
      if (!struck && p.life <= 0) {
        const shooter = this.getUnit(p.shooterId)
        const t = p.targetId != null ? this.getUnit(p.targetId) : null
        if (shooter && t) this.logEngage(shooter, t, 'torpedo', { resolved: 1 })
      }
    }
    this.projectiles = this.projectiles.filter((p) => p.life > 0)
  }

  private updateEffects(dt: number) {
    for (const e of this.effects) e.t += dt
    this.effects = this.effects.filter((e) => e.t < e.life)
  }

  private updateTaskForces() {
    for (const tf of this.taskForces) {
      tf.memberIds = tf.memberIds.filter((id) => !!this.getUnit(id))
    }
    const dead = this.taskForces.filter((tf) => tf.memberIds.length === 0)
    for (const tf of dead) {
      if (tf.side === 'blue') this.log(`${tf.name}は全艦を失い、壊滅した。`, 'kill')
    }
    this.taskForces = this.taskForces.filter((tf) => tf.memberIds.length > 0)
  }

  // -------- ダメージ

  damage(target: Unit, amount: number, from: Unit | null, weapon: Weapon | null = null) {
    if (!target.alive) return
    const before = damageStateOf(target.hp, target.maxHp)
    target.hp -= amount

    // --- 戦果・被害の集計。対空砲火と空戦は毎フレーム入るので被弾「回数」には数えない
    target.combat.suffered += amount
    if (weapon && weapon !== 'aa' && weapon !== 'airattack') target.combat.taken++
    if (from) from.combat.dealt += amount

    if (isPlaneClass(target.kind)) {
      const per = PLANE_SPECS[target.kind as PlaneClass].hp
      const newCount = Math.max(0, Math.ceil(target.hp / per))
      if (newCount < target.count) {
        const lost = target.count - newCount
        target.count = newCount
        if (from) from.combat.downed += lost
        this.score[target.side].lostPlanes += lost
        if (from) this.score[from.side].downed += lost
        if (from && weapon) {
          this.logEngage(from, target, weapon, { downed: lost, remain: newCount })
        } else if (target.side === 'blue') {
          this.log(`${PLANE_SPECS[target.kind as PlaneClass].label}編隊が${lost}機を失った（残り${newCount}機）。`, 'warn')
        }
      }
    }

    // --- 損傷段階の変化を報告する（艦艇のみ。性能には影響しない表示上の区分）
    if (target.hp > 0 && isShipClass(target.kind)) {
      const after = damageStateOf(target.hp, target.maxHp)
      if (after !== before) this.logDamageState(target, after)
    }

    if (target.hp <= 0) {
      target.alive = false
      target.hp = 0
      const isShip = isShipClass(target.kind)
      if (isShip) {
        this.effects.push({ kind: 'blast', x: target.x, y: target.y, t: 0, life: 1.4, size: 110, side: target.side })
        // 機体の損失は上の被撃墜処理で数えているので、ここは艦艇だけ
        this.score[target.side].lostShips++
        if (from) {
          from.combat.sunk++
          this.score[from.side].sunk++
        }
      }
      // 仕留めた交戦報告が生きていれば、その文の末尾に「撃沈。」を書き足して終わる
      if (this.markEngageSunk(from, target, weapon)) {
        this.onSunk(target)
        return
      }
      if (target.side === 'blue' || this.detected.blue.has(target.id) || isShip) {
        const ref = this.logRef(target)
        // 攻撃者が判らない（撃った側が先に沈んだ、燃料切れ等）ときの独立した報告
        const head = isShip
          ? target.side === 'blue'
            ? `${ref.label}が轟沈した。`
            : `${ref.label}を撃沈した。`
          : target.side === 'blue'
            ? `${ref.label}が全滅した。`
            : `${ref.label}を全機撃墜した。`
        this.pushLog({
          id: 0,
          t: this.time,
          text: head,
          level: 'kill',
          event: isShip ? 'sink' : 'shootdown',
          cat: 'damage',
          actor: from ? this.logRef(from) : undefined,
          target: ref,
          weapon: weapon ?? undefined,
          sunk: true,
        })
      }
      this.onSunk(target)
    }
  }

  /** 沈んだ／全滅したユニットの後始末 */
  private onSunk(target: Unit) {
    if (target.taskForceId != null) this.removeFromTaskForce(target.id)
    if (target.airGroupId != null) this.removeFromAirGroup(target.id)
    // 撃沈された空母の艦載機は帰るところを失う
    if (target.kind === 'carrier') {
      for (const u of this.units) if (u.alive && u.homeId === target.id) u.homeId = null
      // 甲板で待機していた航空隊は母艦もろとも失われる
      const lost = this.airWings.filter((w) => w.homeId === target.id)
      this.airWings = this.airWings.filter((w) => w.homeId !== target.id)
      for (const w of lost) {
        if (w.side === 'blue') this.log(`${w.name}が母艦とともに失われた（${this.wingTotal(w)}機）。`, 'kill')
      }
    }
  }

  private cleanup() {
    if (this.units.length > 400) this.units = this.units.filter((u) => u.alive)
  }

  private checkVictory() {
    const blueShips = this.units.filter((u) => u.alive && u.side === 'blue' && isShipClass(u.kind)).length
    const redShips = this.units.filter((u) => u.alive && u.side === 'red' && isShipClass(u.kind)).length
    if (blueShips === 0) this.gameOver = { winner: 'red' }
    else if (redShips === 0) this.gameOver = { winner: 'blue' }
    if (this.gameOver) {
      this.log(
        this.gameOver.winner === 'blue'
          ? '敵艦隊を全滅させた。作戦は成功した。'
          : '我が艦隊は全滅した。作戦は失敗した。',
        'kill',
      )
    }
  }

  /** 敵の数は「探知できている分」だけを返す（索敵しないと見えない） */
  stats(): WorldStats {
    const f = (side: Side, ship: boolean) =>
      this.units.filter(
        (u) =>
          u.alive &&
          u.side === side &&
          (ship ? isShipClass(u.kind) : isPlaneClass(u.kind)) &&
          (side === 'blue' || this.detected.blue.has(u.id)),
      ).length
    return { blueShips: f('blue', true), redShips: f('red', true), bluePlanes: f('blue', false), redPlanes: f('red', false) }
  }
}

function pickTarget(from: Unit, list: Unit[], range: number): Unit | null {
  let best: Unit | null = null
  let bd = Infinity
  for (const u of list) {
    const d = dist(from, u)
    if (d <= range && d < bd) {
      bd = d
      best = u
    }
  }
  return best
}

/** 弾着まで動く目標の未来位置（簡易偏差射撃） */
function leadPoint(from: Unit, target: Unit, projSpeed: number): Vec2 {
  const d = dist(from, target)
  const t = d / projSpeed
  return { x: target.x + Math.cos(target.angle) * target.speed * t, y: target.y + Math.sin(target.angle) * target.speed * t }
}
