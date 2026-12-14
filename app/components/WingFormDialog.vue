<script setup lang="ts">
import { computed, ref } from 'vue'
import { useGame } from '~/composables/useGame'
import { ALL_PLANE_CLASSES, PLANE_SPECS } from '~/game/specs'
import type { PlaneClass } from '~/game/types'

const props = defineProps<{ carrierId: number }>()

const game = useGame()

/** 簡易編成のひな型 */
const PRESETS: { label: string; note: string; planes: Partial<Record<PlaneClass, number>> }[] = [
  { label: '制空 (小)', note: '戦闘機3機', planes: { fighter: 3 } },
  { label: '制空 (大)', note: '戦闘機5機', planes: { fighter: 5 } },
  { label: '索敵', note: '哨戒機1 + 戦闘機2機', planes: { patrol: 1, fighter: 2 } },
  { label: '攻撃', note: '爆撃機1 + 戦闘機2機', planes: { bomber: 1, fighter: 2 } },
]

const carrier = computed(() => game.world().getUnit(props.carrierId) ?? null)
const hangar = computed(() => carrier.value?.hangar ?? null)

const picked = ref<Record<PlaneClass, number>>({ fighter: 0, patrol: 0, bomber: 0 })

const total = computed(() => ALL_PLANE_CLASSES.reduce((s, k) => s + picked.value[k], 0))
const canForm = computed(() => total.value >= 1 && !overStock.value)
const overStock = computed(() =>
  !hangar.value || ALL_PLANE_CLASSES.some((k) => picked.value[k] > hangar.value![k]),
)

function stock(k: PlaneClass) {
  return hangar.value ? hangar.value[k] : 0
}

function canUse(p: Partial<Record<PlaneClass, number>>) {
  return ALL_PLANE_CLASSES.every((k) => (p[k] ?? 0) <= stock(k))
}

function applyPreset(p: Partial<Record<PlaneClass, number>>) {
  picked.value = {
    fighter: p.fighter ?? 0,
    patrol: p.patrol ?? 0,
    bomber: p.bomber ?? 0,
  }
}

function add(k: PlaneClass, d: number) {
  picked.value[k] = Math.min(stock(k), Math.max(0, picked.value[k] + d))
}

function clear() {
  picked.value = { fighter: 0, patrol: 0, bomber: 0 }
}

function confirm() {
  if (!canForm.value) return
  game.formWing(props.carrierId, picked.value)
  game.closeModal()
}

/** 出撃時に何個の編隊に分かれるか（1編隊の定数を超えた分は分割される） */
const squadrons = computed(() =>
  ALL_PLANE_CLASSES.reduce((s, k) => s + Math.ceil(picked.value[k] / PLANE_SPECS[k].squadron), 0),
)
</script>

<template>
  <div class="dlg">
    <header class="dlg-hd">
      <span class="t">航空隊編成</span>
      <span class="dim">{{ carrier ? carrier.name : '母艦なし' }}</span>
    </header>

    <p v-if="!hangar" class="empty">母艦を喪失しました。</p>

    <template v-else>
      <h3>簡易編成</h3>
      <div class="presets">
        <button
          v-for="p in PRESETS"
          :key="p.label"
          :disabled="!canUse(p.planes)"
          @click="applyPreset(p.planes)"
        >
          <span class="p-label">{{ p.label }}</span>
          <span class="p-note">{{ p.note }}</span>
        </button>
      </div>

      <h3>手動編成</h3>
      <ul class="rows">
        <li v-for="k in ALL_PLANE_CLASSES" :key="k">
          <span class="grow">{{ PLANE_SPECS[k].label }}</span>
          <span class="stock">在庫 {{ stock(k) }}</span>
          <span class="stepper">
            <button :disabled="picked[k] <= 0" @click="add(k, -1)">−</button>
            <span class="num" :class="{ zero: picked[k] === 0 }">{{ picked[k] }}</span>
            <button :disabled="picked[k] >= stock(k)" @click="add(k, 1)">＋</button>
          </span>
        </li>
      </ul>

      <div class="sum">
        <span>計 <b>{{ total }}</b> 機</span>
        <span class="dim">出撃時 {{ squadrons }} 編隊</span>
        <button class="link" :disabled="total === 0" @click="clear()">クリア</button>
      </div>
      <p class="hint">
        1機からでも登録できます。編成した機体は出撃するまで甲板で待機します（格納庫からは差し引かれます）。
      </p>
    </template>

    <footer class="dlg-ft">
      <button :disabled="!canForm" class="hilite" @click="confirm()">編成する</button>
      <button @click="game.closeModal()">取消 [Esc]</button>
    </footer>
  </div>
</template>

<style scoped>
h3 {
  margin: 12px 0 5px;
  font-size: 11px;
  letter-spacing: 2px;
  color: var(--green-faint);
  font-weight: normal;
}

.dlg-hd {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 10px;
  padding-bottom: 8px;
  border-bottom: 1px solid var(--green-faint);
}

.dlg-hd .t {
  font-size: 16px;
  letter-spacing: 3px;
  color: #b6ffd8;
}

.dim {
  opacity: 0.5;
}

.empty {
  opacity: 0.45;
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
  font-size: 13px;
  letter-spacing: 1px;
}

.p-note {
  font-size: 11px;
  opacity: 0.55;
}

.rows {
  list-style: none;
  margin: 0;
  padding: 0;
}

.rows li {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 3px 0;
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

.grow {
  flex: 1;
}

.stock {
  font-size: 11.5px;
  opacity: 0.45;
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
  min-width: 22px;
  text-align: center;
  font-size: 15px;
  color: #b6ffd8;
}

.num.zero {
  opacity: 0.3;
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
  font-size: 16px;
  color: #b6ffd8;
  font-weight: normal;
}

.hint {
  margin: 6px 0 0;
  font-size: 11.5px;
  opacity: 0.4;
  line-height: 1.5;
}

.dlg-ft {
  display: flex;
  gap: 5px;
  margin-top: 14px;
  padding-top: 10px;
  border-top: 1px solid var(--green-faint);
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

button.hilite {
  color: #b6ffd8;
  border-color: var(--green-dim);
}

button.link {
  margin-left: auto;
  border-color: transparent;
  opacity: 0.5;
}
</style>
