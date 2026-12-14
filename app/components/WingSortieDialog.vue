<script setup lang="ts">
import { computed, ref } from 'vue'
import { useGame } from '~/composables/useGame'

const game = useGame()

const wings = computed(() => game.airWings.value)
const picked = ref<number | null>(wings.value[0]?.id ?? null)

const target = computed(() => {
  const w = game.world()
  const sel = game.selectedUnits.value.find((u) => u.side !== 'blue')
  if (sel) return { label: `目標: 敵ユニット (${Math.round(sel.x)}, ${Math.round(sel.y)})`, known: true }
  const recent = [...w.contacts.blue.values()].sort((a, b) => b.seenAt - a.seenAt)[0]
  if (recent) return { label: `目標: 直近の接触地点 (${Math.round(recent.x)}, ${Math.round(recent.y)})`, known: true }
  return { label: '目標: 接触なし。画面中心へ進出させる', known: false }
})

const chosen = computed(() => wings.value.find((w) => w.id === picked.value) ?? null)

function sortie() {
  const w = chosen.value
  if (!w || !w.ready) return
  game.sortieWing(w.id)
  game.closeModal()
}

function disband(id: number) {
  game.disbandWing(id)
  if (picked.value === id) picked.value = game.airWings.value[0]?.id ?? null
}
</script>

<template>
  <div class="dlg">
    <header class="dlg-hd">
      <span class="t">航空隊出撃</span>
      <span class="dim">{{ wings.length }} 隊が待機中</span>
    </header>

    <p v-if="!wings.length" class="empty">
      編成済みの航空隊がありません。空母の「航空隊編成」から編成してください。
    </p>

    <template v-else>
      <ul class="wings">
        <li
          v-for="w in wings"
          :key="w.id"
          :class="{ on: w.id === picked, busy: !w.ready }"
          @click="picked = w.id"
        >
          <div class="w-row">
            <span class="mark">{{ w.id === picked ? '▶' : '　' }}</span>
            <span class="grow">{{ w.name }}</span>
            <span class="dim">{{ w.composition }}</span>
          </div>
          <div class="w-meta">
            <span>{{ w.homeName }}</span>
            <span>計 {{ w.total }} 機</span>
            <span :class="{ warn: !w.ready }">{{ w.ready ? '出撃可' : w.deckBusy ? '甲板作業中' : '母艦喪失' }}</span>
            <button class="link warn" @click.stop="disband(w.id)">解体</button>
          </div>
        </li>
      </ul>

      <p class="target" :class="{ unknown: !target.known }">{{ target.label }}</p>
    </template>

    <footer class="dlg-ft">
      <button class="hilite" :disabled="!chosen || !chosen.ready" @click="sortie()">
        出撃
      </button>
      <button @click="game.closeModal()">取消 [Esc]</button>
    </footer>
  </div>
</template>

<style scoped>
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

.warn {
  color: var(--amber);
}

.empty {
  margin: 14px 0;
  opacity: 0.45;
  line-height: 1.6;
}

.wings {
  list-style: none;
  margin: 10px 0 0;
  padding: 0;
}

.wings li {
  border: 1px solid rgba(43, 158, 99, 0.3);
  padding: 5px 7px;
  margin-bottom: 6px;
  cursor: pointer;
}

.wings li:hover {
  background: rgba(77, 255, 155, 0.08);
}

.wings li.on {
  border-color: var(--green);
  background: rgba(77, 255, 155, 0.12);
}

.wings li.busy {
  opacity: 0.55;
}

.w-row {
  display: flex;
  align-items: center;
  gap: 7px;
  letter-spacing: 1px;
}

.mark {
  width: 10px;
  color: var(--green);
}

.grow {
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.w-meta {
  display: flex;
  align-items: center;
  gap: 10px;
  margin-top: 2px;
  font-size: 11.5px;
  opacity: 0.7;
}

.target {
  margin: 10px 0 0;
  font-size: 12px;
  opacity: 0.7;
}

.target.unknown {
  color: var(--amber);
  opacity: 0.8;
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
  padding: 0 4px;
}
</style>
