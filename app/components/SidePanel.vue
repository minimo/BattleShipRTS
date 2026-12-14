<script setup lang="ts">
import { computed, ref } from 'vue'
import { useGame } from '~/composables/useGame'
import { DAMAGE_LABEL, PLANE_SPECS, damageStateOf, isPlaneClass, isShipClass } from '~/game/specs'
import { shipType, unitShipSpec } from '~/game/shiptypes'
import type { PlaneClass, ShipClass } from '~/game/types'
import type { Mission, Roe } from '~/game/command'
import type { LogCategory, TfFormation, Unit } from '~/game/world'

const game = useGame()

// ---- 司令部
function onHqMission(id: string) {
  game.setDoctrine({ mission: id as Mission })
}
function onHqRoe(id: string) {
  game.setDoctrine({ roe: id as Roe })
}
/** 部隊プルダウン。'' は「全軍指令に従う」 */
function onForceMission(tfId: number, id: string) {
  game.setForceMission(tfId, id === '' ? null : (id as Mission))
}
function onAirMission(agId: number, id: string) {
  game.setAirMission(agId, id === '' ? null : (id as Mission))
}
/** いま地点指定モードで狙っている対象か */
function picking(kind: 'hq' | 'tf' | 'ag', id?: number) {
  const m = game.pickMode.value
  return !!m && m.kind === kind && (kind === 'hq' || (m as { id: number }).id === id)
}
function fmtPoint(p: { x: number; y: number } | null) {
  return p ? `${Math.round(p.x)},${Math.round(p.y)}` : '—'
}

const ALL_PLANES: PlaneClass[] = ['fighter', 'patrol', 'bomber']

/** 損傷段階（艦艇のみ。編隊は残機数で表す） */
function dmgState(u: Unit) {
  return isShipClass(u.kind) ? damageStateOf(u.hp, u.maxHp) : null
}
/** 健全なら空文字。リストの末尾に添える用 */
function dmgLabel(u: Unit) {
  const s = dmgState(u)
  return s && s !== 'intact' ? DAMAGE_LABEL[s] : ''
}

function kindLabel(u: Unit) {
  return isShipClass(u.kind) ? unitShipSpec(u).label : PLANE_SPECS[u.kind as PlaneClass].label
}
function kindCode(u: Unit) {
  return isShipClass(u.kind) ? unitShipSpec(u).code : PLANE_SPECS[u.kind as PlaneClass].code
}
function hpPct(u: Unit) {
  return Math.max(0, Math.round((u.hp / u.maxHp) * 100))
}
function orderLabel(u: Unit) {
  const o = u.order
  switch (o.type) {
    case 'idle':
      return '待機'
    case 'move':
      return `移動中（${Math.round(o.to.x)},${Math.round(o.to.y)}）`
    case 'attack': {
      const t = game.world().getUnit(o.targetId)
      return t ? `交戦中（敵${kindLabel(t)}）` : '交戦中'
    }
    case 'patrol':
      return '哨戒中'
    case 'strike':
      return '進出中'
    case 'rtb':
      return '帰投中'
  }
}
function knots(u: Unit) {
  // 表示用に world unit/s → ノット風の数値へ
  return Math.round(u.speed * 1.35)
}

const detail = computed<Unit | null>(() => game.selectedUnits.value[0] ?? null)
const detailSpec = computed(() => {
  const u = detail.value
  if (!u || !isShipClass(u.kind)) return null
  return unitShipSpec(u)
})
/** 「妙高型 重巡洋艦」のような艦型表示 */
const detailTypeName = computed(() => {
  const u = detail.value
  const t = u ? shipType(u.type) : null
  return t ? `${t.typeName} ${t.label}` : '—'
})
const detailPlaneSpec = computed(() => {
  const u = detail.value
  if (!u || !isPlaneClass(u.kind)) return null
  return PLANE_SPECS[u.kind as PlaneClass]
})

const selectedTaskForceId = computed(() => {
  const ids = new Set(game.selectedUnits.value.map((u) => u.taskForceId).filter((v) => v != null))
  return ids.size === 1 ? [...ids][0]! : null
})

