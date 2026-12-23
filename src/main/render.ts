import { BrowserWindow, dialog, ipcMain, type WebContents } from 'electron'
import { basename, join } from 'path'
import { promises as fs, existsSync } from 'fs'
import { spawn, type ChildProcess } from 'child_process'
import { createHash } from 'crypto'
import { findFfmpeg, probe } from './media'
import { concatList, finalArgs, finalAudioArgs, partArgs, partAudioArgs, partFrames, nvencArgs, nvencFailed, x264Args, ENCODE_V, type ALayer, type VLayer } from './compose'
import { htmlToVideo, hasNvenc } from './motionPreview'
import { loadSettings, saveSettings } from './settings'
import { cleanAudio } from './denoise'
import { eqFfmpeg, type MontageEq } from '../shared/eq'
import { logTime } from './log'
import { pooled } from './fsx'

/**
 * Workspace Render: o Typos compila a timeline de montagem aqui no PC com o ffmpeg (sem IA):
 * camadas de vídeo com fades e crossfades, o mix das faixas de áudio, os clipes de motion
 * aprovados e os letterings. Sai em partes (render/partes) e junta no fim; o que ficou pronto
 * sobrevive a cancelar ou fechar o app.
 */

const MEDIA_RE = /\.(wav|mp3|ogg|flac|aac|m4a|aiff?|mp4|mov|mkv|webm|avi|m4v|png|jpe?g|webp|gif|bmp|svg)$/i

/** existe? dá pra ler? quantos arquivos de mídia tem (pasta: até 2 níveis, para em 2000) */
async function check(path: string) {
  if (!path || !existsSync(path)) return { path, ok: false, error: 'não encontrado' }
  try {
    const st = await fs.stat(path)
    if (st.isFile()) {
      await fs.access(path)
      return { path, ok: true, files: 1, size: st.size }
    }
    let n = 0
    const walk = async (d: string, depth: number) => {
      if (n >= 2000) return
      const list = await fs.readdir(d, { withFileTypes: true })
      for (const e of list) {
        if (n >= 2000) return
        if (e.isDirectory() && depth < 2) await walk(join(d, e.name), depth + 1).catch(() => {})
        else if (MEDIA_RE.test(e.name)) n++
      }
    }
    await walk(path, 0)
    return { path, ok: true, files: n }
  } catch (e: any) {
    return { path, ok: false, error: e?.code === 'EPERM' || e?.code === 'EACCES' ? 'sem permissão de leitura' : String(e?.message ?? e) }
  }
}

export interface RenderPartIn {
  id: string
  label: string
  from: number
  to: number
  key: string
  /** o mesmo, só do som (render só de áudio) */
  audioKey?: string
  video: VLayer[]
  audio: ALayer[]
  letterings: string[]
}

export interface LetteringIn {
  id: string
  label: string
  t: number
  dur: number
  html: string
}

export interface RenderJob {
  dir: string
  width: number
  height: number
  fps: number
  /** nome do vídeo final, dentro de render/ */
  finalFile: string
  parts: RenderPartIn[]
  letterings: LetteringIn[]
  /** joga fora o que já foi feito e começa do zero */
  fresh?: boolean
  /** subpasta de render/ (cada recorte do Criar Clipes tem a dele, com as partes e o estado próprios) */
  sub?: string
  /** como o vídeo entra no quadro: contain (padrão) ou cover (preenche e corta, pros recortes verticais) */
  fit?: 'contain' | 'cover'
  /** pasta de export: o vídeo pronto é copiado pra lá (com exportName) e é essa cópia que volta */
  exportDir?: string
  exportName?: string
  /** só o som: cada parte vira um WAV e o final é um WAV (sem vídeo nem letterings) */
  audioOnly?: boolean
  /** equalizador do som (entra no passo final: mudar só ele não refaz as partes) */
  eq?: MontageEq
}

interface StepState {
  id: string
  label: string
  file: string
  weight: number
  expect?: number
  sig: string
  done: boolean
}

/** render/estado.json: o que já ficou pronto (sobrevive a cancelar, fechar o app, desligar o PC) */
interface RenderState {
  v: 2
  status: 'rodando' | 'interrompido' | 'pronto'
  reason?: string
  updated: number
  steps: StepState[]
}

