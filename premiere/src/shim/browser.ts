import { spawn, type ChildProcess } from 'child_process'
import { existsSync, promises as fs, mkdtempSync, readFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { pathToFileURL } from 'url'
import { decodePng, resizeRaw, type Raw } from './png'

/**
 * O navegador invisível que toca as animações. O painel do Premiere não abre janelas próprias, então o
 * Edge (que todo Windows tem) ou o Chrome roda escondido, com perfil descartável e sem internet, e o
 * plugin fala com ele pelo protocolo do DevTools.
 */

let chosen = ''
/** navegador escolhido na mão nos Ajustes (vazio = procura sozinho) */
export function setBrowserPath(p: string) {
  if (p === chosen) return
  chosen = p
  closeBrowser()
}

export function findBrowser(): string | null {
  const env = process.env
  const roots = [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA].filter((x): x is string => !!x)
  const tails = [
    ['Microsoft', 'Edge', 'Application', 'msedge.exe'],
    ['Google', 'Chrome', 'Application', 'chrome.exe'],
    ['BraveSoftware', 'Brave-Browser', 'Application', 'brave.exe']
  ]
  const list = [chosen, env.TYPOS_BROWSER ?? '', ...tails.flatMap((t) => roots.map((r) => join(r, ...t)))]
  return list.find((p) => p && existsSync(p)) ?? null
}

type Msg = { id?: number; method?: string; params?: any; result?: any; error?: { message: string }; sessionId?: string }

interface Transport {
  send: (text: string) => void
  onMessage: (cb: (m: Msg) => void) => void
  onClose: (cb: () => void) => void
}

/** conversa pelos canais 3 e 4 do processo (mensagens separadas por um byte zero); nenhuma porta fica aberta */
function pipeTransport(p: ChildProcess): Transport {
  const w = p.stdio[3] as NodeJS.WritableStream
  const r = p.stdio[4] as NodeJS.ReadableStream
  let onMsg: (m: Msg) => void = () => null
  let parts: Buffer[] = []
  w.on('error', () => null)
  r.on('error', () => null)
  r.on('data', (chunk: Buffer) => {
    let from = 0
    for (let z = chunk.indexOf(0); z >= 0; z = chunk.indexOf(0, from)) {
      parts.push(chunk.subarray(from, z))
      const text = Buffer.concat(parts).toString('utf8')
      parts = []
      from = z + 1
      onMsg(JSON.parse(text))
    }
    if (from < chunk.length) parts.push(chunk.subarray(from))
  })
  return { send: (t) => void w.write(t + '\0'), onMessage: (cb) => (onMsg = cb), onClose: (cb) => void p.once('exit', cb) }
}

/** reserva, se os canais não funcionarem neste PC: uma porta sorteada, só neste computador */
async function socketTransport(p: ChildProcess, profile: string): Promise<Transport> {
  const file = join(profile, 'DevToolsActivePort')
  const until = Date.now() + 15000
  while (!existsSync(file)) {
    if (Date.now() > until || p.exitCode !== null) throw new Error('o navegador não abriu')
    await sleep(100)
  }
  await sleep(50)
  const [port, path] = readFileSync(file, 'utf8').split(/\r?\n/)
  const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`)
  await new Promise<void>((ok, no) => {
    ws.onopen = () => ok()
    ws.onerror = () => no(new Error('o navegador não respondeu'))
  })
  return {
    send: (t) => ws.send(t),
    onMessage: (cb) => (ws.onmessage = (e) => cb(JSON.parse(String(e.data)))),
    onClose: (cb) => void p.once('exit', cb)
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

export class Browser {
  private seq = 0
  private waiting = new Map<number, { ok: (v: any) => void; no: (e: Error) => void }>()
  private listeners = new Map<string, (method: string, params: any) => void>()
  dead = false

  constructor(
    private proc: ChildProcess,
    private io: Transport,
    private profile: string
  ) {
    io.onMessage((m) => {
      if (m.id !== undefined) {
        const w = this.waiting.get(m.id)
        this.waiting.delete(m.id)
        if (m.error) w?.no(new Error(m.error.message))
        else w?.ok(m.result)
      } else if (m.method) this.listeners.get(m.sessionId ?? '')?.(m.method, m.params)
    })
    io.onClose(() => this.gone())
  }

  private gone() {
    if (this.dead) return
    this.dead = true
    for (const w of this.waiting.values()) w.no(new Error('O navegador que grava a animação fechou no meio.'))
    this.waiting.clear()
    // o Windows solta os arquivos do perfil um pouco depois de o processo sair
    setTimeout(() => void fs.rm(this.profile, { recursive: true, force: true }).catch(() => null), 1500)
  }

  send(method: string, params: object = {}, sessionId?: string, timeoutMs = 60000): Promise<any> {
    if (this.dead) return Promise.reject(new Error('O navegador que grava a animação fechou no meio.'))
    const id = ++this.seq
    return new Promise((ok, no) => {
      const timer = setTimeout(() => {
        this.waiting.delete(id)
        no(new Error(`O navegador que grava a animação não respondeu (${method}).`))
      }, timeoutMs)
      const done = () => clearTimeout(timer)
      this.waiting.set(id, { ok: (v) => (done(), ok(v)), no: (e) => (done(), no(e)) })
      this.io.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }))
    })
  }

  on(sessionId: string, cb: (method: string, params: any) => void) {
    this.listeners.set(sessionId, cb)
  }
  off(sessionId: string) {
    this.listeners.delete(sessionId)
  }

  close() {
    if (!this.dead) this.send('Browser.close', {}, undefined, 3000).catch(() => this.proc.kill())
  }
}

const FLAGS = [
  '--headless=new',
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-extensions',
  '--disable-sync',
  '--disable-background-networking',
  '--disable-component-update',
  '--disable-features=Translate,MediaRouter,OptimizationHints',
  '--disable-background-timer-throttling',
  '--disable-backgrounding-occluded-windows',
  '--disable-renderer-backgrounding',
  '--hide-scrollbars',
  '--mute-audio',
  '--force-color-profile=srgb',
  // cada quadro espera duas pinturas: sem o teto de 60 Hz elas vêm na hora
  '--disable-gpu-vsync',
  '--disable-frame-rate-limit',
  // sem internet: a animação tem que ser autocontida (e não vaza nada)
  '--proxy-server=127.0.0.1:9',
  '--proxy-bypass-list=<-loopback>',
  '--host-resolver-rules=MAP * ~NOTFOUND',
  '--force-webrtc-ip-handling-policy=disable_non_proxied_udp'
]

async function launch(mode: 'pipe' | 'port'): Promise<Browser> {
  const exe = findBrowser()
  if (!exe) throw new Error('Não achei o Edge nem o Chrome neste PC. Aponte o navegador em Ajustes → Gravação.')
  const profile = mkdtempSync(join(tmpdir(), 'typos-motion-'))
  const args = [...FLAGS, `--user-data-dir=${profile}`]
  if (mode === 'pipe') args.push('--remote-debugging-pipe')
  else args.push('--remote-debugging-port=0', '--remote-allow-origins=*')
  if (process.platform === 'linux') args.push('--no-sandbox')
  const p = spawn(exe, [...args, 'about:blank'], { windowsHide: true, stdio: mode === 'pipe' ? ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] : 'ignore' })
  let failed: Error | null = null
  p.on('error', (e) => (failed = e))
  try {
    const io = mode === 'pipe' ? pipeTransport(p) : await socketTransport(p, profile)
    const b = new Browser(p, io, profile)
    await b.send('Browser.getVersion', {}, undefined, 15000)
    return b
  } catch (e) {
    p.kill()
    void fs.rm(profile, { recursive: true, force: true }).catch(() => null)
    throw new Error(`O navegador (${exe}) não abriu pra gravar a animação: ${(failed ?? (e as Error)).message}`)
  }
}

let current: Promise<Browser> | null = null
let idle: ReturnType<typeof setTimeout> | null = null
let pages = 0

async function browser(): Promise<Browser> {
  const b = await current?.catch(() => null)
  if (b && !b.dead) return b
  current = launch('pipe').catch(() => launch('port'))
  current.catch(() => (current = null))
  return current
}

export function closeBrowser() {
  void current?.then((b) => b.close()).catch(() => null)
  current = null
}

/** sem página aberta por um tempo: fecha o navegador (não fica ocupando memória com o Premiere aberto) */
function rest() {
  if (idle) clearTimeout(idle)
  idle = pages ? null : setTimeout(closeBrowser, 90000)
}

/** o pedaço do NativeImage do Electron que a gravação do Typos usa */
class Frame {
  constructor(private raw: () => Raw, private size: { width: number; height: number }) {}
  isEmpty() {
    return false
  }
  getSize() {
    return this.size
  }
  toBitmap() {
    return this.raw().data
  }
  resize(o: { width?: number; height?: number }) {
    const r = this.raw()
    const w = o.width ?? Math.round((r.width * (o.height ?? r.height)) / r.height)
    const h = o.height ?? Math.round((r.height * w) / r.width)
    const s = resizeRaw(r, w, h)
    return new Frame(() => s, { width: w, height: h })
  }
}

type Opts = { width?: number; height?: number; webPreferences?: { offscreen?: boolean | { deviceScaleFactor?: number }; zoomFactor?: number } }

/** uma "janela" invisível: o pedaço do BrowserWindow do Electron que o Typos usa pra tocar e gravar HTML */
export class HiddenWindow {
  private w: number
  private h: number
  private scale: number
  private zoom: number
  private page: Promise<{ b: Browser; session: string; target: string }>
  private paint: ((e: object, dirty: object, img: Frame) => void) | null = null
  private last: Frame | null = null
  private gone = false
  private applied = ''
  private loaded: (() => void) | null = null
  readonly webContents: {
    on: (ev: string, cb: (...a: any[]) => void) => void
    setFrameRate: (n: number) => void
    setZoomFactor: (z: number) => void
    executeJavaScript: (code: string) => Promise<any>
    invalidate: () => void
    isDestroyed: () => boolean
    send: () => void
  }

  constructor(o: Opts) {
    this.w = o.width ?? 800
    this.h = o.height ?? 600
    const off = o.webPreferences?.offscreen
    this.scale = typeof off === 'object' ? (off.deviceScaleFactor ?? 1) : 1
    this.zoom = o.webPreferences?.zoomFactor ?? 1
    pages++
    rest()
    this.page = this.open()
    this.page.catch(() => null)
    this.webContents = {
      on: (ev, cb) => {
        if (ev === 'paint') this.paint = cb
      },
      setFrameRate: () => null,
      setZoomFactor: (z) => {
        this.zoom = z
      },
      executeJavaScript: (code) => this.run(code),
      invalidate: () => void this.repaint(),
      isDestroyed: () => this.gone,
      send: () => null
    }
  }

  private async open() {
    const b = await browser()
    const { targetId } = await b.send('Target.createTarget', { url: 'about:blank' })
    const { sessionId } = await b.send('Target.attachToTarget', { targetId, flatten: true })
    b.on(sessionId, (m) => m === 'Page.loadEventFired' && this.loaded?.())
    await b.send('Page.enable', {}, sessionId)
    return { b, session: sessionId as string, target: targetId as string }
  }

  private async cdp(method: string, params: object = {}) {
    const { b, session } = await this.page
    return b.send(method, params, session)
  }

  /** a página vê (tamanho ÷ zoom) pontos e desenha zoom × escala pixels em cada um, como o zoom do Electron */
  private async metrics() {
    const now = `${this.w}|${this.h}|${this.zoom}`
    if (now === this.applied) return
    this.applied = now
    await this.cdp('Emulation.setDeviceMetricsOverride', {
      width: Math.ceil(this.w / this.zoom - 1e-6),
      height: Math.ceil(this.h / this.zoom - 1e-6),
      deviceScaleFactor: this.scale * this.zoom,
      mobile: false
    })
  }

  setContentSize(w: number, h: number) {
    this.w = w
    this.h = h
  }
  getContentSize() {
    return [this.w, this.h]
  }

  async loadFile(path: string) {
    await this.metrics()
    const done = new Promise<void>((ok) => (this.loaded = ok))
    const r = await this.cdp('Page.navigate', { url: pathToFileURL(path).href })
    if (r.errorText) throw new Error('A animação não abriu: ' + r.errorText)
    await Promise.race([done, sleep(30000)])
  }

  private async run(code: string) {
    // o zoom pode ter mudado depois de carregar (setZoomFactor): vale antes de qualquer medida
    await this.metrics()
    const r = await this.cdp('Runtime.evaluate', { expression: code, awaitPromise: true, returnByValue: true, userGesture: true })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
    // andou o relógio da animação: fotografa já, pra o quadro ser sempre o deste instante
    if (this.paint && code.includes('__typosStep(')) await this.shoot()
    return r.result?.value
  }

  private async shoot() {
    try {
      const shot = await this.cdp('Page.captureScreenshot', {
        format: 'png',
        optimizeForSpeed: true,
        clip: { x: 0, y: 0, width: this.w / this.zoom, height: this.h / this.zoom, scale: 1 }
      })
      const png = Buffer.from(shot.data, 'base64')
      let raw: Raw | null = null
      this.last = new Frame(() => (raw ??= decodePng(png)), { width: png.readUInt32BE(16), height: png.readUInt32BE(20) })
    } catch (e) {
      // o quadro falhou: quem grava descobre ao pedir os pixels, em vez de repetir o quadro anterior
      const size = this.last?.getSize() ?? { width: this.w, height: this.h }
      this.last = new Frame(() => {
        throw e
      }, size)
    }
  }

  private async repaint() {
    if (!this.last) await this.shoot()
    if (this.last && !this.gone) this.paint?.({}, {}, this.last)
  }

  isDestroyed() {
    return this.gone
  }

  destroy() {
    if (this.gone) return
    this.gone = true
    pages--
    rest()
    void this.page
      .then(({ b, session, target }) => {
        b.off(session)
        return b.send('Target.closeTarget', { targetId: target }, undefined, 5000)
      })
      .catch(() => null)
  }
}
