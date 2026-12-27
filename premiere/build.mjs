/**
 * Monta o plugin do Premiere em premiere/dist/Typos (a pasta que o instalador copia).
 *   npm run premiere:build        só a pasta
 *   npm run premiere:pack         a pasta e o .zip com o instalador
 */
import { build } from 'esbuild'
import { builtinModules } from 'module'
import { promises as fs, existsSync } from 'fs'
import { dirname, join, resolve } from 'path'
import { fileURLToPath } from 'url'
import { lowerColorMix } from './css.mjs'

const here = dirname(fileURLToPath(import.meta.url))
/** o código do Typos que o plugin reaproveita: se o plugin mudar de repositório, muda só esta linha */
const TYPOS = resolve(here, '../src')
const out = join(here, 'dist', 'Typos')
/** a versão do plugin, separada da do Typos: sobe a cada pacote entregue */
const version = '1.0.1'

/** troca um pedaço do código e falha se ele não estiver mais lá (o Typos mudou e o plugin precisa acompanhar) */
const swap = (text, file, from, to) => {
  if (!text.includes(from)) throw new Error(`${file} mudou: não achei "${from}"`)
  return text.split(from).join(to)
}

const typos = {
  name: 'typos',
  setup(b) {
    const shim = (n) => join(here, 'src/shim', n)
    b.onResolve({ filter: /^@typos\// }, (a) => b.resolve('./' + a.path.slice(7), { resolveDir: TYPOS, kind: a.kind }))
    b.onResolve({ filter: /^electron$/ }, () => ({ path: shim('electron.ts') }))
    b.onResolve({ filter: /^\.\/(updater|spell)$/ }, (a) => (a.importer === join(TYPOS, 'main/index.ts') ? { path: shim(a.path.slice(2) + '.ts') } : undefined))
    b.onResolve({ filter: /\?(raw|url)/ }, (a) => ({ path: resolve(a.resolveDir, a.path.split('?')[0]), namespace: a.path.includes('?raw') ? 'texto' : 'endereco' }))
    b.onLoad({ filter: /.*/, namespace: 'texto' }, async (a) => ({ contents: await fs.readFile(a.path, 'utf8'), loader: 'text' }))
    b.onLoad({ filter: /.*/, namespace: 'endereco' }, async (a) => ({ contents: await fs.readFile(a.path), loader: 'dataurl' }))

    // o processo principal fala com a internet pelo Node (no painel, o fetch é o do navegador)
    b.onLoad({ filter: /[\\/]src[\\/]main[\\/][^\\/]+\.ts$/ }, async (a) => {
      let text = await fs.readFile(a.path, 'utf8')
      if (/\bfetch\(/.test(text)) text = `import { nodeFetch as fetch } from '${shim('fetch.ts').replace(/\\/g, '/')}'\n` + text
      if (a.path.endsWith('whisper.ts')) text = `import { fromWeb } from '${shim('fetch.ts').replace(/\\/g, '/')}'\n` + swap(text, 'main/whisper.ts', 'Readable.fromWeb(', 'fromWeb(')
      // o SDK da Anthropic acha que está num site; a chave fica no PC do autor, como no Typos
      if (a.path.endsWith('ai.ts')) text = swap(text, 'main/ai.ts', 'new Anthropic({ apiKey })', 'new Anthropic({ apiKey, dangerouslyAllowBrowser: true })')
      return { contents: text, loader: 'ts' }
    })
    b.onLoad({ filter: /[\\/]renderer[\\/]src[\\/]lib\.ts$/ }, async (a) => ({
      contents: swap(await fs.readFile(a.path, 'utf8'), 'renderer/src/lib.ts', "'rs://local/'", '(globalThis as any).__typosFiles'),
      loader: 'ts'
    }))
    // no Premiere não tem roteiro: o estilo escolhido é o dos blocos novos
    b.onLoad({ filter: /[\\/]style[\\/]StyleStudio\.tsx$/ }, async (a) => ({
      contents: swap(await fs.readFile(a.path, 'utf8'), 'style/StyleStudio.tsx', 'neste roteiro', 'nos blocos novos'),
      loader: 'tsx'
    }))
  }
}

// o ExtendScript lê acento cru conforme o Windows de cada um: vai tudo escapado
const hostCode = (await fs.readFile(join(here, 'host/host.jsx'), 'utf8')).replace(/[^\x00-\x7f]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))

await fs.rm(join(here, 'dist'), { recursive: true, force: true })
await fs.mkdir(out, { recursive: true })
await build({
  entryPoints: { panel: join(here, 'src/boot.ts') },
  outdir: out,
  bundle: true,
  format: 'iife',
  platform: 'browser',
  // CEP 11 (Premiere 2023 e 2024): Chromium 88 e Node 15; CEP 12 (2025 em diante): Chromium 99 e Node 17
  target: ['chrome88'],
  external: [...builtinModules, ...builtinModules.map((m) => 'node:' + m)],
  define: { 'process.env.NODE_ENV': '"production"', PLUGIN_VERSION: JSON.stringify(version), HOST_CODE: JSON.stringify(hostCode) },
  loader: { '.png': 'dataurl', '.svg': 'dataurl', '.woff2': 'dataurl' },
  jsx: 'automatic',
  minify: true,
  keepNames: true,
  legalComments: 'none',
  logLevel: 'warning',
  plugins: [typos]
})

const css = join(out, 'panel.css')
await fs.writeFile(css, lowerColorMix(await fs.readFile(css, 'utf8')))
await fs.copyFile(join(here, 'index.html'), join(out, 'index.html'))
await fs.mkdir(join(out, 'CSXS'), { recursive: true })
await fs.writeFile(join(out, 'CSXS/manifest.xml'), (await fs.readFile(join(here, 'CSXS/manifest.xml'), 'utf8')).replaceAll('{{version}}', version))

const size = (await fs.stat(join(out, 'panel.js'))).size
console.log(`plugin ${version} em ${out} (${(size / 1e6).toFixed(1)} MB de código)`)

if (process.argv.includes('--pack')) {
  const { pack } = await import('./pack.mjs')
  if (!existsSync(join(here, 'install'))) throw new Error('falta a pasta install')
  await pack(here, version)
}