export interface RenderProgress {
  phase: 'letterings' | 'partes' | 'final'
  /** 0–1 */
  pct: number
  /** segundos que faltam (null = ainda calculando) */
  eta: number | null
  steps: { id: string; label: string; done: boolean }[]
  /** etapas reaproveitadas de uma rodada anterior */
  resumed: number
}

const STATE = 'estado.json'
const sha = (s: string) => createHash('sha1').update(s).digest('hex').slice(0, 16)

/** ffmpegs rodando agora (com GPU, várias partes ao mesmo tempo) */
const running = new Set<ChildProcess>()

/**
 * Encoder do render: NVENC (placa NVIDIA) quando ela existe e não foi desligado, senão x264.
 * Com NVENC a compressão sai da CPU e o gargalo vira ler/montar as camadas, que roda melhor com
 * várias partes em paralelo; o x264 já usa todos os núcleos, então lá é uma parte por vez.
 */
/** a placa recusou num render: até fechar o app, o render vai direto pela CPU */
let nvencBroken = false
async function renderEncoder(): Promise<{ gpu: boolean; args: string[]; parallel: number }> {
  const s = await loadSettings()
  if (s.renderEncoder !== 'cpu' && !nvencBroken && (await hasNvenc())) return { gpu: true, args: nvencArgs(), parallel: 3 }
  return { gpu: false, args: x264Args('master'), parallel: 1 }
}
let busy = false
let cancelled = false

async function readState(out: string): Promise<RenderState | null> {
  try {
    const j = JSON.parse(await fs.readFile(join(out, STATE), 'utf8'))
    return j?.v === 2 && Array.isArray(j.steps) ? j : null
  } catch {
    return null
  }
}
const writeState = (out: string, st: RenderState) => fs.writeFile(join(out, STATE), JSON.stringify({ ...st, updated: Date.now() }, null, 1), 'utf8').catch(() => {})


/** a etapa está pronta? o arquivo existe e tem a duração esperada (um .mp4 interrompido não tem índice e não conta) */
async function finished(out: string, s: StepState) {
  const p = join(out, s.file)
  const wav = p.replace(/\.mp4$/i, '.wav')
  if (!existsSync(p) || (s.id !== 'final' && !existsSync(wav))) return false
  if (!s.expect) return true
  const info = await probe(p)
  return !('error' in info) && info.duration >= s.expect * 0.97 - 0.3
}

/** quantas partes fora do plano atual ficam guardadas (um desfazer, ou voltar um trecho ao que era, acha elas prontas) */
const KEEP_PARTS = 60

/**
 * Faxina da pasta de partes: restos de gravação interrompida e partes com o nome antigo (por posição)
 * somem; das partes que não estão no plano atual, ficam só as mais novas.
 */
async function sweepParts(partsDir: string, keep: Set<string>) {
  const names = await fs.readdir(partsDir).catch(() => [] as string[])
  const spare: { stem: string; t: number }[] = []
  for (const n of names) {
    if (keep.has(n) || !/\.(mp4|wav)$/i.test(n)) continue
    if (/\.tmp\.(mp4|wav)$/i.test(n) || /^parte-\d+\./i.test(n)) await fs.rm(join(partsDir, n), { force: true }).catch(() => null)
    else if (/^p-[0-9a-f]+\.mp4$/i.test(n) || (/^p-[0-9a-f]+\.wav$/i.test(n) && !names.includes(n.replace(/\.wav$/i, '.mp4')))) {
      const st = await fs.stat(join(partsDir, n)).catch(() => null)
      if (st) spare.push({ stem: n.replace(/\.(mp4|wav)$/i, ''), t: st.mtimeMs })
    }
  }
  for (const x of spare.sort((a, z) => z.t - a.t).slice(KEEP_PARTS)) {
    await fs.rm(join(partsDir, x.stem + '.mp4'), { force: true }).catch(() => null)
    await fs.rm(join(partsDir, x.stem + '.wav'), { force: true }).catch(() => null)
  }
}

