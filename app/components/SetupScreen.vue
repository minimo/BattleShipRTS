<script setup lang="ts">
import { computed, ref } from 'vue'
import { useGame } from '~/composables/useGame'
import {
  START_POINTS,
  airCost,
  hangarOf,
  shipCost,
  wingSquadrons,
  wingSummary,
  wingTotal,
} from '~/game/plan'
import { ALL_PLANE_CLASSES, ALL_SHIP_CLASSES, PLANE_SPECS, SHIP_SPECS } from '~/game/specs'
import { PLANE_COST, SHIP_TYPES_BY_CLASS, initialHangar, resolveShipType } from '~/game/shiptypes'
import type { PlaneClass, ShipClass, ShipTypeSpec } from '~/game/types'
import type { PlannedForce, PlannedShip } from '~/game/plan'

const game = useGame()

const tab = ref<'fleet' | 'air'>('fleet')
const catalogClass = ref<ShipClass>('carrier')

const catalog = computed(() => SHIP_TYPES_BY_CLASS[catalogClass.value])

const forces = computed(() => game.plan.value.forces)
const activeForce = computed(() => forces.value.find((f) => f.uid === game.activeForceUid.value) ?? null)

/** 使用ポイントのゲージ */
const usedPct = computed(() => Math.min(100, (game.pointsUsed.value / START_POINTS) * 100))

function classLabel(k: ShipClass) {
  return SHIP_SPECS[k].label
}

function forceCost(f: PlannedForce) {
  return f.ships.reduce((s, sh) => s + shipCost(sh), 0)
}

function spec(sh: PlannedShip): ShipTypeSpec {
  return resolveShipType(sh.type)
}

/** 表示用の速力（ノット風） */
function knots(t: ShipTypeSpec) {
  return Math.round(t.speed * 1.35)
}

function canAfford(t: ShipTypeSpec) {
  return t.cost <= game.pointsLeft.value
}

function deploy(t: ShipTypeSpec) {
  game.addShip(t.id)
}

/** 初期搭載（無償分） */
function baseAir(sh: { uid: number }, k: PlaneClass) {
  const ship = findShip(sh.uid)
  return ship ? initialHangar(resolveShipType(ship.type))[k] : 0
}

function findShip(uid: number): PlannedShip | null {
  for (const f of game.plan.value.forces) {
    const s = f.ships.find((x) => x.uid === uid)
    if (s) return s
  }
  return null
}

function totalAir(uid: number, k: PlaneClass) {
  const ship = findShip(uid)
  return ship ? hangarOf(ship)[k] : 0
}

function extraCost(uid: number) {
  const ship = findShip(uid)
  return ship ? airCost(ship) : 0
}

const carriers = computed(() => game.planCarrierList.value)
const totalPlanes = computed(() => carriers.value.reduce((s, c) => s + c.total, 0))

// ---------------------------------------------------------------- 航空隊の編成

/** 航空隊を組む対象の空母 */
const activeCarrierUid = ref<number | null>(null)
const activeCarrier = computed(
  () => carriers.value.find((c) => c.uid === activeCarrierUid.value) ?? carriers.value[0] ?? null,
)

/** いま組み立て中の航空隊の中身 */
const picked = ref<Record<PlaneClass, number>>({ fighter: 0, patrol: 0, bomber: 0 })

/** 簡易編成のひな型（出撃後の航空隊編成ダイアログと同じ考え方） */
const PRESETS: { label: string; note: string; planes: Partial<Record<PlaneClass, number>> }[] = [
  { label: '制空隊', note: '戦闘機6', planes: { fighter: 6 } },
  { label: '索敵隊', note: '哨戒機2 + 戦闘機2', planes: { patrol: 2, fighter: 2 } },
  { label: '攻撃隊', note: '爆撃機6 + 戦闘機6', planes: { bomber: 6, fighter: 6 } },
  { label: '大攻撃隊', note: '爆撃機12 + 戦闘機6', planes: { bomber: 12, fighter: 6 } },
]

function freeAir(k: PlaneClass) {
  return activeCarrier.value ? activeCarrier.value.free[k] : 0
}

function selectCarrier(uid: number) {
  activeCarrierUid.value = uid
  clearPick()
}

function clearPick() {
  picked.value = { fighter: 0, patrol: 0, bomber: 0 }
}