/** 選択中の機動部隊（陣形ピッカーの現在値表示用） */
const selectedTf = computed(() => {
  const id = selectedTaskForceId.value
  return id == null ? null : (game.taskForces.value.find((t) => t.id === id) ?? null)
})

/** 陣形プルダウンの選択を反映する */
function onFormationSelect(tfId: number, id: string) {
  game.setFormation(tfId, id as TfFormation)
}

const selectedAirGroupId = computed(() => {
  const ids = new Set(game.selectedUnits.value.map((u) => u.airGroupId).filter((v) => v != null))
  return ids.size === 1 ? [...ids][0]! : null
})

const hasSub = computed(() => game.selectedUnits.value.some((u) => u.kind === 'submarine'))
const hasPlane = computed(() => game.selectedUnits.value.some((u) => isPlaneClass(u.kind)))
/** 選択が航空隊だけなら [G] は航空部隊の編成になる */
const airOnly = computed(() => {
  const sel = game.selectedUnits.value
  return sel.length > 0 && sel.every((u) => isPlaneClass(u.kind))
})

/** 作戦中に編成画面へ戻る。戦況を捨てることになるので一度確認する */
function backToSetup() {
  if (game.gameOver.value || window.confirm('編成画面に戻ります。現在の戦況は破棄されます。よろしいですか？')) {
    game.returnToSetup()
  }
}

function fmtTime(t: number) {
  const m = Math.floor(t / 60)
  const s = Math.floor(t % 60)
  return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
}

/** 選択中ユニットの戦果 */
const record = computed(() => {
  const u = detail.value
  if (!u) return null
  const c = u.combat
  const rate = c.shots > 0 ? Math.round((c.hits / c.shots) * 100) : null
  return { ...c, rate }
})

// ---- ログの絞り込み
const LOG_FILTERS: { key: LogCategory | 'all'; label: string }[] = [
  { key: 'all', label: '全て' },
  { key: 'combat', label: '戦闘' },
  { key: 'damage', label: '被害' },
  { key: 'scout', label: '索敵' },
  { key: 'order', label: '命令' },
]
const logFilter = ref<LogCategory | 'all'>('all')

const visibleLogs = computed(() => {
  const f = logFilter.value
  const list = f === 'all' ? game.logs.value : game.logs.value.filter((l) => l.cat === f)
  return list.slice(0, 80)
})
</script>

