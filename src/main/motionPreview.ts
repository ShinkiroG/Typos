import { BrowserWindow, ipcMain, session, type NativeImage, type WebContents } from 'electron'
import { dirname, join } from 'path'
import { promises as fs, existsSync } from 'fs'
import { createHash } from 'crypto'
import { spawn } from 'child_process'
import { findFfmpeg, run } from './media'
import { partArgs, x264Args, nvencArgs, seekArgs, RGB_TO_YUV, type VLayer } from './compose'
import { loadSettings, saveSettings } from './settings'
import { MOTION_LIB, MOTION_LIB_FILE } from '../shared/motionLib'
import { logTime } from './log'
import { withFx, type GlobalFx } from '../shared/fx'
import { safeName } from './fsx'

/**
 * Prévia de um bloco de instrução: o HTML de motion que a IA escreveu é tocado numa janela
 * invisível com um relógio de mentira (quadro a quadro, sem pressa) e vira um MP4 leve
 * (12 fps, baixa resolução) com o áudio do trecho. Aprovada, a mesma animação é gravada de novo
 * na resolução do projeto e vira um clipe na timeline. O render usa o mesmo motor pros letterings.
 */

export interface PreviewJob {
  /** pasta do projeto: a prévia fica em <projeto>/previas/<bloco> */
  dir: string
  block: string
  html: string
  seconds: number
  width: number
  height: number
  fps: number
  /** áudio do trecho (WAV), já mixado pela Montagem */
  wav?: Uint8Array
  /** arquivos que o HTML usa pelo nome (anexos de insert) */
  files: { src: string; name: string }[]
  /** clipe final (qualidade do projeto) em vez da prévia leve */
  final?: boolean
  /** zoom da página (HTML escrito pro tamanho da prévia, gravado maior) */
  zoom?: number
  /** HTML já salvo (o da prévia aprovada): lê dele em vez de `html` */
  htmlPath?: string
  /** efeitos globais do estilo (camera shake, grão): entram só na gravação, o HTML salvo fica limpo */
  fx?: GlobalFx
}

/**
 * Relógio virtual: performance.now, Date.now, requestAnimationFrame, setTimeout/setInterval e as
 * animações CSS/WAAPI andam só quando o Typos manda (__typosStep). Assim cada quadro sai no tempo
 * certo mesmo que a captura seja lenta.
 */
