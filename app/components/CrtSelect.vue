<script setup lang="ts">
/**
 * CRT 端末風のドロップダウン。
 * ネイティブの <select> は OS 側の描画で画面の雰囲気から浮くため、自前で描いている。
 * 一覧は body へ teleport して fixed 配置する（右パネルのスクロール領域に切られないため）。
 */
import { computed, nextTick, onBeforeUnmount, ref, watch } from 'vue'

export interface CrtOption {
  id: string
  label: string
  /** 一覧に添える補足。省略可 */
  desc?: string
}

const props = withDefaults(
  defineProps<{
    modelValue: string
    options: CrtOption[]
    /** 一覧の見出し。省略すると出さない */
    heading?: string
    disabled?: boolean
  }>(),
  { heading: '', disabled: false },
)

const emit = defineEmits<{ 'update:modelValue': [string] }>()

const open = ref(false)
/** キーボード操作でのカーソル位置 */
const cursor = ref(0)
const rootEl = ref<HTMLElement | null>(null)
const listEl = ref<HTMLElement | null>(null)
const pos = ref({ left: 0, top: 0, width: 0, maxH: 300, up: false })

const current = computed(() => props.options.find((o) => o.id === props.modelValue) ?? null)
const currentLabel = computed(() => current.value?.label ?? '—')

/** 画面端からの余白 */
const EDGE = 8
/** トリガと一覧の間隔 */
const GAP = 4

/**
 * トリガの位置に合わせて一覧の座標を決める。
 * 実際の高さを測ってから上下を決め、入り切らない側では maxHeight を詰めて
 * 画面外にはみ出さないようにする（描画前は概算値を使い、直後に測り直す）。
 */
function place() {
  const el = rootEl.value
  if (!el) return
  const r = el.getBoundingClientRect()
  const vh = window.innerHeight
  const vw = window.innerWidth

  // 一覧が出ていれば実測、まだなら 1 行あたりの概算で見積もる
  const measured = listEl.value?.scrollHeight ?? 0
  const want = measured || props.options.length * 34 + 16

  const below = vh - r.bottom - GAP - EDGE
  const above = r.top - GAP - EDGE
  // 下に入るなら下、入らなければ広い方へ
  const up = want > below && above > below
  const room = Math.max(80, up ? above : below)
  const h = Math.min(want, room)

  pos.value = {
    left: Math.round(Math.max(EDGE, Math.min(r.left, vw - r.width - EDGE))),
    top: Math.round(up ? Math.max(EDGE, r.top - GAP - h) : Math.min(r.bottom + GAP, vh - EDGE - h)),
    width: Math.round(r.width),
    maxH: Math.round(h),
    up,
  }
}

function toggle() {
  if (props.disabled) return
  open.value ? close() : show()
}

function show() {
  cursor.value = Math.max(0, props.options.findIndex((o) => o.id === props.modelValue))
  place()
  open.value = true
  // 描画後に実寸で置き直す
  nextTick(() => {
    place()
    listEl.value?.focus()
  })
}

function close() {
  open.value = false
}

function pick(id: string) {
  close()
  if (id !== props.modelValue) emit('update:modelValue', id)
}

function move(d: number) {
  const n = props.options.length
  if (!n) return
  cursor.value = (cursor.value + d + n) % n
}

function onKey(e: KeyboardEvent) {
  switch (e.key) {
    case 'ArrowDown':
      e.preventDefault()
      open.value ? move(1) : show()
      break
    case 'ArrowUp':
      e.preventDefault()
      open.value ? move(-1) : show()
      break
    case 'Enter':
    case ' ':
      e.preventDefault()
      if (!open.value) show()
      else {
        const o = props.options[cursor.value]
        if (o) pick(o.id)
      }
      break
    case 'Escape':
      if (open.value) {
        e.preventDefault()
        e.stopPropagation()
        close()
      }
      break
    case 'Tab':
      close()
      break
  }
}

/** 一覧の外をクリックしたら閉じる */
function onDocPointer(e: PointerEvent) {
  const t = e.target as Node
  if (rootEl.value?.contains(t) || listEl.value?.contains(t)) return
  close()
}

/** 開いている間に背後がスクロール／リサイズされたら追従する */
function onReflow() {
  if (open.value) place()
}

watch(open, (v) => {
  if (v) {
    document.addEventListener('pointerdown', onDocPointer, true)
    window.addEventListener('scroll', onReflow, true)
    window.addEventListener('resize', onReflow)
  } else {
    document.removeEventListener('pointerdown', onDocPointer, true)
    window.removeEventListener('scroll', onReflow, true)
    window.removeEventListener('resize', onReflow)
  }
})

onBeforeUnmount(() => {
  document.removeEventListener('pointerdown', onDocPointer, true)
  window.removeEventListener('scroll', onReflow, true)
  window.removeEventListener('resize', onReflow)
})
</script>

