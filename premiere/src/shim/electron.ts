import { spawn } from 'child_process'
import { existsSync } from 'fs'
import { extname, resolve } from 'path'
import { HiddenWindow } from './browser'
import { osPath } from './paths'

/**
 * O lugar do Electron no painel do Premiere: as mesmas peças que o Typos usa (pedidos entre a tela e o
 * processo principal, janelas de escolher arquivo, pastas), ligadas ao CEP e ao Node que vem nele.
 * Assim o treino de estilo, a IA, o Whisper e a gravação são o próprio código do Typos.
 */

type Listener = (e: any, ...args: any[]) => void

/** fila de ouvintes por canal */
class Bus {
  private map = new Map<string, Listener[]>()
  on(ch: string, f: Listener) {
    this.map.set(ch, [...(this.map.get(ch) ?? []), f])
  }
  off(ch: string, f: Listener) {
    this.map.set(ch, (this.map.get(ch) ?? []).filter((x) => x !== f))
  }
  clear(ch: string) {
    this.map.delete(ch)
  }
  emit(ch: string, e: unknown, args: unknown[]) {
    for (const f of this.map.get(ch) ?? []) f(e, ...args)
  }
}

const toMain = new Bus()
const toScreen = new Bus()
const handlers = new Map<string, (e: any, ...args: any[]) => any>()

/** a tela e o principal não dividem objetos (no Typos cada um tem os seus) */
function copy<T>(v: T): T {
  if (Array.isArray(v)) return v.map(copy) as T
  if (v && typeof v === 'object' && Object.getPrototypeOf(v) === Object.prototype) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, copy(x)])) as T
  return v
}

/** o painel, visto pelo principal (e.sender e getAllWindows) */
const screenContents = {
  isDestroyed: () => false,
  send: (ch: string, ...args: unknown[]) => void setTimeout(() => toScreen.emit(ch, {}, args.map(copy)), 0),
  reload: () => window.location.reload(),
  cut: () => document.execCommand('cut'),
  copy: () => document.execCommand('copy'),
  paste: () => document.execCommand('paste'),
  pasteAndMatchStyle: () => document.execCommand('paste')
}
const event = { sender: screenContents }
const screenWindow = { isDestroyed: () => false, webContents: screenContents }

export const ipcMain = {
  handle: (ch: string, f: (e: any, ...args: any[]) => any) => void handlers.set(ch, f),
  on: (ch: string, f: Listener) => toMain.on(ch, f),
  once: (ch: string, f: Listener) => {
    const g: Listener = (...a) => {
      toMain.off(ch, g)
      f(...a)
    }
    toMain.on(ch, g)
  },
  removeListener: (ch: string, f: Listener) => toMain.off(ch, f)
}

export const ipcRenderer = {
  invoke: async (ch: string, ...args: unknown[]) => {
    const f = handlers.get(ch)
    if (!f) throw new Error(`pedido desconhecido: ${ch}`)
    return copy(await f(event, ...args.map(copy)))
  },
  send: (ch: string, ...args: unknown[]) => toMain.emit(ch, event, args.map(copy)),
  on: (ch: string, f: Listener) => toScreen.on(ch, f),
  removeListener: (ch: string, f: Listener) => toScreen.off(ch, f),
  removeAllListeners: (ch: string) => toScreen.clear(ch)
}

export const contextBridge = { exposeInMainWorld: (name: string, api: unknown) => void ((window as any)[name] = api) }
export const webUtils = { getPathForFile: (f: File) => (f as File & { path?: string }).path ?? '' }

const never = new Promise<void>(() => null)
export const app = {
  getPath: osPath,
  getVersion: () => PLUGIN_VERSION,
  getAppPath: () => __dirname,
  isPackaged: true,
  // a janela do Typos nasce no whenReady; aqui a tela é o painel
  whenReady: () => never,
  on: () => null,
  quit: () => null
}

// ---------- abrir e escolher arquivos ----------
type OpenOpts = { title?: string; defaultPath?: string; properties?: string[]; filters?: { extensions: string[] }[] }
type SaveOpts = { title?: string; defaultPath?: string; filters?: { extensions: string[] }[] }

const cepFs = () => (window as any).cep?.fs
/** o CEP devolve caminhos com / também no Windows */
const native = (p: string) => (process.platform === 'win32' ? resolve(p) : p)
const lastArg = <T,>(a: unknown[]) => a[a.length - 1] as T