const CLOCK = `<script>(function(){
var vt=0,last=0,seq=0,raf=[],timers=[],seen=new WeakMap(),T0=Date.now(),realRaf=window.requestAnimationFrame.bind(window),realST=window.setTimeout.bind(window);
// sorteio com semente fixa: a prévia aprovada e o clipe final (gravados em rodadas separadas) saem iguais
var sd=0x9E3779B9;Math.random=function(){sd=(sd+0x6D2B79F5)|0;var t=Math.imul(sd^(sd>>>15),1|sd);t=(t+Math.imul(t^(t>>>7),61|t))^t;return((t^(t>>>14))>>>0)/4294967296};
// erros da animação (script quebrado, arquivo que não carregou): o Typos lê e devolve pra IA corrigir
var errs=window.__typosErrors=[];function note(m){m=String(m||'').slice(0,300);if(m&&errs.length<12&&errs.indexOf(m)<0)errs.push(m)}
window.addEventListener('error',function(e){var t=e.target;if(t&&t!==window&&t.tagName){note('<'+t.tagName.toLowerCase()+'> não carregou: '+(t.getAttribute('src')||t.getAttribute('href')||'?'))}else note((e.message||'erro')+(e.lineno?' (linha '+e.lineno+')':''))},true);
window.addEventListener('unhandledrejection',function(e){note('promessa rejeitada: '+((e.reason&&e.reason.message)||e.reason))});
performance.now=function(){return vt};
Date.now=function(){return T0+vt};
window.requestAnimationFrame=function(cb){var id=++seq;raf.push({id:id,cb:cb});return id};
window.cancelAnimationFrame=function(id){raf=raf.filter(function(r){return r.id!==id})};
function add(cb,ms,args,every){var id=++seq;timers.push({id:id,at:vt+Math.max(0,+ms||0),cb:cb,args:args,every:every});return id}
window.setTimeout=function(cb,ms){return add(cb,ms,[].slice.call(arguments,2),0)};
window.setInterval=function(cb,ms){return add(cb,ms,[].slice.call(arguments,2),Math.max(4,+ms||0))};
window.clearTimeout=window.clearInterval=function(id){timers=timers.filter(function(t){return t.id!==id})};
function call(f,a){try{typeof f==='function'?f.apply(null,a||[]):(0,eval)(String(f))}catch(e){note((e&&e.message)||e);console.error(e)}}
window.__typosStep=function(ms){
  for(var g=0;g<20000;g++){timers.sort(function(a,b){return a.at-b.at});var t=timers[0];if(!t||t.at>ms)break;vt=t.at;if(t.every)t.at+=t.every;else timers.shift();call(t.cb,t.args)}
  vt=ms;var q=raf;raf=[];q.forEach(function(r){call(r.cb,[ms])});
  if(document.getAnimations)document.getAnimations().forEach(function(a){
    if(!seen.has(a))seen.set(a,last);
    try{a.pause();a.currentTime=Math.max(0,ms-seen.get(a))}catch(e){}
  });
  last=ms;
  return seekVideos(ms).then(function(){return new Promise(function(r){realRaf(function(){realRaf(function(){r(true)})})})})};
// todo <video> (ex.: embaixo.mp4, o vídeo que está embaixo do bloco) anda junto com o relógio do bloco
function seekVideos(ms){return Promise.all([].slice.call(document.querySelectorAll('video')).map(function(v){return new Promise(function(r){
  var ok=false,to,done=function(){if(ok)return;ok=true;clearTimeout(to);r(true)};to=realST(done,2000);
  try{v.muted=true;v.autoplay=false;v.loop=false;v.pause();
    var go=function(){var t=ms/1000;if(v.duration&&t>v.duration-0.02)t=Math.max(0,v.duration-0.02);if(Math.abs(v.currentTime-t)<0.0005&&v.readyState>=2)return done();v.addEventListener('seeked',done,{once:true});v.currentTime=t};
    if(v.readyState<1){v.preload='auto';v.addEventListener('loadedmetadata',go,{once:true});v.load&&v.readyState===0&&!v.currentSrc&&v.load()}else go()
  }catch(e){done()}})}))}
})();</script>`

function withClock(html: string, fx?: GlobalFx): string {
  if (fx) return withFx(withClock(html), fx, { after: CLOCK })
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (m) => m + CLOCK)
  if (/<html[^>]*>/i.test(html)) return html.replace(/<html[^>]*>/i, (m) => m + '<head>' + CLOCK + '</head>')
  return '<!doctype html><html><head>' + CLOCK + '</head><body>' + html + '</body></html>'
}

/**
 * Ritmo da janela invisível. Cada quadro gravado espera dois requestAnimationFrame de verdade e uma
 * pintura; a 60 Hz isso dá uns 50 ms por quadro mesmo com a animação parada. 240 é o teto do Electron.
 */
const CAPTURE_HZ = 240

/** a biblioteca de animação do Typos na pasta do motion (o HTML carrega pelo nome; regravada pra ficar na versão do app) */
const putMotionLib = (dir: string) => fs.writeFile(join(dir, MOTION_LIB_FILE), MOTION_LIB, 'utf8').catch(() => null)

/** prévias/clipes em andamento, por bloco (até 2 blocos ao mesmo tempo; o Cancelar vale só pro bloco dele) */
const jobs = new Map<string, { cancel: boolean }>()

