<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { useGame } from '~/composables/useGame'

const game = useGame()
const host = ref<HTMLElement | null>(null)
/** 一時停止・編成ダイアログのどちらでも時間は止まる */
const halted = computed(() => game.paused.value || game.modal.value != null)

onMounted(async () => {
  if (host.value) await game.init(host.value)
})

onBeforeUnmount(() => game.dispose())
</script>

<template>
  <div class="map-wrap">
    <div ref="host" class="canvas-host" />

    <!-- CRT 演出 -->
    <div class="crt-scanlines" />
    <div class="crt-roll" />
    <div class="crt-vignette" />
    <div class="crt-flicker" />

    <!-- 画面上部のステータスストリップ -->
    <div class="hud-top">
      <span class="tag">BATTLE&nbsp;SHIP&nbsp;RTS</span>
      <span class="sep">//</span>
      <span>MISSION T+{{ game.clock.value }}</span>
      <span class="sep">//</span>
      <span>OWN {{ game.stats.value.blueShips }}SH {{ game.stats.value.bluePlanes }}AC</span>
      <span class="sep">//</span>
      <span class="hostile">CONTACT {{ game.stats.value.redShips + game.stats.value.redPlanes }}</span>
      <span class="sep">//</span>
      <span :class="{ blink: halted }">{{ game.modal.value ? 'HALTED' : game.paused.value ? 'PAUSED' : `x${game.speed.value}` }}</span>
    </div>

    <div v-if="game.pickHint.value" class="hud-box-mode">
      {{ game.pickHint.value }}
    </div>
    <div v-else-if="game.boxSelecting.value" class="hud-box-mode">
      範囲選択中 — カーソルを動かしてクリック（タップ）で確定 / 右クリック・ESCで中止
    </div>
    <div v-else-if="game.boxArmed.value" class="hud-box-mode">
      範囲選択モード — ドラッグ、またはタップしてから範囲を決めてもう一度タップ / ESCで解除
    </div>

    <button
      class="box-toggle"
      :class="{ on: game.boxArmed.value || game.boxSelecting.value }"
      @click="game.toggleBoxSelect()"
    >
      ⬚ BOX SELECT [B]
    </button>

    <div class="hud-help">
      各部隊は司令部の指令に沿って自律行動する（右パネル FLEET COMMAND / 部隊指令）。右クリックで直接命令を出すと、その部隊は手動指揮に切り替わる。<br>
      左D&amp;D:視点移動 / ⇧+左D&amp;D・B（またはBOX SELECT）:範囲選択 / 右クリック:移動・攻撃 / ホイール:拡縮 / 中ドラッグ・WASD:視点 / SPACE:一時停止 / G:機動部隊・航空部隊編成 / X:潜航 / R:射程表示 / 1-9:機動部隊 / ⇧1-9:航空部隊
    </div>

    <transition name="fade">
      <div v-if="game.gameOver.value" class="gameover">
        <div class="go-inner">
          <p class="go-title">{{ game.gameOver.value.winner === 'blue' ? 'MISSION COMPLETE' : 'FLEET LOST' }}</p>
          <p class="go-sub">
            {{ game.gameOver.value.winner === 'blue' ? '敵艦隊を撃滅した' : '我が艦隊は全滅した' }}
          </p>
          <div class="go-acts">
            <button class="go-btn" @click="game.restart()">RESTART OPERATION</button>
            <button class="go-btn" @click="game.returnToSetup()">編成をやり直す</button>
          </div>
        </div>
      </div>
    </transition>
  </div>
</template>

<style scoped>
.map-wrap {
  position: relative;
  width: 100%;
  height: 100%;
  overflow: hidden;
  background: radial-gradient(ellipse at 50% 45%, #0a2417 0%, #071710 100%);
  cursor: crosshair;
}

.canvas-host {
  position: absolute;
  inset: 0;
}

.canvas-host :deep(canvas) {
  display: block;
}

.hud-top {
  position: absolute;
  top: 10px;
  left: 16px;
  z-index: 8;
  font-size: 14px;
  letter-spacing: 1.5px;
  color: var(--green);
  pointer-events: none;
  opacity: 0.85;
}

.hud-top .tag {
  color: #b6ffd8;
  font-weight: bold;
}

.hud-top .sep {
  opacity: 0.35;
  margin: 0 8px;
}

.hud-top .hostile {
  color: var(--amber);
}

.box-toggle {
  position: absolute;
  top: 8px;
  right: 10px;
  z-index: 10;
  background: rgba(2, 12, 6, 0.7);
  border: 1px solid var(--green-dim);
  color: var(--green);
  font-family: var(--mono);
  font-size: 11.5px;
  letter-spacing: 2px;
  padding: 4px 9px;
  cursor: pointer;
  opacity: 0.55;
}

.box-toggle:hover {
  opacity: 1;
}

.box-toggle.on {
  opacity: 1;
  color: #04160d;
  background: var(--amber);
  border-color: var(--amber);
}

.hud-box-mode {
  position: absolute;
  top: 34px;
  left: 16px;
  z-index: 8;
  font-size: 12.5px;
  letter-spacing: 1.2px;
  color: var(--amber);
  pointer-events: none;
  animation: blink 1.2s steps(1) infinite;
}

.hud-help {
  position: absolute;
  bottom: 10px;
  left: 16px;
  right: 220px;
  z-index: 8;
  font-size: 12px;
  letter-spacing: 0.6px;
  opacity: 0.62;
  pointer-events: none;
  line-height: 1.5;
}

.blink {
  animation: blink 1s steps(1) infinite;
}

@keyframes blink {
  50% { opacity: 0.25; }
}

.gameover {
  position: absolute;
  inset: 0;
  z-index: 9;
  display: grid;
  place-items: center;
  background: rgba(0, 10, 5, 0.72);
}

.go-inner {
  text-align: center;
  border: 1px solid var(--green-dim);
  padding: 34px 56px;
  background: rgba(2, 16, 9, 0.9);
  box-shadow: 0 0 40px rgba(77, 255, 155, 0.18) inset;
}

.go-title {
  font-size: 34.5px;
  letter-spacing: 8px;
  margin: 0 0 10px;
}

.go-sub {
  margin: 0 0 24px;
  opacity: 0.7;
  letter-spacing: 2px;
}

.go-acts {
  display: flex;
  gap: 8px;
  justify-content: center;
}

.go-btn {
  background: transparent;
  border: 1px solid var(--green-dim);
  color: var(--green);
  font-family: var(--mono);
  letter-spacing: 3px;
  padding: 10px 22px;
  cursor: pointer;
}

.go-btn:hover {
  background: rgba(77, 255, 155, 0.12);
}

.fade-enter-active {
  transition: opacity 0.6s;
}
.fade-enter-from {
  opacity: 0;
}
</style>
