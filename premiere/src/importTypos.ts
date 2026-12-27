import { existsSync, promises as fs } from 'fs'
import { dirname, join, relative, resolve, sep } from 'path'
import { listFiles, readJson, writeJson } from '@typos/main/fsx'
import { migrateFormat, uid, type Format } from '@typos/renderer/src/lib'
import { loadSettings, saveSettings } from '@typos/main/settings'
import { plugDir, typosDir } from './shim/paths'

/**
 * Traz os estilos treinados no Typos. São cópias de verdade, com as imagens de referência junto: dá pra
 * editar, renomear e excluir aqui sem mexer no Typos, e o contrário também.
 */

/** o que fazer com um estilo que já existe no plugin */
export type OnClash = 'trocar' | 'copia' | 'pular'

export interface Source {
  /** de onde vieram ("Typos deste PC" ou o arquivo) */
  label: string
  formats: Format[]
  /** copia pro plugin um arquivo que o estilo usa e devolve o caminho novo */
  bring: (path: string) => Promise<string>
  /** a pasta do estilo no Typos (memória dos assets), se tiver */
  folder?: string
}

const TOKEN = '{{userData}}'

/** todo texto do estilo que é um caminho dentro da pasta do Typos vira o caminho da cópia */
async function mapPaths<T>(v: T, f: (p: string) => Promise<string>): Promise<T> {
  if (typeof v === 'string') return (await f(v)) as T
  if (Array.isArray(v)) return (await Promise.all(v.map((x) => mapPaths(x, f)))) as T
  if (v && typeof v === 'object') {
    const out: Record<string, unknown> = {}
    for (const [k, x] of Object.entries(v)) out[k] = await mapPaths(x, f)
    return out as T
  }
  return v
}

/** o pedaço do caminho depois de `root`, só se ele está mesmo dentro */
export function insideOf(root: string, path: string): string | null {
  const flat = (s: string) => s.replace(/[\\/]+/g, '/').replace(/\/$/, '')
  const r = flat(root)
  const p = flat(path)
  if (!p.toLowerCase().startsWith(r.toLowerCase() + '/')) return null
  const rel = p.slice(r.length + 1)
  return rel.split('/').some((x) => x === '..') ? null : rel
}

/** os estilos do Typos instalado neste PC; null se ele não está aqui */
export async function typosHere(): Promise<Source | null> {
  const root = typosDir()
  const formats = await readJson<Format[] | null>(join(root, 'formats.json'), null)
  if (!Array.isArray(formats) || !formats.length) return null
  return {
    label: 'Typos deste PC',
    formats: formats.map(migrateFormat),
    folder: join(root, 'estilos'),
    async bring(path) {
      const rel = insideOf(root, path)
      if (!rel) return path
      const src = join(root, rel)
      const dest = join(plugDir(), rel)
      const [a, b] = await Promise.all([fs.stat(src).catch(() => null), fs.stat(dest).catch(() => null)])
      if (!a?.isFile()) return b ? dest : path
      if (!b || b.size !== a.size) {
        await fs.mkdir(dirname(dest), { recursive: true })
        await fs.copyFile(src, dest)
      }
      return dest
    }
  }
}

/** os estilos de um arquivo .typosprefs (Typos → Configurações → Exportar preferências) */
export async function fromPrefs(file: string): Promise<Source> {
  const bundle = JSON.parse(await fs.readFile(file, 'utf8'))
  if (bundle?.typosPrefs !== 1) throw new Error('Esse arquivo não é de preferências do Typos.')
  const formats = JSON.parse(bundle.texts?.['formats.json'] ?? '[]') as Format[]
  if (!formats.length) throw new Error('Não tem nenhum estilo nesse arquivo.')
  const files = new Map(Object.entries<string>(bundle.files ?? {}).map(([k, v]) => [k.replace(/\\/g, '/').toLowerCase(), v]))
  return {
    label: file,
    formats: formats.map(migrateFormat),
    async bring(path) {
      if (!path.startsWith(TOKEN)) return path
      const rel = insideOf(TOKEN, path)
      const dest = rel ? resolve(plugDir(), rel) : ''
      const b64 = rel ? files.get(rel.toLowerCase()) : undefined
      if (!rel || !b64 || !dest.startsWith(resolve(plugDir()) + sep)) return path
      await fs.mkdir(dirname(dest), { recursive: true })
      await fs.writeFile(dest, Buffer.from(b64, 'base64'))
      return dest
    }
  }
}

const formatsFile = () => join(plugDir(), 'formats.json')

/** põe os estilos escolhidos no plugin e devolve a lista nova */
export async function importStyles(src: Source, ids: string[], clash: OnClash, have: Format[]): Promise<{ formats: Format[]; added: number }> {
  let out = [...have]
  let added = 0
  for (const f of src.formats.filter((x) => ids.includes(x.id))) {
    const at = out.findIndex((x) => x.id === f.id)
    if (at >= 0 && clash === 'pular') continue
    const copy = await mapPaths(f, src.bring)
    if (at >= 0 && clash === 'copia') {
      copy.id = uid()
      copy.name = `${f.name} (do Typos)`
    }
    if (src.folder && existsSync(join(src.folder, f.id)))
      for (const p of await listFiles(join(src.folder, f.id))) {
        const dest = join(plugDir(), 'estilos', copy.id, relative(join(src.folder, f.id), p))
        await fs.mkdir(dirname(dest), { recursive: true })
        await fs.copyFile(p, dest)
      }
    if (at >= 0 && clash === 'trocar') out = out.map((x, i) => (i === at ? copy : x))
    else out = [...out, copy]
    added++
  }
  await fs.mkdir(plugDir(), { recursive: true })
  await writeJson(formatsFile(), out)
  return { formats: out, added }
}

/**
 * Primeira abertura: os estilos já entram sozinhos, e as conexões de IA, o ffmpeg e o modelo do Whisper
 * escolhidos no Typos passam a valer aqui também (cópia neste PC; nada sai dele).
 */
export async function firstRun(): Promise<number> {
  await fs.mkdir(plugDir(), { recursive: true })
  const theirs = await readJson<Record<string, unknown>>(join(typosDir(), 'settings.json'), {})
  const mine = (await loadSettings()) as unknown as Record<string, unknown>
  const keep = ['ai', 'elevenLabsKey', 'ffmpegPath', 'ytdlpPath', 'whisperModel', 'whisperParallel', 'motionEncoder', 'motionBlur', 'aePath']
  const patch = Object.fromEntries(keep.filter((k) => mine[k] === undefined && theirs[k] !== undefined).map((k) => [k, theirs[k]]))
  if (Object.keys(patch).length) await saveSettings(patch)
  if (existsSync(formatsFile())) return 0
  const src = await typosHere()
  if (!src) return 0
  return (await importStyles(src, src.formats.map((f) => f.id), 'trocar', [])).added
}

/** os modelos do Whisper que o Typos já baixou (até 3 GB) servem aqui sem baixar nem copiar de novo */
export async function shareWhisper() {
  const theirs = join(typosDir(), 'whisper')
  const mine = join(plugDir(), 'whisper')
  if (existsSync(theirs) && !existsSync(mine)) await fs.symlink(theirs, mine, 'junction').catch(() => null)
}