function pickAdd(k: PlaneClass, d: number) {
  picked.value[k] = Math.min(freeAir(k), Math.max(0, picked.value[k] + d))
}

function applyPreset(p: Partial<Record<PlaneClass, number>>) {
  for (const k of ALL_PLANE_CLASSES) picked.value[k] = Math.min(freeAir(k), p[k] ?? 0)
}

/** 残っている機体をすべて積む */
function pickAll() {
  for (const k of ALL_PLANE_CLASSES) picked.value[k] = freeAir(k)
}

const pickTotal = computed(() => ALL_PLANE_CLASSES.reduce((s, k) => s + picked.value[k], 0))
const pickSquadrons = computed(() =>
  ALL_PLANE_CLASSES.reduce((s, k) => s + Math.ceil(picked.value[k] / PLANE_SPECS[k].squadron), 0),
)
/** 在庫が尽きた機種しか残っていないか（ひな型の可否判定に使う） */
function presetUsable(p: Partial<Record<PlaneClass, number>>) {
  return ALL_PLANE_CLASSES.some((k) => (p[k] ?? 0) > 0 && freeAir(k) > 0)
}

function formWing() {
  const cv = activeCarrier.value
  if (!cv || pickTotal.value <= 0) return
  game.formPlanWing(cv.uid, picked.value)
  clearPick()
}
</script>