<template>
  <aside class="panel">
    <!-- ===== ヘッダ ===== -->
    <header class="hd">
      <div class="hd-title">
        <span class="hd-main">BattleShipRTS</span>
        <span class="hd-sub">NAVAL TACTICAL DISPLAY MK-IV</span>
      </div>
      <div class="hd-clock">T+{{ game.clock.value }}</div>
    </header>

    <!-- ===== 戦力表示 ===== -->
    <section class="sec force">
      <div class="force-row">
        <span class="lbl">OWN FORCE</span>
        <span class="val">艦 {{ game.stats.value.blueShips }} / 航空隊 {{ game.stats.value.bluePlanes }}</span>
      </div>
      <div class="force-row hostile">
        <span class="lbl">HOSTILE</span>
        <span class="val">探知 艦 {{ game.stats.value.redShips }} / 機 {{ game.stats.value.redPlanes }}</span>
      </div>
      <div class="force-row">
        <span class="lbl">SCORE</span>
        <span class="val">
          撃沈 {{ game.score.value.sunk }} 撃墜 {{ game.score.value.downed }}
          <span class="dim">/ 損失 艦 {{ game.score.value.lostShips }} 機 {{ game.score.value.lostPlanes }}</span>
        </span>
      </div>
      <div class="ctrl">
        <button :class="{ on: game.paused.value }" @click="game.paused.value = !game.paused.value">
          {{ game.paused.value ? '▶ 再開' : '❚❚ 停止' }}
        </button>
        <button v-for="s in [0.5, 1, 2, 4]" :key="s" :class="{ on: game.speed.value === s }" @click="game.speed.value = s">
          x{{ s }}
        </button>
        <button :class="{ on: game.showRanges.value }" @click="game.showRanges.value = !game.showRanges.value">射程</button>
        <button :class="{ on: game.persistence.value }" @click="game.persistence.value = !game.persistence.value">残光</button>
        <button title="編成画面に戻る（現在の戦況は破棄されます）" @click="backToSetup()">編成</button>
      </div>
    </section>

    <!-- ===== ログ =====
         戦況の把握に一番効くので、ヘッダ直下に固定して常に見えるようにしている -->
    <section class="sec log-sec">
      <h2>
        OPERATIONS LOG
        <span class="log-filter">
          <button
            v-for="f in LOG_FILTERS"
            :key="f.key"
            :class="{ on: logFilter === f.key }"
            @click="logFilter = f.key"
          >
            {{ f.label }}
          </button>
        </span>
      </h2>
      <ul class="log">
        <li v-for="l in visibleLogs" :key="l.id" :class="[l.level, l.state ?? '']">
          <span class="t">{{ fmtTime(l.t) }}</span> {{ l.text }}
        </li>
      </ul>
      <p v-if="!visibleLogs.length" class="empty">該当するログはありません。</p>
    </section>

    <!-- ===== 以下はスクロール領域 ===== -->
    <div class="scroll">
      <!-- ===== 司令部（全軍指令） ===== -->
      <section class="sec hq">
        <h2>FLEET COMMAND <span class="dim">司令部</span></h2>
        <div class="orders">
          <CrtSelect
            class="grow"
            heading="全軍指令"
            :options="game.hqMissionOptions"
            :model-value="game.doctrine.value.mission"
            @update:model-value="onHqMission"
          />
          <CrtSelect
            heading="交戦規定"
            :options="game.roeOptions"
            :model-value="game.doctrine.value.roe"
            @update:model-value="onHqRoe"
          />
        </div>
        <p class="hint">{{ game.doctrine.value.missionDesc }}</p>
        <div class="ag-meta">
          <span>作戦目標 {{ fmtPoint(game.doctrine.value.objective) }}</span>
          <span class="dim">全部隊がこの方針で自律行動する</span>
        </div>
        <div class="orders">
          <button :class="{ on: picking('hq') }" @click="picking('hq') ? game.cancelPick() : game.beginPick({ kind: 'hq' })">
            {{ picking('hq') ? '指定中…（ESCで中止）' : '作戦目標を指定' }}
          </button>
          <button v-if="game.doctrine.value.objective" @click="game.setDoctrine({ objective: null })">目標解除</button>
          <button
            :class="{ on: game.doctrine.value.retireDamaged }"
            title="大破した艦を戦列から外し、後方へ下げる"
            @click="game.setDoctrine({ retireDamaged: !game.doctrine.value.retireDamaged })"
          >
            大破艦の後退
          </button>
        </div>
      </section>

      <!-- ===== 選択中ユニット ===== -->
        <section class="sec">
        <h2>SELECTED <span class="dim">[{{ game.selectedUnits.value.length }}]</span></h2>

        <p v-if="!detail" class="empty">ユニット未選択。マップ上でクリック / ドラッグして選択。</p>

        <template v-else>
          <div class="unit-head">
            <span class="code">{{ kindCode(detail) }}</span>
            <span class="uname grow">{{ detail.name }}</span>
            <span v-if="dmgLabel(detail)" class="dmg-badge" :class="dmgState(detail)">◆{{ dmgLabel(detail) }}</span>
          </div>

          <div class="bar">
            <div class="bar-fill" :class="{ crit: hpPct(detail) < 34 }" :style="{ width: hpPct(detail) + '%' }" />
            <span class="bar-txt">HULL {{ hpPct(detail) }}% ({{ Math.round(detail.hp) }}/{{ detail.maxHp }})</span>
          </div>

          <div v-if="isPlaneClass(detail.kind)" class="bar">
            <div class="bar-fill fuel" :style="{ width: (detail.fuel / (detailPlaneSpec?.fuel ?? 1)) * 100 + '%' }" />
            <span class="bar-txt">FUEL {{ fmtTime(detail.fuel) }}</span>
          </div>

          <dl class="kv">
            <div><dt>状態</dt><dd>{{ orderLabel(detail) }}</dd></div>
            <div><dt>速力</dt><dd>{{ knots(detail) }} kt</dd></div>
            <div><dt>位置</dt><dd>{{ Math.round(detail.x) }} , {{ Math.round(detail.y) }}</dd></div>
            <template v-if="detailSpec">
              <div><dt>艦型</dt><dd>{{ detailTypeName }}</dd></div>
              <div v-if="detailSpec.gunRange > 0"><dt>主砲</dt><dd>{{ detailSpec.gunRange }} / {{ detailSpec.gunDamage }}dmg</dd></div>
              <div v-if="detailSpec.torpedo"><dt>魚雷</dt><dd>{{ detailSpec.torpedo.range }} / {{ detailSpec.torpedo.salvo }}射線</dd></div>
              <div v-if="detailSpec.aaRange > 0"><dt>対空</dt><dd>{{ detailSpec.aaRange }}</dd></div>
              <div><dt>索敵</dt><dd>電探 {{ detailSpec.radar }} / 聴音 {{ detailSpec.sonar }}</dd></div>
              <div v-if="detail.kind === 'submarine'"><dt>深度</dt><dd :class="{ warn: !detail.submerged }">{{ detail.submerged ? '潜航中' : '浮上中' }}</dd></div>
            </template>
            <template v-if="detailPlaneSpec">
              <div><dt>機数</dt><dd>{{ detail.count }} 機</dd></div>
              <div><dt>対艦</dt><dd>{{ detailPlaneSpec.antiShip }}</dd></div>
              <div><dt>索敵</dt><dd>{{ detailPlaneSpec.radar }}</dd></div>
            </template>
          </dl>

          <!-- 戦果・被害 -->
          <dl v-if="record" class="kv rec">
            <div>
              <dt>戦果</dt>
              <dd>
                撃沈 {{ record.sunk }} / 撃墜 {{ record.downed }}
                <span class="dim">与ダメ {{ Math.round(record.dealt) }}</span>
              </dd>
            </div>
            <div>
              <dt>射撃</dt>
              <dd>
                命中 {{ record.hits }} / {{ record.shots }}
                <span class="dim">{{ record.rate != null ? `(${record.rate}%)` : '—' }}</span>
              </dd>
            </div>
            <div>
              <dt>被害</dt>
              <dd>被弾 {{ record.taken }} 回 <span class="dim">計 {{ Math.round(record.suffered) }}</span></dd>
            </div>
          </dl>

          <ul v-if="game.selectedUnits.value.length > 1" class="minilist">
            <li v-for="u in game.selectedUnits.value" :key="u.id" @click="game.focusUnit(u.id)">
              <span class="code sm">{{ kindCode(u) }}</span>
              <span class="grow">{{ u.name }}</span>
              <span v-if="dmgLabel(u)" class="dmg-tag" :class="dmgState(u)">{{ dmgLabel(u) }}</span>
              <span class="dim">{{ hpPct(u) }}%</span>
            </li>
          </ul>

          <div class="orders">
            <button @click="game.stop()">停止 [H]</button>
            <button @click="game.patrolHere()">哨戒</button>
            <button v-if="hasSub" @click="game.dive()">潜航/浮上 [X]</button>
            <button v-if="hasPlane" @click="game.rtb()">帰投</button>
            <button v-if="airOnly" @click="game.formAirGroup()">航空部隊編成 [G]</button>
            <button v-else @click="game.formTaskForce()">機動部隊編成 [G]</button>
            <button v-if="selectedAirGroupId" @click="game.cycleAirFormation(selectedAirGroupId)">隊形変更</button>
            <button v-if="selectedTf?.manual" class="hilite" @click="game.releaseForce(selectedTf.id)">自律に戻す</button>
          </div>

          <!-- この部隊がいま受けている指令と、その実行状況 -->
          <p v-if="selectedTf" class="hint">
            指令: {{ selectedTf.manual ? '手動指揮' : selectedTf.missionLabel }}<template v-if="selectedTf.note"> — {{ selectedTf.note }}</template>
          </p>

          <template v-if="selectedTf && selectedTf.kind !== 'sub'">
            <h3>陣形</h3>
            <div class="orders">
              <CrtSelect
                class="grow"
                heading="FORMATION"
                :options="game.formationOptions"
                :model-value="selectedTf.formation"
                @update:model-value="onFormationSelect(selectedTf.id, $event)"
              />
            </div>
            <p class="hint">{{ selectedTf.formationDesc }}</p>
          </template>
        </template>
      </section>

      <!-- ===== 機動部隊 ===== -->
      <section class="sec">
        <h2>TASK FORCE <span class="dim">部隊指令</span></h2>
        <p v-if="!game.taskForces.value.length" class="empty">編成なし。2隻以上を選択して [G]。</p>
        <ul class="tf-list">
          <li v-for="(tf, i) in game.taskForces.value" :key="tf.id">
            <div class="tf-row" @click="game.selectTaskForce(tf.id)">
              <span class="idx">{{ i + 1 }}</span>
              <span class="grow">{{ tf.name }}</span>
              <span class="dim">{{ tf.composition }}</span>
            </div>
            <div class="bar thin">
              <div class="bar-fill" :class="{ crit: tf.hp < 0.34 }" :style="{ width: tf.hp * 100 + '%' }" />
            </div>
            <div v-if="tf.damage" class="ag-meta">
              <span class="warn">{{ tf.damage }}</span>
            </div>

            <!-- 部隊指令 -->
            <div class="tf-act">
              <CrtSelect
                class="grow"
                heading="MISSION"
                :options="tf.kind === 'sub' ? game.subMissionOptions : game.fleetMissionOptions"
                :model-value="tf.mission"
                @update:model-value="onForceMission(tf.id, $event)"
              />
              <button
                :class="{ on: picking('tf', tf.id) }"
                title="この部隊の目標地点をマップ上で指定する"
                @click="picking('tf', tf.id) ? game.cancelPick() : game.beginPick({ kind: 'tf', id: tf.id, name: tf.name })"
              >
                目標
              </button>
              <button v-if="tf.point" @click="game.setForcePoint(tf.id, null)">目標解除</button>
            </div>
            <div class="ag-meta">
              <span :class="{ warn: tf.manual }">
                {{ tf.manual ? '手動指揮' : tf.inherited ? `全軍指令（${tf.missionLabel}）` : tf.missionLabel }}
              </span>
              <span v-if="tf.point" class="dim">目標 {{ fmtPoint(tf.point) }}</span>
            </div>
            <p v-if="tf.note" class="hint">▸ {{ tf.note }}</p>

            <div class="tf-act">
              <!-- 潜水戦隊は陣形を組まない -->
              <CrtSelect
                v-if="tf.kind !== 'sub'"
                heading="FORMATION"
                :options="game.formationOptions"
                :model-value="tf.formation"
                @update:model-value="onFormationSelect(tf.id, $event)"
              />
              <button v-if="tf.manual" class="hilite" title="司令部の自動指揮に戻す" @click="game.releaseForce(tf.id)">
                自律に戻す
              </button>
              <button @click="game.selectTaskForce(tf.id)">選択</button>
              <button class="warn" @click="game.disband(tf.id)">解散</button>
            </div>
          </li>
        </ul>

        <template v-if="game.looseShips.value.length">
          <h3>単独行動</h3>
          <ul class="minilist">
            <li v-for="u in game.looseShips.value" :key="u.id" @click="game.setSelection([u.id], false); game.focusUnit(u.id)">
              <span class="code sm">{{ kindCode(u) }}</span>
              <span class="grow">{{ u.name }}</span>
              <span v-if="dmgLabel(u)" class="dmg-tag" :class="dmgState(u)">{{ dmgLabel(u) }}</span>
              <span class="dim">{{ hpPct(u) }}%</span>
            </li>
          </ul>
        </template>
      </section>

      <!-- ===== 航空運用 ===== -->
      <section class="sec">
        <h2>AIR OPERATIONS</h2>
        <div v-for="cv in game.carriers.value" :key="cv.id" class="cv">
          <div class="cv-head" @click="game.setSelection([cv.id], false); game.focusUnit(cv.id)">
            <span class="code sm">空母</span><span class="grow">{{ cv.name }}</span>
            <span v-if="dmgLabel(cv)" class="dmg-tag" :class="dmgState(cv)">{{ dmgLabel(cv) }}</span>
            <span class="dim">{{ hpPct(cv) }}%</span>
          </div>
          <div class="launch">
            <button v-for="k in ALL_PLANES" :key="k" :disabled="!cv.hangar || cv.hangar[k] <= 0" @click="game.launch(cv.id, k)">
              {{ PLANE_SPECS[k].label }}
              <span class="dim">{{ cv.hangar ? cv.hangar[k] : 0 }}</span>
            </button>
            <button
              class="hilite"
              :disabled="!cv.hangar"
              title="機種と機数を選んで航空隊を編成する（出撃はしない）"
              @click="game.openWingForm(cv.id)"
            >
              航空隊編成
            </button>
          </div>
        </div>
        <p v-if="!game.carriers.value.length" class="empty">運用可能な空母なし。</p>

        <!-- 編成済み・出撃前の航空隊 -->
        <template v-if="game.airWings.value.length">
          <h3>編成済み航空隊 <span class="dim">[{{ game.airWings.value.length }}]</span></h3>
          <ul class="tf-list">
            <li v-for="w in game.airWings.value" :key="w.id">
              <div class="tf-row">
                <span class="grow">{{ w.name }}</span>
                <span class="dim">{{ w.composition }}</span>
              </div>
              <div class="ag-meta">
                <span>{{ w.homeName }}</span>
                <span>計 {{ w.total }} 機</span>
                <span :class="{ warn: !w.ready }">{{ w.ready ? '甲板待機' : w.deckBusy ? '甲板作業中' : '母艦喪失' }}</span>
              </div>
              <div class="tf-act">
                <button class="hilite" :disabled="!w.ready" @click="game.sortieWing(w.id)">出撃</button>
                <button class="warn" @click="game.disbandWing(w.id)">解体</button>
              </div>
            </li>
          </ul>
        </template>

        <div v-if="game.carriers.value.length || game.airWings.value.length" class="launch">
          <button class="hilite" @click="game.openWingSortie()">
            航空隊出撃
            <span class="dim">{{ game.airWings.value.length }}</span>
          </button>
        </div>

        <!-- 編成済みの航空部隊 -->
        <template v-if="game.airGroups.value.length">
          <h3>AIR GROUP</h3>
          <ul class="tf-list">
            <li v-for="(ag, i) in game.airGroups.value" :key="ag.id">
              <div class="tf-row" @click="game.selectAirGroup(ag.id)">
                <span class="idx">⇧{{ i + 1 }}</span>
                <span class="grow">{{ ag.name }}</span>
                <span class="dim">{{ ag.composition }}</span>
              </div>
              <div class="ag-meta">
                <span>{{ ag.squadrons }}編隊 / {{ ag.planes }}機</span>
                <span :class="{ warn: ag.rtb }">{{ ag.rtb ? '帰投中' : ag.formationLabel }}</span>
                <span class="dim">残 {{ fmtTime(ag.fuel) }}</span>
              </div>
              <div class="tf-act">
                <CrtSelect
                  class="grow"
                  heading="MISSION"
                  :options="game.airMissionOptions"
                  :model-value="ag.mission"
                  @update:model-value="onAirMission(ag.id, $event)"
                />
                <button
                  :class="{ on: picking('ag', ag.id) }"
                  title="この航空部隊の目標地点をマップ上で指定する"
                  @click="picking('ag', ag.id) ? game.cancelPick() : game.beginPick({ kind: 'ag', id: ag.id, name: ag.name })"
                >
                  目標
                </button>
              </div>
              <div class="ag-meta">
                <span :class="{ warn: ag.manual }">
                  {{ ag.manual ? '手動指揮' : ag.inherited ? '任務は隊の編成に応じて自動' : ag.missionLabel }}
                </span>
              </div>
              <p v-if="ag.note" class="hint">▸ {{ ag.note }}</p>
              <div class="tf-act">
                <button @click="game.cycleAirFormation(ag.id)">{{ ag.formationLabel }}</button>
                <button v-if="ag.manual" class="hilite" @click="game.releaseAirGroup(ag.id)">自律に戻す</button>
                <button @click="game.selectAirGroup(ag.id)">選択</button>
                <button @click="game.setSelection(ag.memberIds, false); game.rtb()">帰投</button>
                <button class="warn" @click="game.disbandAirGroup(ag.id)">解散</button>
              </div>
            </li>
          </ul>
        </template>

        <template v-if="game.looseAir.value.length">
          <h3>単独の編隊</h3>
          <ul class="minilist">
            <li v-for="a in game.looseAir.value" :key="a.id" @click="game.setSelection([a.id], false); game.focusUnit(a.id)">
              <span class="grow">{{ kindLabel(a) }} x{{ a.count }}</span>
              <span class="dim">{{ fmtTime(a.fuel) }}</span>
            </li>
          </ul>
          <p class="hint">2個以上の編隊を選択して [G] で航空部隊に編成。</p>
        </template>
      </section>

    </div>
  </aside>
