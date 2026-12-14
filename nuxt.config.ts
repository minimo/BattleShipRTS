export default defineNuxtConfig({
  compatibilityDate: '2025-01-01',
  // 完全クライアントサイドのリアルタイムゲームなので SSR は不要
  ssr: false,
  devtools: { enabled: false },
  css: ['~/assets/crt.css'],
  app: {
    head: {
      title: 'BattleShipRTS // NAVAL TACTICAL DISPLAY',
      meta: [
        { name: 'viewport', content: 'width=device-width, initial-scale=1' },
        { name: 'description', content: 'Vector-scan CRT style real-time naval strategy' },
      ],
    },
  },
  vite: {
    // pixi.js は事前バンドルしておくと dev の初回ロードが安定する
    optimizeDeps: { include: ['pixi.js'] },
  },
})
