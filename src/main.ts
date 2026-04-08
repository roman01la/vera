import { createApp } from 'vue'
import { createPinia } from 'pinia'
import './style.css'
import App from './App.vue'
import { preloadAssets } from './lib/preloader'
import { installAssetFetchOverride } from './lib/asset-fetch'

// Route .wasm/.pack/.br fetches through OPFS so brotli_wasm_bg.wasm and
// any other .wasm assets are persisted between sessions.
installAssetFetchOverride()

// Show loading overlay
const overlay = document.createElement('div')
overlay.id = 'preload-overlay'
overlay.innerHTML = `
  <div class="preload-content">
    <div class="preload-title">Vera</div>
    <div class="preload-spinner"></div>
    <div class="preload-status">Loading assets...</div>
    <div class="preload-bar-track"><div class="preload-bar-fill"></div></div>
  </div>
`
document.body.appendChild(overlay)

const statusEl = overlay.querySelector('.preload-status') as HTMLElement
const fillEl = overlay.querySelector('.preload-bar-fill') as HTMLElement

preloadAssets((p) => {
  const pct = Math.round(p.fraction * 100)
  statusEl.textContent = p.done ? 'Ready' : p.currentAsset
  fillEl.style.width = pct + '%'

  if (p.done) {
    // Mount the app
    const app = createApp(App)
    app.use(createPinia())
    app.mount('#app')

    // Fade out overlay
    overlay.style.opacity = '0'
    setTimeout(() => overlay.remove(), 300)
  }
})