</template>

<style scoped>
/*
 * ヘッダ・戦力・ログを上部に固定し、残りだけがスクロールする 3 段構成。
 * ログは常時見えている必要があるので、パネル自体はスクロールさせない。
 */
.panel {
  height: 100%;
  display: flex;
  flex-direction: column;
  overflow: hidden;
  background: linear-gradient(180deg, #04150c 0%, #030a06 100%);
  border-left: 1px solid var(--green-faint);
  font-size: 14px;
  line-height: 1.55;
}

.scroll {
  flex: 1;
  min-height: 0;
  overflow-y: auto;
  overflow-x: hidden;
  padding-bottom: 30px;
}

.hd {
  flex: none;
  z-index: 2;
  display: flex;
  align-items: flex-end;
  justify-content: space-between;
  gap: 8px;
  padding: 12px 14px 10px;
  border-bottom: 1px solid var(--green-faint);
  background: #04150c;
}

.hd-main {
  display: block;
  font-size: 19.5px;
  letter-spacing: 3px;
  color: #b6ffd8;
}

.hd-sub {
  display: block;
  font-size: 10.5px;
  letter-spacing: 2px;
  opacity: 0.45;
}

.hd-clock {
  font-size: 17px;
  letter-spacing: 1px;
  opacity: 0.8;
}

.sec {
  padding: 10px 14px;
  border-bottom: 1px dashed rgba(43, 158, 99, 0.35);
}

h2 {
  margin: 0 0 8px;
  font-size: 11.5px;
  letter-spacing: 3px;
  color: var(--green-dim);
  font-weight: normal;
}

h3 {
  margin: 12px 0 5px;
  font-size: 11px;
  letter-spacing: 2px;
  color: var(--green-faint);
  font-weight: normal;
}

.dim {
  opacity: 0.5;
}

.empty {
  margin: 2px 0;
  opacity: 0.4;
  font-size: 12.5px;
}

.hostile {
  color: var(--amber);
}

.warn {
  color: var(--amber);
}

/* --- 戦力 --- */
.force {
  flex: none;
}

.force-row {
  display: flex;
  justify-content: space-between;
  letter-spacing: 1px;
}
.force-row .lbl {
  font-size: 11.5px;
  opacity: 0.55;
}

.ctrl,
.orders,
.launch,
.tf-act {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 8px;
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
}

button.warn {
  color: var(--amber);
  border-color: rgba(200, 255, 50, 0.35);
}

button.hilite {
  color: #b6ffd8;
  border-color: var(--green-dim);
}

.hint {
  margin: 5px 0 0;
  font-size: 11.5px;
  opacity: 0.38;
}

.ag-meta {
  display: flex;
  justify-content: space-between;
  gap: 6px;
  margin-top: 2px;
  font-size: 11.5px;
  opacity: 0.7;
}

/* --- 選択詳細 --- */
.unit-head {
  display: flex;
  align-items: baseline;
  gap: 7px;
  margin-bottom: 6px;
}

.code {
  border: 1px solid var(--green-dim);
  padding: 0 5px;
  font-size: 12.5px;
  letter-spacing: 1px;
}

.code.sm {
  font-size: 10.5px;
  padding: 0 3px;
  opacity: 0.75;
}

.code.hostile {
  border-color: rgba(200, 255, 50, 0.5);
  color: var(--amber);
}

.uname {
  font-size: 16px;
  letter-spacing: 2px;
  color: #b6ffd8;
}

.bar {
  position: relative;
  height: 14px;
  border: 1px solid var(--green-faint);
  margin: 4px 0;
  overflow: hidden;
}

.bar.thin {
  height: 5px;
  margin: 3px 0;
}

.bar-fill {
  height: 100%;
  background: rgba(77, 255, 155, 0.35);
  transition: width 0.25s linear;
}

.bar-fill.crit {
  background: rgba(255, 107, 77, 0.45);
}

.bar-fill.fuel {
  background: rgba(200, 255, 50, 0.28);
}

.bar-txt {
  position: absolute;
  inset: 0;
  display: flex;
  align-items: center;
  padding-left: 6px;
  font-size: 11px;
  letter-spacing: 1px;
}

.kv {
  margin: 8px 0 0;
  display: grid;
  gap: 1px 10px;
}

.kv > div {
  display: flex;
  gap: 8px;
}

.kv dt {
  width: 42px;
  flex: none;
  opacity: 0.45;
  font-size: 12px;
}

.kv dd {
  margin: 0;
  font-size: 12.5px;
}

.minilist {
  list-style: none;
  margin: 6px 0 0;
  padding: 0;
}

.minilist li {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 1px 3px;
  cursor: pointer;
  font-size: 12.5px;
}

.minilist li:hover {
  background: rgba(77, 255, 155, 0.1);
}

.grow {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

/* --- 機動部隊 --- */
.tf-list {
  list-style: none;
  margin: 0;
  padding: 0;
}

.tf-list > li {
  border: 1px solid rgba(43, 158, 99, 0.3);
  padding: 5px 7px;
  margin-bottom: 6px;
}

.tf-row {
  display: flex;
  align-items: center;
  gap: 7px;
  cursor: pointer;
  letter-spacing: 1px;
}

.idx {
  border: 1px solid var(--green-dim);
  width: 16px;
  text-align: center;
  font-size: 11.5px;
}

/* --- 空母 --- */
.cv {
  margin-bottom: 8px;
}

.cv-head {
  display: flex;
  align-items: center;
  gap: 6px;
  cursor: pointer;
}

/* --- ログ --- */
.log-sec {
  flex: none;
  /* 高さは画面に応じて伸ばすが、下のスクロール領域を潰さない範囲で */
  display: flex;
  flex-direction: column;
  max-height: 42vh;
  border-bottom: 1px solid var(--green-faint);
  background: rgba(4, 21, 12, 0.6);
}

.log-sec h2 {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  flex: none;
}

.log-filter {
  display: flex;
  gap: 4px;
}

.log-filter button {
  font-size: 11px;
  padding: 1px 7px;
  letter-spacing: 0;
}

.log {
  list-style: none;
  margin: 0;
  padding: 0;
  flex: 1;
  min-height: 96px;
  overflow-y: auto;
  font-size: 12px;
  line-height: 1.6;
}

/* 交戦報告は長くなるので折り返し、続きは時刻の幅だけ下げる */
.log li {
  opacity: 0.75;
  padding-left: 38px;
  text-indent: -38px;
  margin-bottom: 2px;
}

.log li .t {
  opacity: 0.4;
  margin-right: 5px;
}

.log li.warn {
  color: var(--amber);
  opacity: 0.9;
}

.log li.kill {
  color: var(--danger);
  opacity: 1;
}

.log li.order {
  color: #b6ffd8;
}

/* --- 損傷段階 --- */
.dmg-badge,
.dmg-tag {
  flex: none;
  letter-spacing: 1px;
}

.dmg-badge {
  border: 1px solid currentcolor;
  padding: 0 5px;
  font-size: 11.5px;
}

.dmg-tag {
  font-size: 11px;
  opacity: 0.85;
}

.dmg-badge.light,
.dmg-tag.light {
  color: var(--green-dim);
}

.dmg-badge.moderate,
.dmg-tag.moderate,
.log li.moderate {
  color: var(--amber);
}

.dmg-badge.heavy,
.dmg-tag.heavy,
.log li.heavy {
  color: var(--danger);
  opacity: 1;
}

.kv.rec {
  margin-top: 6px;
  padding-top: 5px;
  border-top: 1px dashed rgba(43, 158, 99, 0.28);
}
</style>
