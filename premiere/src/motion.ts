import { promises as fs } from 'fs'
import { basename, join } from 'path'
import { findFfmpeg, run } from '@typos/main/media'
import type { ALayer } from '@typos/shared/layers'
import { api, fileUrl, speechLangOf, uid, type Attachment, type BlockPreview, type BlockSound, type Format, type InstructionBlock, type MotionMemoryItem } from '@typos/renderer/src/lib'
import { MontageEngine } from '@typos/renderer/src/montage/engine'
import { blockDur, generateClip, generatePreview, memoryFromBlock, rerecordPreview, rerenderAe, type PreviewCtx } from '@typos/renderer/src/montage/blocks'
import { host, type OnTimeline } from './host'
import { clipName, formatForSeq, mixWav, readTimeline, type Read, type ReadOpts } from './sequence'

/** a prévia e o clipe final de um bloco: o motor é o do Typos, a timeline é a do Premiere */

export type Stage = PreviewCtx['onStage']
export interface Job extends Omit<ReadOpts, 'onStage'> {
  format?: Format
  onStage: Stage
  signal: AbortSignal
}

/** o tamanho e os quadros por segundo da sequência valem pro clipe (o Typos pergunta em motionEncoder) */
let seqNow: { fps: number; res: number } | null = null
export function followSequence() {
  const w = window as unknown as { api: { motionEncoder: (set?: unknown) => Promise<Record<string, unknown>> } }
  const ask = w.api.motionEncoder
  w.api.motionEncoder = async (set) => ({ ...(await ask(set)), ...seqNow })
}

async function withTimeline<T>(j: Job, f: (r: Read, c: Omit<PreviewCtx, 'script' | 'lang'>) => Promise<T>): Promise<T & { notes: string[] }> {
  seqNow = { fps: j.seq.fps, res: Math.min(j.seq.w, j.seq.h) }
  const read = await readTimeline({ ...j, onStage: (l) => j.onStage(l, null, [0, 0.05]) })
  if (j.signal.aborted) throw new Error('Cancelado.')
  const engine = new MontageEngine()
  try {
    for (const m of read.data.media) if (m.hasAudio) await engine.load(m)
    const len = new Map(read.data.media.map((m) => [m.id, m.duration]))
    const out = await f(read, {
      block: read.block,
      data: read.data,
      engine,
      dur: (id) => len.get(id) ?? 0,
      format: formatForSeq(j.format, j.seq),
      dir: j.p.dir,
      onStage: j.onStage,
      signal: j.signal
    })
    return { ...out, notes: read.notes }
  } finally {
    engine.dispose()
  }
}

/** faz a prévia (ou o ajuste dela): devolve o que mudou no bloco */
export function makePreview(j: Job, tweak?: { text: string; files: Attachment[] }) {
  const b = j.p.block
  const tweaks = tweak ? [...(b.tweaks ?? []), { id: uid(), at: new Date().toISOString(), ...tweak }] : undefined
  return withTimeline(j, async (_r, c) => {
    const preview: BlockPreview = await generatePreview({
      ...c,
      script: [],
      lang: speechLangOf(undefined, j.format),
      adjust: tweaks ? { tweaks } : undefined,
      context: { before: j.p.before, after: j.p.after }
    })
    return { patch: { preview, tweaks } as Partial<InstructionBlock> }
  })
}

/** regrava a prévia de um arquivo mexido à mão (HTML ou projeto do After Effects), sem IA */
export function redoPreview(j: Job) {
  return withTimeline(j, async (_r, c) => ({ patch: { preview: j.p.block.preview?.aep ? await rerenderAe(c) : await rerecordPreview(c) } as Partial<InstructionBlock> }))
}