/** roda o ffmpeg acompanhando o -progress (quadros feitos) */
function ffmpeg(bin: string, args: string[], onFrame?: (frame: number) => void) {
  return new Promise<{ code: number; err: string }>((resolve) => {
    const p = spawn(bin, args, { windowsHide: true })
    running.add(p)
    let err = ''
    let buf = ''
    p.stdout.on('data', (d) => {
      buf += d
      const lines = buf.split(/\r?\n/)
      buf = lines.pop() ?? ''
      for (const l of lines) {
        const m = l.match(/^frame=(\d+)/)
        if (m) onFrame?.(Number(m[1]))
      }
    })
    p.stderr.on('data', (d) => {
      err += d
      if (err.length > 400_000) err = err.slice(-200_000)
    })
    p.on('close', (code) => {
      running.delete(p)
      resolve({ code: code ?? -1, err })
    })
    p.on('error', (e) => {
      running.delete(p)
      resolve({ code: -1, err: String(e) })
    })
  })
}

const tail = (err: string) =>
  err
    .split(/\r?\n/)
    .filter((l) => l.trim())
    .slice(-3)
    .join(' ')
    .slice(0, 400)

async function start(sender: WebContents, job: RenderJob) {
  const send = (ev: { kind: 'info' | 'say'; text: string }) => !sender.isDestroyed() && sender.send('render:progress', ev)
  const ff = await findFfmpeg()
  if (!ff) throw new Error('O ffmpeg não foi encontrado (Configurações → Mídia).')
  if (!job.parts.length) throw new Error('A timeline de montagem está vazia: é ela que diz como o vídeo é feito.')
  const sub = (job.sub ?? '').replace(/\\/g, '/').split('/').filter((x) => /^[\w.-]+$/.test(x) && !/^\.+$/.test(x))
  const out = join(job.dir, 'render', ...sub)
  const partsDir = join(out, 'partes')
  const letDir = join(out, 'letterings')
  if (job.fresh) {
    await fs.rm(partsDir, { recursive: true, force: true })
    await fs.rm(join(out, STATE), { force: true })
  }
  await fs.mkdir(partsDir, { recursive: true })
  await fs.mkdir(letDir, { recursive: true })
  const enc = await renderEncoder()
  const t0 = Date.now()
  const total = job.parts[job.parts.length - 1].to - job.parts[0].from
  const audioOnly = !!job.audioOnly
  // o arquivo da parte leva o nome do conteúdo dela (a assinatura), não a posição: uma parte que só foi
  // empurrada na timeline (entrou ou saiu algo antes) acha o arquivo que já estava pronto
  const partFile = (sig: string) => `partes/p-${sig}.${audioOnly ? 'wav' : 'mp4'}`
  const tmpOf = (file: string) => file.replace(/\.(mp4|wav)$/i, '.tmp.$1')

  // ---------- o que já está pronto de uma rodada anterior ----------
  const letById = new Map(job.letterings.map((l) => [l.id, l]))
  const letFile = (l: LetteringIn) => join(letDir, sha([l.html, l.dur, job.width, job.height, job.fps, ENCODE_V].join('|')) + '.mp4')
  const old = await readState(out)
  // partes de encoders diferentes não emendam sem recomprimir (cada um escreve o cabeçalho do H.264 do
  // seu jeito): o encoder entra na assinatura, e trocar de CPU pra GPU refaz as partes
  const partSig = (p: RenderPartIn, gpu: boolean) =>
    audioOnly
      ? sha('audio|' + (p.audioKey ?? JSON.stringify([p.from, p.to, p.audio])))
      : sha(p.key + '|' + ENCODE_V + '|' + p.letterings.map((id) => letById.get(id)?.html ?? '').join('|') + (gpu ? '|nvenc' : ''))
  const plan: StepState[] = [
    ...job.parts.map((p) => ({
      id: p.id,
      label: p.label,
      file: partFile(partSig(p, enc.gpu)),
      weight: p.to - p.from,
      expect: p.to - p.from,
      sig: partSig(p, enc.gpu),
      done: false
    })),
    { id: 'final', label: audioOnly ? 'Áudio final' : 'Vídeo final', file: job.finalFile, weight: Math.max(2, total * 0.04), expect: total, sig: '', done: false }
  ]
  const eq = eqFfmpeg(job.eq)
  const finSig = () => sha(plan.slice(0, -1).map((x) => x.sig).join('|') + '|' + job.finalFile + (eq.length ? '|eq:' + eq.join(',') : ''))
  plan[plan.length - 1].sig = finSig()
  const stepOf = (p: RenderPartIn) => plan.find((x) => x.id === p.id)!
  // uma parte está pronta se o arquivo do conteúdo dela existe e está inteiro (ele só ganha esse nome
  // depois que o ffmpeg termina); o vídeo final, se foi feito com exatamente estas partes
  const steps = [...new Map(plan.slice(0, -1).map((st) => [st.file, st])).values()]
  const whole = await pooled(steps, 4, (st) => finished(out, st))
  const checked = new Map(steps.map((st, i) => [st.file, whole[i]]))
  for (const st of plan.slice(0, -1)) st.done = checked.get(st.file)!
  {
    const fin = plan[plan.length - 1]
    const prev = old?.steps.find((p) => p.id === 'final')
    if (prev && prev.sig === fin.sig && prev.file === fin.file) fin.done = await finished(out, fin)
  }
  await sweepParts(partsDir, new Set(plan.slice(0, -1).flatMap((x) => [basename(x.file), basename(x.file).replace(/\.mp4$/i, '.wav')])))
  const resumed = plan.filter((x) => x.done).length
  const state: RenderState = { v: 2, status: 'rodando', updated: 0, steps: plan }
  await writeState(out, state)
  const totalW = plan.reduce((a, x) => a + x.weight, 0) || 1
  const doneW = () => plan.filter((x) => x.done).reduce((a, x) => a + x.weight, 0)
  const startW = doneW()
  const progress = (phase: RenderProgress['phase'], extraW = 0) => {
    const w = doneW() + extraW
    const ran = w - startW
    const eta = ran > 0.5 ? Math.round(((Date.now() - t0) / 1000 / ran) * (totalW - w)) : null
    if (!sender.isDestroyed())
      sender.send('render:state', { phase, pct: w / totalW, eta, resumed, steps: plan.map((x) => ({ id: x.id, label: x.label, done: x.done })) } satisfies RenderProgress)
  }
  if (resumed) send({ kind: 'info', text: `Retomando: ${resumed} de ${plan.length} etapas já estavam prontas.` })
  const stop = async (reason: string) => {
    state.status = 'interrompido'
    state.reason = reason
    await writeState(out, state)
    const left = plan.filter((x) => !x.done).length
    return new Error(`${reason} ${plan.length - left} de ${plan.length} etapas ficaram prontas: "Continuar" segue de onde parou.`)
  }
  progress('partes')

  // ---------- letterings (gravados uma vez, reaproveitados enquanto não mudarem) ----------
  // partes de conteúdo igual (ex.: dois trechos vazios do mesmo tamanho) dividem o arquivo: faz uma vez só
  const pending = job.parts.filter((p, i, all) => !stepOf(p).done && all.findIndex((q) => stepOf(q).file === stepOf(p).file) === i)
  const needed = audioOnly ? [] : [...new Set(pending.flatMap((p) => p.letterings))].map((id) => letById.get(id)!).filter((l) => l && !existsSync(letFile(l)))
  for (const [i, l] of needed.entries()) {
    send({ kind: 'info', text: `Gravando o lettering "${l.label}" (${i + 1} de ${needed.length})…` })
    progress('letterings')
    try {
      const tmp = letFile(l).replace(/\.mp4$/, '.tmp.mp4')
      await htmlToVideo({ out: letDir, html: l.html, seconds: l.dur, width: job.width, height: job.height, fps: job.fps, files: [], video: tmp, quality: 'final', encoder: enc.gpu ? nvencArgs() : undefined, cancelled: () => cancelled })
      await fs.rename(tmp, letFile(l))
    } catch (e: any) {
      if (cancelled) throw await stop('Cancelado.')
      throw await stop('Não deu pra gravar o lettering "' + l.label + '": ' + String(e?.message ?? e) + '.')
    }
  }

  // ---------- limpeza de ruído e picos (as cópias tratadas, que ficam no cache, são feitas uma vez) ----------
  const cleaned = new Map<string, string>()
  const keyOf = (a: ALayer) => `${a.denoise ?? 0}|${a.peaks ?? 0}|${a.path}`
  const toClean = [...new Map(pending.flatMap((p) => p.audio).filter((a) => a.denoise || a.peaks).map((a) => [keyOf(a), a])).values()]
  for (const [i, a] of toClean.entries()) {
    if (cancelled) throw await stop('Cancelado.')
    send({ kind: 'info', text: `Tratando o som de ${basename(a.path)} (${i + 1} de ${toClean.length})…` })
    progress('partes')
    const r = await cleanAudio(a.path, a.denoise ?? 0, a.peaks ?? 0)
    if (typeof r !== 'string') throw await stop(`Não deu pra tratar o som de ${basename(a.path)}: ${r.error}.`)
    cleaned.set(keyOf(a), r)
  }
  const audioOf = (list: ALayer[]) => list.map((a) => (a.denoise || a.peaks ? { ...a, path: cleaned.get(keyOf(a)) ?? a.path } : a))

  // ---------- partes (com GPU, várias ao mesmo tempo) ----------
  if (!audioOnly) send({ kind: 'info', text: enc.gpu ? 'Comprimindo na placa NVIDIA (NVENC).' : 'Comprimindo na CPU (x264).' })
  /** quanto de cada parte em andamento já saiu (peso) */
  const partial = new Map<string, number>()
  const extra = () => [...partial.values()].reduce((a, x) => a + x, 0)
  let encArgs = enc.args
  let failure: Error | null = null
  /** quanto cada parte feita nesta rodada demorou (vai pro relatório) */
  const made: { label: string; s: number; len: number }[] = []
  const tParts = Date.now()
  const runPart = async (p: RenderPartIn) => {
    const st = plan.find((x) => x.id === p.id)!
    const tPart = Date.now()
    send({ kind: 'info', text: `${p.label}…` })
    if (audioOnly) {
      const r = await ffmpeg(ff.ffmpeg, partAudioArgs({ from: p.from, to: p.to, audio: audioOf(p.audio), outWav: join(out, tmpOf(st.file)) }))
      if (failure) return
      if (cancelled) throw await stop('Cancelado.')
      if (r.code !== 0) throw await stop(`O ffmpeg falhou no som da ${p.label}: ${tail(r.err)}.`)
      await fs.rename(join(out, tmpOf(st.file)), join(out, st.file))
    } else {
      const lets: VLayer[] = p.letterings
        .map((id) => letById.get(id))
        .filter((l): l is LetteringIn => !!l)
        .map((l) => {
          const f = Math.min(0.35, l.dur / 4)
          return { path: letFile(l), image: false, t0: l.t, t1: l.t + l.dur, src0: 0, fadeIn: f, fadeOut: f }
        })
      const frames = partFrames({ from: p.from, to: p.to, fps: job.fps })
      const spec = {
        from: p.from,
        to: p.to,
        width: job.width,
        height: job.height,
        fps: job.fps,
        video: [...p.video, ...lets],
        audio: audioOf(p.audio),
        fit: job.fit,
        outVideo: '',
        outWav: ''
      }
      // grava com outro nome e só renomeia no fim: arquivo com o nome certo é sempre uma parte inteira
      const outs = () => ({ outVideo: join(out, tmpOf(st.file)), outWav: join(out, tmpOf(st.file.replace(/\.mp4$/i, '.wav'))) })
      const onFrame = (f: number) => {
        partial.set(p.id, st.weight * Math.min(1, f / frames))
        progress('partes', extra())
      }
      let used = encArgs
      let r = await ffmpeg(ff.ffmpeg, partArgs({ ...spec, ...outs() }, used), onFrame)
      // a placa recusou (ocupada, sessões demais, driver): essa parte e as próximas vão pela CPU
      if (r.code !== 0 && !cancelled && !failure && enc.gpu && used === enc.args && nvencFailed(r.err)) {
        if (encArgs === enc.args) {
          send({ kind: 'info', text: 'A placa NVIDIA recusou a compressão: o render segue pela CPU.' })
          encArgs = x264Args('master')
          nvencBroken = true
          // as partes que já saíram pela GPU são refeitas na CPU (senão não emendam)
          for (const q of job.parts) {
            const qs = stepOf(q)
            const was = qs.done
            qs.sig = partSig(q, false)
            qs.file = partFile(qs.sig)
            qs.done = false
            if (was && !queue.some((x) => stepOf(x).file === qs.file)) queue.push(q)
          }
          plan[plan.length - 1].sig = finSig()
          plan[plan.length - 1].done = false
          await writeState(out, state)
        }
        used = encArgs
        r = await ffmpeg(ff.ffmpeg, partArgs({ ...spec, ...outs() }, used), onFrame)
      }
      partial.delete(p.id)
      // a placa falhou em outra parte enquanto esta saía pela GPU: refaz na CPU pra emendar igual
      if (r.code === 0 && used !== encArgs && !cancelled && !failure) {
        queue.push(p)
        return
      }
      // outra parte já falhou e esta foi parada junto: o erro que vale é o dela
      if (failure) return
      if (cancelled) throw await stop('Cancelado.')
      if (r.code !== 0) {
        const old = /normalize/i.test(r.err) ? ' (o ffmpeg é antigo demais: atualize pra versão 5 ou mais nova)' : ''
        throw await stop(`O ffmpeg falhou na ${p.label}${old}: ${tail(r.err)}.`)
      }
      const o = outs()
      await fs.rename(o.outWav, join(out, st.file.replace(/\.mp4$/i, '.wav')))
      await fs.rename(o.outVideo, join(out, st.file))
    }
    for (const x of plan) if (x.file === st.file) x.done = true
    made.push({ label: p.label, s: (Date.now() - tPart) / 1000, len: p.to - p.from })
    await writeState(out, state)
    progress('partes', extra())
  }
  const queue = [...pending]
  const worker = async () => {
    while (queue.length && !failure && !cancelled) {
      const p = queue.shift()!
      try {
        await runPart(p)
      } catch (e: any) {
        if (!failure) failure = e
        // uma parte falhou: para as outras também
        for (const c of running) c.kill()
      }
    }
  }
  await Promise.all(Array.from({ length: audioOnly ? 2 : Math.max(1, Math.min(enc.parallel, pending.length)) }, worker))
  if (made.length) {
    const slow = [...made].sort((a, z) => z.s / z.len - a.s / a.len)[0]
    const vid = made.reduce((a, x) => a + x.len, 0)
    logTime('render (partes)', tParts, `${made.length} partes, ${vid.toFixed(0)} s de vídeo, ${audioOnly ? 'só áudio' : enc.gpu && encArgs === enc.args ? 'NVENC' : 'x264'}, ${job.width}x${job.height} a ${job.fps} fps; mais lenta: ${slow.label} (${slow.s.toFixed(1)} s pra ${slow.len.toFixed(1)} s)`)
  }
  if (failure) throw failure
  if (cancelled) throw await stop('Cancelado.')

  // ---------- final: junta as partes (vídeo copiado) e passa o limitador no áudio ----------
  const fin = plan[plan.length - 1]
  if (!fin.done) {
    const tFin = Date.now()
    send({ kind: 'info', text: 'Juntando as partes…' })
    progress('final')
    await fs.writeFile(join(partsDir, 'audio.txt'), concatList(job.parts.map((p) => basename(stepOf(p).file).replace(/\.mp4$/i, '.wav'))), 'utf8')
    const dest = join(out, fin.file)
    const args = (limiter: boolean) =>
      audioOnly ? finalAudioArgs(join(partsDir, 'audio.txt'), dest, limiter, eq) : finalArgs(join(partsDir, 'video.txt'), join(partsDir, 'audio.txt'), dest, limiter, eq)
    if (!audioOnly) await fs.writeFile(join(partsDir, 'video.txt'), concatList(job.parts.map((p) => basename(stepOf(p).file))), 'utf8')
    let r = await ffmpeg(ff.ffmpeg, args(true))
    // ffmpeg antigo sem as opções do limitador: junta sem ele
    if (r.code !== 0 && !cancelled && /alimiter|level/i.test(r.err)) r = await ffmpeg(ff.ffmpeg, args(false))
    if (cancelled) throw await stop('Cancelado.')
    if (r.code !== 0) throw await stop('O ffmpeg falhou ao juntar as partes: ' + tail(r.err) + '.')
    fin.done = true
    logTime('render (juntar)', tFin)
  }
  state.status = 'pronto'
  delete state.reason
  await writeState(out, state)
  progress('final')
  const seconds = Math.round((Date.now() - t0) / 1000)
  let path = join(out, fin.file)
  let where = ''
  if (job.exportDir) {
    const name = basename(job.exportName || fin.file).replace(/[<>:"/\\|?*\x00-\x1f]/g, '-') || fin.file
    const ext = audioOnly ? '.wav' : '.mp4'
    const dest = join(job.exportDir, name.toLowerCase().endsWith(ext) ? name : name + ext)
    try {
      await fs.mkdir(job.exportDir, { recursive: true })
      await fs.copyFile(path, dest)
      path = dest
      where = ` Copiado pra ${job.exportDir}.`
    } catch (e: any) {
      where = ` Não deu pra copiar pra pasta de export (${String(e?.message ?? e)}): ficou em render/.`
    }
  }
  return { path, summary: audioOnly
      ? `Áudio compilado: ${job.parts.length} partes, WAV 48 kHz 24 bits.${where}`
      : `Vídeo compilado: ${job.parts.length} partes, ${job.width}×${job.height} a ${job.fps} fps.${where}`, seconds }
}

/** pra mostrar "Continuar" ao abrir o projeto: o que a última rodada deixou pronto */
async function status(dir: string) {
  const st = await readState(join(dir, 'render'))
  if (!st) return null
  const total = st.steps.reduce((a, x) => a + x.weight, 0) || 1
  const done = st.steps.filter((x) => x.done)
  return {
    status: st.status === 'rodando' && !busy ? 'interrompido' : st.status,
    reason: st.reason,
    done: done.length,
    total: st.steps.length,
    pct: done.reduce((a, x) => a + x.weight, 0) / total,
    updated: st.updated
  }
}

export function initRender() {
  ipcMain.handle('render:check', async (_e, paths: string[]) => Promise.all([...new Set(paths)].map(check)))
  ipcMain.handle('render:status', (_e, dir: string) => status(dir))
  ipcMain.handle('render:start', async (e, job: RenderJob) => {
    if (busy) return { error: 'Já tem um vídeo sendo criado.' }
    busy = true
    cancelled = false
    try {
      return await start(e.sender, job)
    } catch (err: any) {
      return { error: String(err?.message ?? err) }
    } finally {
      busy = false
    }
  })
  ipcMain.handle('render:pickDir', async (e, current?: string) => {
    const win = BrowserWindow.fromWebContents(e.sender)
    const opts = { title: 'Pasta de export dos vídeos', buttonLabel: 'Exportar pra cá', defaultPath: current || undefined, properties: ['openDirectory', 'createDirectory'] as ('openDirectory' | 'createDirectory')[] }
    const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts)
    return r.canceled ? null : (r.filePaths[0] ?? null)
  })
  /** encoder do render: lê/troca e diz se a placa NVIDIA (NVENC) está disponível */
  ipcMain.handle('render:encoder', async (_e, mode?: 'cpu' | 'gpu') => {
    if (mode === 'cpu' || mode === 'gpu') await saveSettings({ renderEncoder: mode })
    const [s, gpu] = await Promise.all([loadSettings(), hasNvenc()])
    return { mode: gpu ? (s.renderEncoder ?? 'gpu') : 'cpu', gpu }
  })
  ipcMain.handle('render:exists', (_e, paths: string[]) => paths.map((p) => !!p && existsSync(p)))
  ipcMain.handle('render:cancel', () => {
    cancelled = true
    for (const c of running) c.kill()
  })
}