<template>
  <div class="setup">
    <div class="crt-scanlines" />
    <div class="crt-vignette" />
    <div class="crt-flicker" />

    <div class="inner">
      <!-- ===== ヘッダ ===== -->
      <header class="hd">
        <div>
          <p class="hd-main">OPERATION SETUP</p>
          <p class="hd-sub">出撃前 編成 — 配備ポイントを割り振り、艦隊を編成せよ</p>
        </div>
        <div class="pts">
          <div class="pts-row">
            <span class="pts-lbl">残ポイント</span>
            <span class="pts-val" :class="{ over: game.pointsLeft.value < 0, low: game.pointsLeft.value < 50 }">
              {{ game.pointsLeft.value }}
            </span>
            <span class="pts-total">/ {{ START_POINTS }}</span>
          </div>
          <div class="gauge">
            <div class="gauge-fill" :class="{ over: game.pointsLeft.value < 0 }" :style="{ width: usedPct + '%' }" />
          </div>
          <p class="pts-note">使用 {{ game.pointsUsed.value }} pt / 艦 {{ forces.reduce((s, f) => s + f.ships.length, 0) }}隻 / 艦載機 {{ totalPlanes }}機</p>
        </div>
      </header>

      <!-- ===== タブ ===== -->
      <nav class="tabs">
        <button :class="{ on: tab === 'fleet' }" @click="tab = 'fleet'">① 機動部隊の編成</button>
        <button :class="{ on: tab === 'air' }" @click="tab = 'air'">
          ② 航空部隊の編成
          <span class="dim">{{ carriers.length }}空母</span>
        </button>
      </nav>

      <!-- ===== 機動部隊タブ ===== -->
      <div v-if="tab === 'fleet'" class="cols">
        <!-- カタログ -->
        <section class="col catalog">
          <h2>艦種カタログ</h2>
          <div class="class-tabs">
            <button
              v-for="k in ALL_SHIP_CLASSES"
              :key="k"
              :class="{ on: catalogClass === k }"
              @click="catalogClass = k"
            >
              {{ classLabel(k) }}
            </button>
          </div>

          <ul class="cards">
            <li v-for="t in catalog" :key="t.id" :class="{ poor: !canAfford(t) }">
              <div class="card-hd">
                <span class="code">{{ t.code }}</span>
                <span class="cname">{{ t.label }}</span>
                <span class="tname dim">{{ t.typeName }}</span>
                <span class="cost">{{ t.cost }} pt</span>
              </div>
              <p class="note">{{ t.note }}</p>
              <div class="stats">
                <span>耐久 {{ t.hp }}</span>
                <span>速力 {{ knots(t) }}kt</span>
                <span v-if="t.gunRange > 0">主砲 {{ t.gunRange }}/{{ t.gunDamage }}</span>
                <span v-if="t.torpedo">雷装 {{ t.torpedo.range }}/{{ t.torpedo.salvo }}射線</span>
                <span v-if="t.aaRange > 0">対空 {{ t.aaRange }}/{{ t.aaPower.toFixed(2) }}</span>
                <span v-if="t.depthCharge">爆雷 {{ t.depthCharge.damage }}</span>
                <span>電探 {{ t.radar }}</span>
                <span>聴音 {{ t.sonar }}</span>
                <span v-if="t.hangar">搭載 {{ t.hangar }}機</span>
              </div>
              <div v-if="t.initialAir" class="initair">
                初期搭載
                <span v-for="k in ALL_PLANE_CLASSES" :key="k">
                  {{ PLANE_SPECS[k].code }}{{ t.initialAir[k] }}
                </span>
                <span class="dim">（無償）</span>
              </div>
              <div class="card-ft">
                <span class="dim">→ {{ activeForce ? activeForce.name : '部隊なし' }}</span>
                <button class="hilite" :disabled="!canAfford(t) || !activeForce" @click="deploy(t)">配備</button>
              </div>
            </li>
          </ul>
        </section>

        <!-- 編成 -->
        <section class="col fleet">
          <h2>我が艦隊 <span class="dim">クリックで配備先を切り替え</span></h2>

          <p v-if="!forces.length" class="empty">部隊がありません。下のボタンで編成を追加してください。</p>

          <ul class="forces">
            <li
              v-for="f in forces"
              :key="f.uid"
              :class="{ active: f.uid === game.activeForceUid.value, sub: f.type === 'sub' }"
              @click="game.activeForceUid.value = f.uid"
            >
              <div class="f-hd">
                <span class="badge">{{ f.type === 'sub' ? '潜水' : '水上' }}</span>
                <input
                  class="f-name"
                  :value="f.name"
                  maxlength="16"
                  @click.stop
                  @input="game.renameForce(f.uid, ($event.target as HTMLInputElement).value)"
                >
                <span class="dim">{{ f.ships.length }}隻</span>
                <span class="cost">{{ forceCost(f) }} pt</span>
                <button class="x" title="部隊を削除" @click.stop="game.removeForce(f.uid)">✕</button>
              </div>

              <p v-if="!f.ships.length" class="empty sm">
                この部隊は空です。左のカタログから配備してください。
              </p>

              <ul class="members">
                <li v-for="sh in f.ships" :key="sh.uid">
                  <span class="code sm">{{ spec(sh).code }}</span>
                  <span class="grow">
                    {{ spec(sh).label }}
                    <span class="dim">{{ spec(sh).typeName }}</span>
                  </span>
                  <span v-if="spec(sh).hangar" class="dim air">
                    艦載 {{ ALL_PLANE_CLASSES.reduce((s, k) => s + totalAir(sh.uid, k), 0) }}機
                  </span>
                  <span class="cost sm">{{ shipCost(sh) }}</span>
                  <button class="x" title="除去" @click.stop="game.removeShip(sh.uid)">✕</button>
                </li>
              </ul>

              <p v-if="f.type === 'task' && f.ships.length === 1" class="warn sm">
                2隻以上で機動部隊（陣形）を組めます。
              </p>
            </li>
          </ul>

          <div class="acts">
            <button @click="game.addForce('task')">＋ 水上部隊</button>
            <button @click="game.addForce('sub')">＋ 潜水戦隊</button>
          </div>

          <p class="hint">
            水上部隊は陣形を組んで一括で行動します。潜水戦隊は各艦が潜航して単独で展開します。
          </p>
        </section>
      </div>

      <!-- ===== 航空部隊タブ ===== -->
      <div v-else class="cols">
        <!-- 空母の格納庫 -->
        <section class="col">
          <h2>空母の艦載機 <span class="dim">クリックで航空隊を組む母艦を選択</span></h2>

          <p v-if="!carriers.length" class="empty">
            空母が編成されていません。「① 機動部隊の編成」で空母を配備すると、ここで艦載機を積めます。
          </p>

          <ul v-else class="cvs">
            <li
              v-for="cv in carriers"
              :key="cv.uid"
              :class="{ active: activeCarrier && cv.uid === activeCarrier.uid }"
              @click="selectCarrier(cv.uid)"
            >
              <div class="cv-hd">
                <span class="code">{{ cv.spec.code }}</span>
                <span class="cname">{{ cv.spec.label }}</span>
                <span class="tname dim">{{ cv.spec.typeName }} / {{ cv.forceName }}</span>
                <span class="grow" />
                <span class="cap" :class="{ full: cv.total >= cv.capacity }">
                  搭載 {{ cv.total }} / {{ cv.capacity }}
                </span>
              </div>

              <div class="gauge slim">
                <div class="gauge-fill" :style="{ width: (cv.total / cv.capacity) * 100 + '%' }" />
              </div>

              <ul class="air-rows">
                <li v-for="k in ALL_PLANE_CLASSES" :key="k">
                  <span class="pname">{{ PLANE_SPECS[k].label }}</span>
                  <span class="pcost dim">{{ PLANE_COST[k] }} pt/機</span>
                  <span class="base dim">初期 {{ baseAir(cv, k) }}</span>
                  <span class="stepper">
                    <button
                      :disabled="cv.extraAir[k] <= 0 || cv.free[k] <= 0"
                      title="航空隊に割り当て済みの機体は降ろせません"
                      @click.stop="game.addPlane(cv.uid, k, -1)"
                    >
                      −
                    </button>
                    <span class="num" :class="{ zero: cv.extraAir[k] === 0 }">+{{ cv.extraAir[k] }}</span>
                    <button
                      :disabled="cv.total >= cv.capacity || PLANE_COST[k] > game.pointsLeft.value"
                      @click.stop="game.addPlane(cv.uid, k, 1)"
                    >
                      ＋
                    </button>
                  </span>
                  <span class="total">計 {{ totalAir(cv.uid, k) }}機 <span class="dim">(未編成 {{ cv.free[k] }})</span></span>
                  <button
                    class="max"
                    :disabled="cv.total >= cv.capacity || PLANE_COST[k] > game.pointsLeft.value"
                    @click.stop="game.fillHangar(cv.uid, k)"
                  >
                    最大
                  </button>
                </li>
              </ul>

              <p class="cv-ft dim">
                追加分 {{ extraCost(cv.uid) }} pt ／ 空き {{ cv.capacity - cv.total }} 機分 ／ 航空隊 {{ cv.wings.length }}隊
              </p>
            </li>
          </ul>
        </section>

        <!-- 航空隊の編成 -->
        <section class="col air-edit">
          <h2>
            航空隊の編成
            <span v-if="activeCarrier" class="dim">{{ activeCarrier.spec.label }} / {{ activeCarrier.forceName }}</span>
          </h2>

          <p v-if="!activeCarrier" class="empty">空母を配備すると、艦載機から航空隊を編成できます。</p>

          <template v-else>
            <h3>簡易編成</h3>
            <div class="presets">
              <button
                v-for="p in PRESETS"
                :key="p.label"
                :disabled="!presetUsable(p.planes)"
                @click="applyPreset(p.planes)"
              >
                <span class="p-label">{{ p.label }}</span>
                <span class="p-note">{{ p.note }}</span>
              </button>
            </div>

            <h3>機種と機数</h3>
            <ul class="air-rows pick">
              <li v-for="k in ALL_PLANE_CLASSES" :key="k">
                <span class="pname">{{ PLANE_SPECS[k].label }}</span>
                <span class="base dim">残 {{ freeAir(k) }}</span>
                <span class="stepper">
                  <button :disabled="picked[k] <= 0" @click="pickAdd(k, -1)">−</button>
                  <span class="num" :class="{ zero: picked[k] === 0 }">{{ picked[k] }}</span>
                  <button :disabled="picked[k] >= freeAir(k)" @click="pickAdd(k, 1)">＋</button>
                </span>
                <span class="total dim">{{ PLANE_SPECS[k].code }} 1編隊 {{ PLANE_SPECS[k].squadron }}機</span>
              </li>
            </ul>

            <div class="sum">
              <span>計 <b>{{ pickTotal }}</b> 機</span>
              <span class="dim">出撃時 {{ pickSquadrons }} 編隊</span>
              <button class="link" @click="pickAll()">残り全部</button>
              <button class="link" :disabled="pickTotal === 0" @click="clearPick()">クリア</button>
            </div>

            <div class="acts">
              <button class="hilite" :disabled="pickTotal === 0" @click="formWing()">この編成で航空隊を作る</button>
            </div>

            <h3>編成済み航空隊 <span class="dim">[{{ activeCarrier.wings.length }}]</span></h3>
            <p v-if="!activeCarrier.wings.length" class="empty sm">
              まだありません。作戦開始後に「航空隊編成」から組むこともできます。
            </p>
            <ul class="wings">
              <li v-for="wg in activeCarrier.wings" :key="wg.uid">
                <div class="f-hd">
                  <span class="badge">航空</span>
                  <input
                    class="f-name"
                    :value="wg.name"
                    maxlength="16"
                    @input="game.renamePlanWing(activeCarrier!.uid, wg.uid, ($event.target as HTMLInputElement).value)"
                  >
                  <span class="dim">{{ wingTotal(wg) }}機</span>
                  <button class="x" title="編成を解く" @click="game.removePlanWing(activeCarrier!.uid, wg.uid)">✕</button>
                </div>
                <p class="w-meta dim">
                  {{ wingSummary(wg) }} ／ 出撃時 {{ wingSquadrons(wg) }} 編隊
                </p>
              </li>
            </ul>

            <p class="hint">
              編成した航空隊は母艦の甲板で待機した状態で作戦を始めます。作戦中は右パネルの「出撃」で、
              直掩・攻撃をひとまとめにした航空部隊としてそのまま発艦できます。
            </p>
          </template>
        </section>
      </div>

      <!-- ===== フッタ ===== -->
      <footer class="ft">
        <button @click="game.autoFillPlan()">おまかせ編成</button>
        <button @click="game.resetPlan()">標準編成</button>
        <button class="warn" @click="game.clearPlan()">全解除</button>
        <span class="grow" />
        <span v-if="!game.canStart.value" class="warn sm">艦を1隻以上配備してください</span>
        <button class="start" :disabled="!game.canStart.value" @click="game.startOperation()">
          作戦開始 ▶
        </button>
      </footer>
    </div>
  </div>