/** o clipe sem som: a narração já está nas trilhas dela, e um clipe com áudio passaria por cima do A1 */
async function withoutSound(video: string, folder: string, fps: number) {
  const ff = await findFfmpeg()
  if (!ff) throw new Error('O ffmpeg não foi encontrado (Ajustes → Mídia).')
  const out = join(folder, basename(video).replace(/^(?:clipe-)?(.*)\.mp4$/i, 'clipe-$1-mudo.mp4'))
  const copy = async (input: string[], output: string[], to: string) => {
    const r = await run(ff.ffmpeg, ['-hide_banner', '-y', '-loglevel', 'error', ...input, '-map', '0:v:0', '-c', 'copy', '-an', ...output, '-movflags', '+faststart', to], { timeoutMs: 5 * 60000 })
    if (r.code !== 0) throw new Error('O ffmpeg não conseguiu finalizar o clipe: ' + r.err.split('\n').slice(-3).join(' ').slice(0, 300))
  }
  // o Typos grava em quadros inteiros (30); numa sequência de 29,97 cada quadro do clipe tem que cair num quadro dela
  const whole = Math.round(fps)
  const info = await api.probeMedia(video)
  const recorded = 'error' in info ? undefined : (info.fps ?? whole)
  if (Math.abs(whole - fps) < 0.001 || recorded !== whole) {
    await copy(['-i', video], [], out)
    return out
  }
  // primeiro 1000 tiques por quadro, depois 1001: sem recodificar e sem arredondar
  const scale = ['-video_track_timescale', String(whole * 1000)]
  const tick = Math.round((whole * 1000) / fps)
  const even = out + '.tmp.mp4'
  try {
    await copy(['-i', video], scale, even)
    await copy(['-i', even], [...scale, '-bsf:v', `setts=pts=PTS/1000*${tick}:dts=DTS/1000*${tick}:duration=${tick}`], out)
  } finally {
    await fs.rm(even, { force: true })
  }
  return out
}

/** os sons que o Claude pôs no motion, num WAV só do tamanho do bloco */
async function soundsWav(sounds: BlockSound[], seconds: number, folder: string) {
  const layers: ALayer[] = sounds
    .filter((s) => (s.duration ?? 0) > 0.01 && s.at < seconds)
    .map((s) => {
      const len = Math.min(s.duration!, seconds - s.at)
      return { path: s.path, t0: s.at, t1: s.at + len, src0: 0, env: [[0, s.vol], [len, s.vol]] }
    })
  return layers.length ? mixWav(folder, 'sons', layers, 0, seconds) : undefined
}

/** grava o clipe na qualidade da sequência e põe no lugar do bloco */
export function approve(j: Job) {
  return withTimeline(j, async (r, c) => {
    const b = r.block
    const pv = b.preview
    if (!pv) throw new Error('Gere a prévia antes de aprovar.')
    const folder = join(j.p.dir, 'previas', b.id)
    const raw = await generateClip(c)
    if (j.signal.aborted) throw new Error('Cancelado.')
    j.onStage('Pondo o clipe na timeline…', null, [0.98, 1])
    const file = await withoutSound(raw, folder, j.seq.fps)
    // a gravação com som era só o meio do caminho (no After Effects ela é a própria prévia: fica)
    if (raw !== pv.video) await fs.rm(raw, { force: true }).catch(() => null)
    const info = await api.probeMedia(file)
    if ('error' in info) throw new Error(info.error)
    const on: OnTimeline = await host('swap', {
      id: b.id,
      file,
      name: clipName(b),
      fit: info.width !== j.seq.w || info.height !== j.seq.h,
      sound: await soundsWav(pv.sounds ?? [], blockDur(b), folder),
      seconds: blockDur(b)
    })
    return { on, patch: { approved: true } as Partial<InstructionBlock>, memory: await memoryOf(b) }
  })
}

/** o motion aprovado vira exemplo na memória do estilo, como no Typos */
async function memoryOf(b: InstructionBlock): Promise<MotionMemoryItem> {
  const pv = b.preview!
  const html =
    pv.engine === 'ae'
      ? ''
      : await fetch(fileUrl(pv.html))
          .then((r) => (r.ok ? r.text() : ''))
          .catch(() => '')
  return memoryFromBlock(b, html)
}

/** para tudo que este bloco está fazendo */
export function stop(id: string) {
  void api.motionTrainCancel(id)
  void api.motionPreviewCancel(id)
  void api.aeCancel(id)
}