/**
 * Gravações de quadros em fila de 1: dois blocos podem esperar o Claude juntos, mas a gravação
 * (janela invisível + PNG + ffmpeg) usa muito a CPU e sai mais rápida uma depois da outra.
 */
let recChain: Promise<unknown> = Promise.resolve()
export function oneAtATime<T>(fn: () => Promise<T>): Promise<T> {
  const p = recChain.then(fn, fn)
  recChain = p.catch(() => null)
  return p
}
let recRunning = 0

/**
 * A placa tem NVENC e o ffmpeg sabe usar? Testa uma vez por ffmpeg, gravando um vídeo minúsculo
 * (apontar outro ffmpeg nas Configurações, ou instalar um depois de abrir o app, testa de novo).
 */
const nvencOk = new Map<string, Promise<boolean>>()
export async function hasNvenc(): Promise<boolean> {
  const ff = await findFfmpeg()
  if (!ff) return false
  let ok = nvencOk.get(ff.ffmpeg)
  if (!ok) {
    ok = run(ff.ffmpeg, ['-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'color=c=black:s=256x256:d=0.2', ...nvencArgs(), '-f', 'null', '-'], { timeoutMs: 20000 }).then(
      (r) => r.code === 0,
      () => false
    )
    nvencOk.set(ff.ffmpeg, ok)
  }
  return ok
}

/** medidas pares (o H.264 em 4:2:0 exige) */
const even = (n: number) => Math.max(16, Math.round(n / 2) * 2)

/**
 * O "palco" de um motion: o HTML com o relógio virtual gravado na pasta de trabalho (junto dos arquivos
 * que ele usa pelo nome) e uma janela invisível, sem internet, do tamanho do vídeo.
 */
async function openStage(o: { out: string; tag: string; html: string; fx?: GlobalFx; files: { src: string; name: string }[]; width: number; height: number; zoom: number; scale?: number }) {
  for (const f of o.files) await fs.copyFile(f.src, join(o.out, safeName(f.name))).catch(() => null)
  const playPath = join(o.out, `_${o.tag}-${Math.random().toString(36).slice(2, 8)}.html`)
  await fs.writeFile(playPath, withClock(o.html, o.fx), 'utf8')
  // sessão própria, sem internet: a animação tem que ser autocontida (e não vaza nada)
  const ses = session.fromPartition('typos-motion-preview')
  ses.webRequest.onBeforeRequest((d, cb) => cb({ cancel: !/^(file|data|blob|about|devtools):/i.test(d.url) }))
  const win = new BrowserWindow({
    show: false,
    width: o.width,
    height: o.height,
    useContentSize: true,
    frame: false,
    enableLargerThanScreen: true,
    webPreferences: { offscreen: o.scale && o.scale > 1 ? { deviceScaleFactor: o.scale } : true, session: ses, sandbox: true, contextIsolation: true, nodeIntegration: false, backgroundThrottling: false, zoomFactor: o.zoom }
  })
  win.setContentSize(o.width, o.height)
  win.webContents.setFrameRate(CAPTURE_HZ)
  return {
    win,
    /** carrega a página e espera as fontes (o zoom só vale depois de carregar) */
    async load(zoom: number) {
      await win.loadFile(playPath)
      win.webContents.setZoomFactor(zoom)
      await win.webContents.executeJavaScript('(document.fonts ? document.fonts.ready : Promise.resolve()).then(() => true)').catch(() => null)
    },
    /** anda o relógio da página até `ms` */
    step: (ms: number) => win.webContents.executeJavaScript(`window.__typosStep && window.__typosStep(${ms.toFixed(3)})`).catch(() => null),
    async close() {
      win.destroy()
      await fs.rm(playPath, { force: true }).catch(() => null)
    }
  }
}

/** encoder do clipe final: o escolhido nas Configurações; GPU sem NVENC disponível cai pra CPU */
async function finalEncoder(): Promise<string[]> {
  const s = await loadSettings()
  if (s.motionEncoder === 'gpu' && (await hasNvenc())) return nvencArgs()
  return x264Args('clip')
}

/** subquadros por quadro do motion blur (1 = sem blur) */
export const blurSubs = (blur?: number) => (blur && blur > 1 ? Math.min(16, Math.round(blur)) : 1)

/** instante (ms) do subquadro k do quadro i: os N subquadros ficam na primeira metade do intervalo do quadro (180°) */
export const subFrameMs = (i: number, k: number, subs: number, fps: number) => ((i + (subs > 1 ? (k / subs) * 0.5 : 0)) * 1000) / fps

/** filtro do ffmpeg que mistura cada grupo de N subquadros num quadro (vazio sem blur) */
export const blurFilter = (subs: number, fps: number) => (subs > 1 ? `tmix=frames=${subs},select='not(mod(n+1,${subs}))',setpts=N/(${fps}*TB),` : '')

export interface HtmlVideoJob {
  /** pasta de trabalho (quadros, HTML tocável e anexos ficam aqui) */
  out: string
  html: string
  seconds: number
  /** tamanho do vídeo (px) */
  width: number
  height: number
  fps: number
  /** zoom da página: o HTML foi escrito pra um tamanho menor e é ampliado sem perder nitidez */
  zoom?: number
  wav?: Uint8Array
  files: { src: string; name: string }[]
  /** arquivo de saída (.mp4) */
  video: string
  /** prévia leve (12 fps, baixa resolução) ou vídeo de entrega (clipe, lettering) */
  quality: 'preview' | 'final'
  /** encoder do vídeo de entrega (args do ffmpeg); vazio = x264 'grain' */
  encoder?: string[]
  /** efeitos globais do estilo por cima do HTML */
  fx?: GlobalFx
  /**
   * Motion blur: cada quadro do vídeo é a média de N subquadros tirados na primeira metade do intervalo
   * dele (obturador de 180°, o do cinema). Custa N vezes o tempo de captura; 0 ou 1 = desligado.
   */
  blur?: number
  onPct?: (pct: number) => void
  cancelled?: () => boolean
}

/** quantos pixels por ponto a página desenha: 1 até Full HD; acima disso (4K), o necessário pra janela caber em Full HD */
export function captureScale(w: number, h: number) {
  const k = Math.min(w, h) / 1080
  return k > 1.01 ? k : 1
}

/** toca o HTML com o relógio virtual numa janela invisível e grava quadro a quadro num MP4 (com o áudio, se tiver) */
export async function htmlToVideo(job: HtmlVideoJob) {
  const ff = await findFfmpeg()
  if (!ff) throw new Error('O ffmpeg não foi encontrado (Configurações → Mídia).')
  const out = job.out
  const W = even(job.width)
  const H = even(job.height)
  const sub = blurSubs(job.blur)
  // acima de Full HD (4K) a janela fica no tamanho Full HD e a página desenha com mais pixels por ponto
  // (deviceScaleFactor): o quadro sai na resolução cheia e nítido, sem depender do tamanho do monitor
  const scale = captureScale(W, H)
  const winW = Math.round(W / scale)
  const winH = Math.round(H / scale)
  let zoom = (job.zoom && job.zoom > 0 ? job.zoom : 1) / scale
  const stage = await openStage({ out, tag: 'tocar', html: job.html, fx: job.fx, files: job.files, width: winW, height: winH, zoom, scale })
  const win = stage.win
  // o Windows não deixa a janela passar do tamanho da tela (ex.: 1080×1920 num monitor de 1080 de altura):
  // se encolheu, grava menor na MESMA proporção (zoom junto) e o ffmpeg amplia, em vez de esticar o quadro
  const [cw, ch] = win.getContentSize()
  if (cw < winW - 1 || ch < winH - 1) {
    const f = Math.min(cw / winW, ch / winH)
    win.setContentSize(Math.max(16, Math.floor(winW * f)), Math.max(16, Math.floor(winH * f)))
    zoom *= f
  }
  let lastImg: NativeImage | null = null
  let waiting: ((img: NativeImage) => void) | null = null
  win.webContents.on('paint', (_e, _dirty, img) => {
    // o primeiro "quadro" às vezes vem vazio (0×0): ignora
    if (img.isEmpty()) return
    lastImg = img
    waiting?.(img)
  })
  /** próximo quadro pintado; se nada mudou na tela até o prazo, o último */
  const nextPaint = (ms: number) =>
    new Promise<NativeImage | null>((resolve) => {
      const t = setTimeout(() => {
        waiting = null
        resolve(lastImg)
      }, ms)
      waiting = (im) => {
        clearTimeout(t)
        waiting = null
        resolve(im)
      }
      win.webContents.invalidate()
    })
  let wav = ''
  if (job.wav?.length) {
    wav = join(out, `audio-${Math.random().toString(36).slice(2, 8)}.wav`)
    await fs.writeFile(wav, job.wav)
  }
  /**
   * ffmpeg lendo os quadros crus (BGRA) pela entrada padrão. Antes cada quadro virava PNG no disco
   * (compressão lenta na thread principal) e o ffmpeg só começava no fim; agora os dois andam juntos.
   */
  const startEncoder = async (size: { width: number; height: number }) => {
    const iw = size.width
    const ih = size.height
    const args = ['-hide_banner', '-y', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'bgra', '-s', `${iw}x${ih}`, '-framerate', String(job.fps * sub), '-i', 'pipe:0']
    if (wav) args.push('-i', wav)
    args.push('-vf', `${blurFilter(sub, job.fps)}scale=${W}:${H}:${RGB_TO_YUV},format=yuv420p`)
    // prévia: leve e rápida; clipe e lettering: qualidade de entrega (o grão do fundo tem que sobreviver)
    if (job.quality === 'preview') args.push('-c:v', 'libx264', '-preset', 'veryfast', '-crf', '26', '-pix_fmt', 'yuv420p')
    else args.push(...(job.encoder ?? x264Args('grain')))
    args.push('-r', String(job.fps))
    if (wav) args.push('-c:a', 'aac', '-b:a', job.quality === 'preview' ? '96k' : '192k', '-shortest')
    args.push('-movflags', '+faststart', job.video)
    const p = spawn(ff.ffmpeg, args, { windowsHide: true })
    let err = ''
    p.stderr.on('data', (d) => {
      err += d
      if (err.length > 200_000) err = err.slice(-100_000)
    })
    const closed = new Promise<{ code: number; err: string }>((resolve) => {
      p.on('close', (code) => resolve({ code: code ?? -1, err }))
      p.on('error', (e) => resolve({ code: -1, err: String(e) }))
    })
    // o ffmpeg morreu no meio: a escrita falha e o erro dele aparece no finish
    p.stdin.on('error', () => null)
    let dead = false
    closed.then(() => (dead = true))
    return {
      async write(img: NativeImage) {
        if (dead) throw new Error('O ffmpeg parou no meio: ' + (await closed).err.split('\n').slice(-3).join(' ').slice(0, 300))
        const s = img.getSize()
        const buf = s.width === iw && s.height === ih ? img.toBitmap() : img.resize({ width: iw, height: ih }).toBitmap()
        if (!p.stdin.write(buf)) await new Promise<void>((r) => { p.stdin.once('drain', r); closed.then(() => r()) })
      },
      finish() {
        p.stdin.end()
        return closed
      },
      abort() {
        p.kill()
      }
    }
  }
  let enc: Awaited<ReturnType<typeof startEncoder>> | null = null
  const t0 = Date.now()
  try {
    // fontes e imagens carregadas antes do primeiro quadro
    await stage.load(zoom)
    // espera a página aparecer de verdade antes do quadro 0
    for (let k = 0; k < 10 && !lastImg; k++) await nextPaint(300)
    const n = Math.max(1, Math.round(job.seconds * job.fps))
    for (let i = 0; i < n; i++) {
      for (let k = 0; k < sub; k++) {
        if (job.cancelled?.()) throw new Error('Cancelado.')
        await stage.step(subFrameMs(i, k, sub, job.fps))
        const img = await nextPaint(400)
        if (!img) throw new Error('A animação não desenhou nada (o HTML veio vazio ou quebrado).')
        // o ffmpeg comprime enquanto a página desenha o próximo quadro (o quadro vai cru, sem virar PNG no disco)
        enc ??= await startEncoder(img.getSize())
        await enc.write(img)
      }
      if (i % 3 === 0) job.onPct?.((i + 1) / n)
    }
    job.onPct?.(1)
    const shot = Date.now() - t0
    const r = await enc!.finish()
    logTime('gravação', t0, `${n} quadros ${W}x${H} a ${job.fps} fps (${job.quality}${sub > 1 ? `, blur de ${sub} subquadros` : ''}); captura ${(n / Math.max(0.001, shot / 1000)).toFixed(1)} q/s`)
    if (r.code !== 0) throw new Error('O ffmpeg falhou ao montar o vídeo: ' + r.err.split('\n').slice(-3).join(' ').slice(0, 300))
  } catch (e) {
    enc?.abort()
    await fs.rm(job.video, { force: true }).catch(() => null)
    throw e
  } finally {
    await stage.close()
    if (wav) await fs.rm(wav, { force: true }).catch(() => null)
  }
  return job.video
}

/**
 * Prévia (12 fps, baixa resolução) ou clipe final (resolução do projeto) de um bloco.
 * O clipe final toca o mesmo HTML da prévia aprovada, ampliado com zoom (a composição fica igual).
 */
export async function renderMotionPreview(sender: Pick<WebContents, 'isDestroyed' | 'send'>, job: PreviewJob, cancelled: () => boolean = () => false) {
  const send = (stage: string, pct: number) => !sender.isDestroyed() && sender.send('motion:previewProgress', { block: job.block, stage, pct })
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)
  const out = join(job.dir, 'previas', safeName(job.block))
  await fs.mkdir(out, { recursive: true })
  await putMotionLib(out)
  let htmlPath = job.htmlPath ?? ''
  if (!htmlPath) {
    htmlPath = join(out, `motion-${stamp}.html`)
    await fs.writeFile(htmlPath, job.html, 'utf8')
  }
  const html = job.htmlPath ? await fs.readFile(job.htmlPath, 'utf8') : job.html
  const encoder = job.final ? await finalEncoder() : undefined
  // outra gravação em andamento: espera a vez (a barra mostra "na fila")
  if (recRunning) send('fila', 0)
  const video = await oneAtATime(async () => {
    if (cancelled()) throw new Error('Cancelado.')
    recRunning++
    try {
      return await htmlToVideo({
        out,
        html,
        seconds: job.seconds,
        width: job.width,
        height: job.height,
        fps: job.fps,
        zoom: job.zoom,
        wav: job.wav,
        files: job.files,
        video: join(out, `${job.final ? 'clipe' : 'previa'}-${stamp}.mp4`),
        quality: job.final ? 'final' : 'preview',
        encoder,
        fx: job.fx,
        blur: job.final ? (await loadSettings()).motionBlur : 0,
        onPct: (p) => send(p >= 1 ? 'vídeo' : 'quadros', p),
        cancelled
      })
    } finally {
      recRunning--
    }
  })
  send('vídeo', 1)
  return { video, html: htmlPath }
}

