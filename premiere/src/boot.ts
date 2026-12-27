import './shim/prelude'
import { join } from 'path'
import { mkdirSync } from 'fs'
import { serveFiles } from './shim/files'
import { plugDir } from './shim/paths'
import { cep, loadHost } from './host'

/**
 * Abertura do painel. A ordem importa: o servidor de arquivos, o "processo principal" do Typos, o
 * preload (que cria window.api) e só então a tela, que lê window.api ao ser carregada.
 */
async function start() {
  mkdirSync(plugDir(), { recursive: true })
  const g = globalThis as unknown as { __typosFiles: string }
  g.__typosFiles = await serveFiles()
  const { setThumbSource } = await import('./shim/electron')
  setThumbSource((p: string) => g.__typosFiles + encodeURIComponent(p))
  await import('@typos/main/index')
  await import('@typos/preload/index')

  const root = cep()?.getSystemPath('extension')
  if (root) await loadHost(join(root, 'host', 'host.jsx').replace(/\\/g, '/')).catch(() => null)

  const { config, setConfig } = await import('./config')
  const { setBrowserPath } = await import('./shim/browser')
  setBrowserPath(config().browser)
  const { followSequence } = await import('./motion')
  followSequence()
  const { firstRun, shareWhisper } = await import('./importTypos')
  await shareWhisper()
  let welcome = ''
  if (!config().imported) {
    const n = await firstRun()
    await setConfig({ imported: true })
    if (n) welcome = n === 1 ? 'O estilo treinado no Typos já está aqui.' : `Os ${n} estilos do Typos já estão aqui.`
  }
  const { mount } = await import('./screen')
  mount(welcome)
}

start().catch((e: Error) => {
  const el = document.getElementById('root')!
  el.className = 'pp-dead'
  el.textContent = 'O painel do Typos não abriu: ' + (e?.stack ?? e)
})