</template>

<style scoped>
.setup {
  position: relative;
  height: 100vh;
  width: 100vw;
  overflow: hidden;
  background: radial-gradient(ellipse at 50% 40%, #04160d 0%, #020604 78%);
}

.inner {
  position: relative;
  z-index: 4;
  display: flex;
  flex-direction: column;
  height: 100%;
  max-width: 1400px;
  margin: 0 auto;
  padding: 14px 20px 12px;
  font-size: 14px;
  line-height: 1.5;
}

/* --- ヘッダ --- */
.hd {
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 20px;
  padding-bottom: 10px;
  border-bottom: 1px solid var(--green-faint);
}

.hd-main {
  margin: 0;
  font-size: 25.5px;
  letter-spacing: 6px;
  color: #b6ffd8;
}

.hd-sub {
  margin: 2px 0 0;
  font-size: 12px;
  letter-spacing: 2px;
  opacity: 0.45;
}

.pts {
  min-width: 260px;
}

.pts-row {
  display: flex;
  align-items: baseline;
  justify-content: flex-end;
  gap: 6px;
}

.pts-lbl {
  font-size: 11.5px;
  letter-spacing: 2px;
  opacity: 0.5;
}

.pts-val {
  font-size: 30px;
  letter-spacing: 2px;
  color: #b6ffd8;
}

.pts-val.low {
  color: var(--amber);
}

.pts-val.over {
  color: var(--danger);
}

.pts-total {
  opacity: 0.4;
}

.pts-note {
  margin: 2px 0 0;
  text-align: right;
  font-size: 11.5px;
  opacity: 0.45;
}

.gauge {
  height: 6px;
  border: 1px solid var(--green-faint);
  margin-top: 3px;
  overflow: hidden;
}

.gauge.slim {
  height: 4px;
  margin: 3px 0 6px;
}

.gauge-fill {
  height: 100%;
  background: rgba(77, 255, 155, 0.4);
  transition: width 0.18s linear;
}

.gauge-fill.over {
  background: rgba(255, 107, 77, 0.55);
}

/* --- タブ --- */
.tabs {
  display: flex;
  gap: 5px;
  margin: 10px 0 8px;
}

.tabs button {
  font-size: 14px;
  letter-spacing: 2px;
  padding: 5px 14px;
}

/* --- レイアウト --- */
.cols {
  display: grid;
  grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
  gap: 14px;
  flex: 1;
  min-height: 0;
}

.col {
  display: flex;
  flex-direction: column;
  min-height: 0;
  border: 1px solid rgba(43, 158, 99, 0.3);
  padding: 8px 10px;
}

h2 {
  margin: 0 0 7px;
  font-size: 11.5px;
  letter-spacing: 3px;
  color: var(--green-dim);
  font-weight: normal;
}

.dim {
  opacity: 0.5;
}

.warn {
  color: var(--amber);
}

.sm {
  font-size: 11.5px;
}

.grow {
  flex: 1;
  min-width: 0;
}

.empty {
  opacity: 0.42;
  font-size: 12.5px;
}

/* --- カタログ --- */
.class-tabs {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-bottom: 7px;
}

.cards {
  list-style: none;
  margin: 0;
  padding: 0 4px 0 0;
  overflow-y: auto;
  flex: 1;
}

.cards > li {
  border: 1px solid rgba(43, 158, 99, 0.28);
  padding: 6px 8px;
  margin-bottom: 6px;
}

.cards > li.poor {
  opacity: 0.45;
}

.card-hd {
  display: flex;
  align-items: baseline;
  gap: 7px;
}

.code {
  border: 1px solid var(--green-dim);
  padding: 0 5px;
  font-size: 12.5px;
  letter-spacing: 1px;
  flex: none;
}

.code.sm {
  font-size: 10.5px;
  padding: 0 3px;
  opacity: 0.8;
}

.cname {
  font-size: 15px;
  letter-spacing: 1.5px;
  color: #b6ffd8;
}

.tname {
  font-size: 12px;
}

.cost {
  margin-left: auto;
  color: var(--amber);
  letter-spacing: 1px;
}

.cost.sm {
  font-size: 12px;
  margin-left: 0;
}

.note {
  margin: 3px 0;
  font-size: 12px;
  opacity: 0.55;
}

.stats {
  display: flex;
  flex-wrap: wrap;
  gap: 2px 10px;
  font-size: 11.5px;
  opacity: 0.72;
}

.initair {
  margin-top: 3px;
  font-size: 11.5px;
  opacity: 0.6;
}

.initair span {
  margin-left: 6px;
}

.card-ft {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  margin-top: 5px;
}

/* --- 艦隊 --- */
.forces {
  list-style: none;
  margin: 0;
  padding: 0 4px 0 0;
  overflow-y: auto;
  flex: 1;
}

.forces > li {
  border: 1px solid rgba(43, 158, 99, 0.28);
  border-left: 3px solid transparent;
  padding: 6px 8px;
  margin-bottom: 7px;
  cursor: pointer;
}

.forces > li.active {
  border-left-color: var(--green);
  background: rgba(77, 255, 155, 0.06);
}

.forces > li.sub .badge {
  color: var(--amber);
  border-color: rgba(200, 255, 50, 0.4);
}

.f-hd {
  display: flex;
  align-items: center;
  gap: 7px;
}

.badge {
  border: 1px solid var(--green-dim);
  padding: 0 5px;
  font-size: 11px;
  letter-spacing: 1px;
}

.f-name {
  flex: 1;
  min-width: 0;
  background: transparent;
  border: none;
  border-bottom: 1px dashed rgba(43, 158, 99, 0.4);
  color: #b6ffd8;
  font-family: var(--mono);
  font-size: 15px;
  letter-spacing: 1.5px;
  padding: 1px 2px;
}

.f-name:focus {
  outline: none;
  border-bottom-color: var(--green);
}

.members {
  list-style: none;
  margin: 4px 0 0;
  padding: 0;
}

.members li {
  display: flex;
  align-items: center;
  gap: 7px;
  padding: 1px 0;
  font-size: 12.5px;
}

.members li:hover {
  background: rgba(77, 255, 155, 0.07);
}

.air {
  font-size: 11.5px;
}

button.x {
  border-color: transparent;
  opacity: 0.4;
  padding: 0 5px;
}

button.x:hover:not(:disabled) {
  opacity: 1;
  color: var(--danger);
}

.acts {
  display: flex;
  gap: 5px;
  margin-top: 8px;
}

.hint {
  margin: 6px 0 0;
  font-size: 11.5px;
  opacity: 0.38;
  line-height: 1.5;
}

/* --- 航空 --- */
.cvs {
  list-style: none;
  margin: 0;
  padding: 0 4px 0 0;
  overflow-y: auto;
  flex: 1;
}

.cvs > li {
  border: 1px solid rgba(43, 158, 99, 0.28);
  border-left: 3px solid transparent;
  padding: 7px 10px;
  margin-bottom: 8px;
  cursor: pointer;
}

.cvs > li.active {
  border-left-color: var(--green);
  background: rgba(77, 255, 155, 0.06);
}

/* 航空隊の組み立て側は縦に伸びるのでスクロールさせる */
.col.air-edit {
  overflow-y: auto;
}

.presets {
  display: grid;
  grid-template-columns: 1fr 1fr;
  gap: 5px;
}

.presets button {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 1px;
  padding: 5px 8px;
  text-align: left;
}

.p-label {
  font-size: 11.5px;
  letter-spacing: 1px;
}

.p-note {
  font-size: 9.5px;
  opacity: 0.55;
}

.sum {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 8px;
  padding-top: 6px;
  border-top: 1px dashed rgba(43, 158, 99, 0.35);
}

.sum b {
  font-size: 15px;
  color: #b6ffd8;
  font-weight: normal;
}

button.link {
  border-color: transparent;
  opacity: 0.55;
}

button.link:first-of-type {
  margin-left: auto;
}

.wings {
  list-style: none;
  margin: 4px 0 0;
  padding: 0;
}

.wings > li {
  border: 1px solid rgba(43, 158, 99, 0.28);
  padding: 5px 8px;
  margin-bottom: 6px;
}

.w-meta {
  margin: 1px 0 0;
  font-size: 10.5px;
}

.air-rows.pick .num {
  min-width: 26px;
}

.cv-hd {
  display: flex;
  align-items: baseline;
  gap: 7px;
}

.cap {
  letter-spacing: 1px;
}

.cap.full {
  color: var(--amber);
}

.air-rows {
  list-style: none;
  margin: 2px 0 0;
  padding: 0;
}

.air-rows li {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 2px 0;
}

.pname {
  width: 64px;
  flex: none;
}

.pcost {
  width: 56px;
  flex: none;
  font-size: 11.5px;
}

.base {
  width: 46px;
  flex: none;
  font-size: 11.5px;
}

.stepper {
  display: flex;
  align-items: center;
  gap: 4px;
}

.stepper button {
  width: 22px;
  padding: 2px 0;
  text-align: center;
}

.num {
  min-width: 30px;
  text-align: center;
  font-size: 15px;
  color: #b6ffd8;
}

.num.zero {
  opacity: 0.3;
}

.total {
  margin-left: auto;
  font-size: 12.5px;
}

.max {
  font-size: 11px;
  padding: 1px 6px;
}

.cv-ft {
  margin: 5px 0 0;
  font-size: 11.5px;
}

/* --- フッタ --- */
.ft {
  display: flex;
  align-items: center;
  gap: 6px;
  margin-top: 10px;
  padding-top: 9px;
  border-top: 1px solid var(--green-faint);
}

.start {
  font-size: 16px;
  letter-spacing: 4px;
  padding: 6px 22px;
  color: #04160d;
  background: var(--green-dim);
  border-color: var(--green);
}

.start:hover:not(:disabled) {
  background: var(--green);
}

button {
  background: transparent;
  border: 1px solid var(--green-faint);
  color: var(--green);
  font-family: var(--mono);
  font-size: 12px;
  letter-spacing: 1px;
  padding: 3px 8px;
  cursor: pointer;
  transition: background 0.12s, border-color 0.12s;
}

button:hover:not(:disabled) {
  background: rgba(77, 255, 155, 0.14);
  border-color: var(--green-dim);
}

button:disabled {
  opacity: 0.28;
  cursor: not-allowed;
}

button.on {
  background: rgba(77, 255, 155, 0.2);
  border-color: var(--green);
  color: #b6ffd8;
}

button.hilite {
  color: #b6ffd8;
  border-color: var(--green-dim);
}

button.warn {
  color: var(--amber);
  border-color: rgba(200, 255, 50, 0.35);
}

@media (max-width: 1000px) {
  .cols {
    grid-template-columns: 1fr;
    overflow-y: auto;
  }
}
</style>