export interface LayoutJob {
  /** pasta do projeto: a checagem roda em <projeto>/previas/<bloco> */
  dir: string
  block: string
  html: string
  seconds: number
  width: number
  height: number
  files: { src: string; name: string }[]
  /** script que mede a página (devolve a lista de problemas daquele instante) */
  probe: string
  /** de quanto em quanto tempo medir (s) */
  step?: number
  /** zoom da página: o HTML é escrito maior que a janela (largura/altura são as da janela) e medido em px dele */
  zoom?: number
}

export interface LayoutHit {
  kind: string
  what: string
  t: number
  rect: { x: number; y: number; w: number; h: number }
}

/**
 * Checagem da safe zone: toca o HTML no relógio virtual (sem gravar quadros) e mede a página em vários
 * instantes. Um elemento só conta se ficar fora do lugar por duas medições seguidas ou no quadro final
 * (o que só atravessa a tela numa transição não conta).
 */
export async function checkLayout(job: LayoutJob, cancelled: () => boolean = () => false): Promise<{ issues: LayoutHit[]; errors: string[] }> {
  const out = join(job.dir, 'previas', safeName(job.block))
  await fs.mkdir(out, { recursive: true })
  await putMotionLib(out)
  const zoom = job.zoom && job.zoom > 0 ? job.zoom : 1
  const stage = await openStage({ out, tag: 'checar', html: job.html, files: job.files, width: even(job.width), height: even(job.height), zoom })
  const win = stage.win
  const found = new Map<string, LayoutHit>()
  let errors: string[] = []
  try {
    await stage.load(zoom)
    const step = job.step ?? 0.25
    const times: number[] = []
    for (let t = 0; t < job.seconds - 0.01; t += step) times.push(t)
    times.push(Math.max(0, job.seconds - 0.05))
    let prev = new Map<string, LayoutHit>()
    for (const [i, t] of times.entries()) {
      if (cancelled()) throw new Error('Cancelado.')
      await stage.step(t * 1000)
      const hits: Omit<LayoutHit, 't'>[] = (await win.webContents.executeJavaScript(job.probe).catch(() => [])) ?? []
      const now = new Map<string, LayoutHit>()
      for (const h of hits) now.set(h.kind + '|' + h.what, { ...h, t })
      const last = i === times.length - 1
      for (const [k, h] of now) if ((prev.has(k) || last) && !found.has(k)) found.set(k, prev.get(k) ?? h)
      prev = now
    }
    const got = await win.webContents.executeJavaScript('window.__typosErrors || []').catch(() => [])
    errors = Array.isArray(got) ? got.map((x) => String(x).slice(0, 300)).slice(0, 12) : []
  } finally {
    await stage.close()
  }
  return { issues: [...found.values()].sort((a, z) => a.t - z.t), errors }
}