export const dialog = {
  async showOpenDialog(...a: unknown[]) {
    const o = lastArg<OpenOpts>(a)
    const p = o.properties ?? []
    const ext = o.filters?.flatMap((f) => f.extensions).filter((x) => x !== '*') ?? []
    const r = cepFs().showOpenDialogEx(p.includes('multiSelections'), p.includes('openDirectory'), o.title ?? 'Abrir', o.defaultPath ?? '', ext)
    const filePaths = ((r?.data ?? []) as string[]).filter(Boolean).map(native)
    return { canceled: !filePaths.length, filePaths }
  },
  async showSaveDialog(...a: unknown[]) {
    const o = lastArg<SaveOpts>(a)
    const ext = o.filters?.flatMap((f) => f.extensions) ?? []
    const at = o.defaultPath ?? ''
    const cut = Math.max(at.lastIndexOf('/'), at.lastIndexOf('\\'))
    const r = cepFs().showSaveDialogEx(o.title ?? 'Salvar', at.slice(0, Math.max(0, cut)), ext, at.slice(cut + 1))
    let filePath = r?.data ? native(String(r.data)) : ''
    if (filePath && ext[0] && !extname(filePath)) filePath += '.' + ext[0]
    return { canceled: !filePath, filePath }
  },
  showMessageBox: async () => ({ response: 0 })
}

const run = (file: string, args: string[], env = process.env) =>
  new Promise<number>((ok) => {
    const p = spawn(file, args, { windowsHide: true, env })
    p.on('error', () => ok(-1))
    p.on('close', (c) => ok(c ?? -1))
  })

export const shell = {
  async openPath(p: string) {
    if (!existsSync(p)) return 'o arquivo não existe'
    // o explorer abre com o programa padrão (e devolve código 1 mesmo quando dá certo)
    spawn('explorer.exe', [p], { detached: true }).on('error', () => null)
    return ''
  },
  showItemInFolder(p: string) {
    spawn('explorer.exe', [`/select,"${p}"`], { detached: true, windowsVerbatimArguments: true }).on('error', () => null)
  },
  async openExternal(url: string) {
    if (/^https?:/i.test(url)) (window as any).cep?.util?.openURLInDefaultBrowser(url)
  },
  /** Lixeira do Windows (dá pra recuperar) */
  async trashItem(p: string) {
    const code = await run(
      'powershell.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-Command',
        "$ErrorActionPreference='Stop';Add-Type -AssemblyName Microsoft.VisualBasic;$f=$env:TYPOS_TRASH;if(Test-Path -LiteralPath $f -PathType Container){[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($f,'OnlyErrorDialogs','SendToRecycleBin')}else{[Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($f,'OnlyErrorDialogs','SendToRecycleBin')}"
      ],
      { ...process.env, TYPOS_TRASH: p }
    )
    if (code !== 0) throw new Error('não deu pra mandar pra Lixeira')
  }
}

// ---------- miniaturas ----------
let thumbUrl: (p: string) => string = () => ''
export const setThumbSource = (f: (p: string) => string) => void (thumbUrl = f)

const none = { isEmpty: () => true, toDataURL: () => '', resize: () => none }

export const nativeImage = {
  async createThumbnailFromPath(path: string, size: { width: number; height: number }) {
    if (!/\.(png|jpe?g|webp|gif|bmp)$/i.test(path)) throw new Error('sem miniatura')
    const img = new Image()
    img.crossOrigin = 'anonymous'
    img.src = thumbUrl(path)
    await img.decode()
    const k = Math.min(1, size.width / img.naturalWidth, size.height / img.naturalHeight)
    const c = document.createElement('canvas')
    c.width = Math.max(1, Math.round(img.naturalWidth * k))
    c.height = Math.max(1, Math.round(img.naturalHeight * k))
    const g = c.getContext('2d')!
    g.imageSmoothingQuality = 'high'
    g.drawImage(img, 0, 0, c.width, c.height)
    const url = c.toDataURL('image/png')
    return { isEmpty: () => false, toDataURL: () => url }
  },
  createFromPath: () => none
}

export const protocol = { registerSchemesAsPrivileged: () => null, handle: () => null }
const ses = { webRequest: { onBeforeRequest: () => null }, clearCache: async () => null, clearCodeCaches: async () => null, getCacheSize: async () => 0 }
export const session = { fromPartition: () => ses, defaultSession: ses }

/** o Typos só cria janelas pra gravar animação; "todas as janelas" e "a janela de quem pediu" são o painel */
export class BrowserWindow extends HiddenWindow {
  static getAllWindows = () => [screenWindow]
  static fromWebContents = () => screenWindow
}
