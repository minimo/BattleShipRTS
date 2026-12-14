<script setup lang="ts">
import { useGame } from '~/composables/useGame'

const game = useGame()
</script>

<template>
  <!-- 初期設定（編成）画面。作戦開始で戦闘画面へ切り替わる -->
  <ClientOnly v-if="game.phase.value === 'setup'">
    <SetupScreen />
  </ClientOnly>

  <div v-else class="layout">
    <div class="left">
      <ClientOnly>
        <TacticalMap />
      </ClientOnly>
    </div>
    <div class="right">
      <SidePanel />
    </div>

    <!-- 編成ダイアログ。開いている間はゲーム時間が止まる -->
    <transition name="fade">
      <div v-if="game.modal.value" class="scrim" @click.self="game.closeModal()">
        <div class="modal">
          <WingFormDialog
            v-if="game.modal.value.type === 'form'"
            :key="game.modal.value.carrierId"
            :carrier-id="game.modal.value.carrierId"
          />
          <WingSortieDialog v-else />
          <p class="halt">TIME HALTED — 編成中は時間が停止しています</p>
        </div>
      </div>
    </transition>
  </div>
</template>

<style scoped>
.scrim {
  position: fixed;
  inset: 0;
  z-index: 50;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(2, 8, 5, 0.72);
  backdrop-filter: blur(1.5px);
}

.modal {
  width: min(440px, calc(100vw - 40px));
  max-height: calc(100vh - 60px);
  overflow-y: auto;
  padding: 14px 16px 12px;
  background: linear-gradient(180deg, #04150c 0%, #030a06 100%);
  border: 1px solid var(--green-dim);
  box-shadow: 0 0 26px rgba(77, 255, 155, 0.14);
  font-size: 14px;
  line-height: 1.55;
}

.halt {
  margin: 10px 0 0;
  font-size: 10.5px;
  letter-spacing: 2px;
  text-align: center;
  opacity: 0.35;
}

.fade-enter-active,
.fade-leave-active {
  transition: opacity 0.14s;
}

.fade-enter-from,
.fade-leave-to {
  opacity: 0;
}

.layout {
  display: grid;
  grid-template-columns: 1fr minmax(336px, 420px);
  height: 100vh;
  width: 100vw;
}

.left {
  position: relative;
  min-width: 0;
}

.right {
  min-width: 0;
  height: 100vh;
}

@media (max-width: 900px) {
  .layout {
    grid-template-columns: 1fr 336px;
  }
}
</style>