export interface UnderJob {
  /** pasta do projeto: fica em <projeto>/previas/<bloco>/embaixo */
  dir: string
  block: string
  from: number
  to: number
  width: number
  height: number
  /** camadas de vídeo de baixo pra cima (tempos da timeline), como no render */
  video: VLayer[]
}

/**
 * O que está embaixo de um bloco de instrução, num MP4 sem som do tamanho do bloco (o segundo 0 é o
 * começo do bloco). A animação põe ele num <video> e o relógio virtual mantém os dois em sincronia.
 */
export async function underVideo(job: UnderJob) {
  const ff = await findFfmpeg()
  if (!ff) throw new Error('O ffmpeg não foi encontrado (Configurações → Mídia).')
  const out = join(job.dir, 'previas', safeName(job.block), 'embaixo')
  await fs.mkdir(out, { recursive: true })
  const key = createHash('sha1').update(JSON.stringify(job)).digest('hex').slice(0, 12)
  // 'k': gravado com quadro-chave curto (os de antes, com um a cada 250 quadros, são refeitos)
  const video = join(out, `embaixo-${job.width}-${key}-k.mp4`)
  if (existsSync(video)) return video
  const wav = join(out, `_${key}.wav`)
  const r = await run(
    ff.ffmpeg,
    partArgs({ from: job.from, to: job.to, width: job.width, height: job.height, fps: 30, video: job.video, audio: [], fit: 'contain', outVideo: video, outWav: wav }, seekArgs()),
    { timeoutMs: 10 * 60000 }
  )
  await fs.rm(wav, { force: true }).catch(() => null)
  if (r.code !== 0) {
    await fs.rm(video, { force: true }).catch(() => null)
    throw new Error('O ffmpeg falhou ao recortar o vídeo de baixo: ' + r.err.split('\n').slice(-3).join(' ').slice(0, 300))
  }
  return video
}

