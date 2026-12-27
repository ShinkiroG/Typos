import { createRoot } from 'react-dom/client'
import '@typos/renderer/src/styles.css'
import '@typos/renderer/src/timeline.css'
import '@typos/renderer/src/features.css'
import '@typos/renderer/src/montage/montage.css'
import '@typos/renderer/src/style/studio.css'
import '@typos/renderer/src/hud.css'
import './panel.css'
import { api } from '@typos/renderer/src/lib'
import { App } from './App'
import { closeBrowser } from './shim/browser'
import { cep } from './host'

/**
 * Com o cursor num campo de texto, as teclas são do painel: sem este pedido o Premiere usa as letras como
 * atalhos (V, C, B…) e o Ctrl+V não chega aqui.
 */
function keepKeys() {
  const c = cep()
  if (!c?.registerKeyEventsInterest) return
  const all: object[] = []
  for (const keyCode of [8, 13, 32, 35, 36, 37, 38, 39, 40, 46, ...Array.from({ length: 43 }, (_, i) => 48 + i), 186, 187, 188, 189, 190, 191, 192, 219, 220, 221, 222])
    for (const mod of [{}, { shiftKey: true }, { ctrlKey: true }, { ctrlKey: true, shiftKey: true }]) all.push({ keyCode, ...mod })
  const mine = JSON.stringify(all)
  const typing = (t: EventTarget | null) => t instanceof HTMLElement && t.matches('textarea, input:not([type=checkbox]):not([type=range]), [contenteditable]')
  document.addEventListener('focusin', (e) => c.registerKeyEventsInterest!(typing(e.target) ? mine : '[]'))
  document.addEventListener('focusout', () => c.registerKeyEventsInterest!('[]'))
}

export function mount(welcome: string) {
  window.addEventListener('error', (e) => api.logError(`${e.message} (${e.filename}:${e.lineno})`))
  window.addEventListener('unhandledrejection', (e) => api.logError('promessa: ' + String(e.reason?.stack ?? e.reason)))
  // fechou o painel: o navegador escondido não fica aberto
  window.addEventListener('beforeunload', closeBrowser)
  // um arquivo solto fora de um campo não pode tomar o lugar do painel
  for (const ev of ['dragover', 'drop'] as const) window.addEventListener(ev, (e) => e.preventDefault())
  keepKeys()
  createRoot(document.getElementById('root')!).render(<App welcome={welcome} />)
}