<template>
  <div ref="rootEl" class="crt-select" :class="{ open, disabled }">
    <button
      type="button"
      class="trigger"
      :disabled="disabled"
      :title="current?.desc"
      @click="toggle()"
      @keydown="onKey"
    >
      <span class="bracket">[</span>
      <span class="cur">{{ currentLabel }}</span>
      <span class="caret">{{ open ? '▲' : '▼' }}</span>
      <span class="bracket">]</span>
    </button>

    <Teleport to="body">
      <div
        v-if="open"
        ref="listEl"
        class="crt-select-list"
        :class="{ up: pos.up }"
        tabindex="-1"
        :style="{
          left: pos.left + 'px',
          top: pos.top + 'px',
          minWidth: pos.width + 'px',
          maxHeight: pos.maxH + 'px',
        }"
        @keydown="onKey"
      >
        <div v-if="heading" class="list-head">{{ heading }}</div>
        <ul>
          <li
            v-for="(o, i) in options"
            :key="o.id"
            :class="{ sel: o.id === modelValue, cur: i === cursor }"
            @pointerenter="cursor = i"
            @click="pick(o.id)"
          >
            <span class="mark">{{ o.id === modelValue ? '▶' : '·' }}</span>
            <span class="lb">{{ o.label }}</span>
            <span v-if="o.desc" class="ds">{{ o.desc }}</span>
          </li>
        </ul>
        <div class="scan" />
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.crt-select {
  display: inline-flex;
}

.trigger {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  width: 100%;
  background: transparent;
  border: 1px solid var(--green-faint);
  color: var(--green);
  font-family: var(--mono);
  font-size: 12px;
  letter-spacing: 1px;
  padding: 3px 6px;
  cursor: pointer;
  transition: background 0.12s, border-color 0.12s;
}
.trigger:hover:not(:disabled),
.crt-select.open .trigger {
  background: rgba(77, 255, 155, 0.14);
  border-color: var(--green-dim);
}
.trigger:disabled {
  opacity: 0.28;
  cursor: not-allowed;
}

.bracket {
  opacity: 0.45;
}
.cur {
  flex: 1;
  text-align: left;
  white-space: nowrap;
}
.caret {
  font-size: 9px;
  opacity: 0.7;
}
</style>

<style>
/* teleport 先が body なので scoped にはできない */
.crt-select-list {
  position: fixed;
  z-index: 60;
  /* 高さは place() が画面の空きに合わせて max-height で決める */
  overflow-y: auto;
  transform-origin: top left;
  background: #04150c;
  border: 1px solid var(--green-dim);
  box-shadow: 0 0 0 1px rgba(6, 17, 9, 0.9), 0 6px 18px rgba(0, 0, 0, 0.55), 0 0 14px rgba(77, 255, 155, 0.12);
  font-family: var(--mono);
  color: var(--green);
  outline: none;
  animation: crt-select-in 0.09s ease-out;
}
.crt-select-list.up {
  transform-origin: bottom left;
}

@keyframes crt-select-in {
  from {
    opacity: 0;
    transform: scaleY(0.82);
  }
  to {
    opacity: 1;
    transform: scaleY(1);
  }
}

.crt-select-list .list-head {
  font-size: 10.5px;
  letter-spacing: 2px;
  opacity: 0.5;
  padding: 4px 8px 3px;
  border-bottom: 1px solid rgba(42, 143, 92, 0.4);
}

.crt-select-list ul {
  list-style: none;
  margin: 0;
  padding: 3px 0;
}

.crt-select-list li {
  display: grid;
  grid-template-columns: 12px 1fr;
  gap: 0 6px;
  padding: 3px 8px;
  font-size: 12px;
  letter-spacing: 1px;
  cursor: pointer;
  border-left: 2px solid transparent;
}
.crt-select-list li .mark {
  opacity: 0.55;
  font-size: 10px;
  line-height: 15px;
}
.crt-select-list li .ds {
  grid-column: 2;
  font-size: 10.5px;
  letter-spacing: 0;
  opacity: 0.42;
}
.crt-select-list li.cur {
  background: rgba(77, 255, 155, 0.13);
  border-left-color: var(--green-dim);
}
.crt-select-list li.sel {
  color: #b6ffd8;
}
.crt-select-list li.sel .mark {
  opacity: 1;
}

/* 一覧にも走査線を薄く重ねて画面に馴染ませる */
.crt-select-list .scan {
  position: absolute;
  inset: 0;
  pointer-events: none;
  background: repeating-linear-gradient(
    to bottom,
    rgba(0, 0, 0, 0) 0px,
    rgba(0, 0, 0, 0) 2px,
    rgba(0, 0, 0, 0.14) 3px,
    rgba(0, 0, 0, 0.14) 4px
  );
}

@media (prefers-reduced-motion: reduce) {
  .crt-select-list {
    animation: none;
  }
}
</style>