/**
 * O HTML que gerou um clipe de motion (clipes aprovados antes de o Typos guardar isso): o motion-*.html
 * mais novo da mesma pasta da prévia que já existia quando o clipe foi gravado.
 */
export async function findMotionHtml(video: string): Promise<string | null> {
  const dir = dirname(video)
  const st = await fs.stat(video).catch(() => null)
  const names = await fs.readdir(dir).catch(() => [] as string[])
  let best: { path: string; t: number } | null = null
  for (const n of names) {
    if (!/^motion-.*\.html$/i.test(n)) continue
    const p = join(dir, n)
    const t = (await fs.stat(p).catch(() => null))?.mtimeMs ?? 0
    if (st && t > st.mtimeMs + 1000) continue
    if (!best || t > best.t) best = { path: p, t }
  }
  return best?.path ?? null
}

export function initMotionPreview() {
  ipcMain.handle('motion:findHtml', (_e, video: string) => findMotionHtml(video).catch(() => null))
  ipcMain.handle('motion:underVideo', async (_e, job: UnderJob) => {
    try {
      return { video: await underVideo(job) }
    } catch (err: any) {
      return { error: String(err?.message ?? err) }
    }
  })
  ipcMain.handle('motion:preview', async (e, job: PreviewJob) => {
    if (jobs.has(job.block)) return { error: 'Esse bloco já está sendo gravado. Espere terminar.' }
    const me = { cancel: false }
    jobs.set(job.block, me)
    try {
      return await renderMotionPreview(e.sender, job, () => me.cancel)
    } catch (err: any) {
      return { error: String(err?.message ?? err) }
    } finally {
      if (jobs.get(job.block) === me) jobs.delete(job.block)
    }
  })
  ipcMain.handle('motion:checkLayout', async (_e, job: LayoutJob) => {
    const me = jobs.get(job.block) ?? { cancel: false }
    const own = !jobs.has(job.block)
    if (own) jobs.set(job.block, me)
    try {
      return await checkLayout(job, () => me.cancel)
    } catch (err: any) {
      return { error: String(err?.message ?? err) }
    } finally {
      if (own && jobs.get(job.block) === me) jobs.delete(job.block)
    }
  })
  /** Cancelar: para a gravação/checagem desse bloco (sem id, todas) */
  ipcMain.handle('motion:previewCancel', (_e, block?: string) => {
    for (const [k, j] of jobs) if (!block || k === block) j.cancel = true
  })
  /** encoder do clipe de motion: lê/troca e diz se a GPU (NVENC) está disponível neste PC */
  ipcMain.handle('motion:encoder', async (_e, set?: 'cpu' | 'gpu' | { mode?: 'cpu' | 'gpu'; fps?: number; blur?: number; res?: number }) => {
    const o = typeof set === 'string' ? { mode: set } : (set ?? {})
    const patch: Parameters<typeof saveSettings>[0] = {}
    if (o.mode === 'cpu' || o.mode === 'gpu') patch.motionEncoder = o.mode
    if (o.fps === 30 || o.fps === 60) patch.motionFps = o.fps
    if (o.blur === 0 || o.blur === 4 || o.blur === 8) patch.motionBlur = o.blur
    if (o.res === 1080 || o.res === 2160) patch.motionRes = o.res
    const s = Object.keys(patch).length ? await saveSettings(patch) : await loadSettings()
    return { mode: s.motionEncoder ?? 'cpu', gpu: await hasNvenc(), fps: s.motionFps ?? 30, blur: s.motionBlur ?? 0, res: s.motionRes ?? 1080 }
  })
}
