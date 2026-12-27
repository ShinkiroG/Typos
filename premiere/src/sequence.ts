import { createHash } from 'crypto'
import { existsSync, promises as fs, readdirSync } from 'fs'
import { join } from 'path'
import { findFfmpeg, run } from '@typos/main/media'
import { partAudioArgs } from '@typos/main/compose'
import type { ALayer } from '@typos/shared/layers'
import { api, baseName, RESOLUTIONS, type Format, type InstructionBlock, type MontageClip, type MontageData, type MontageMedia, type MontageTrack } from '@typos/renderer/src/lib'
import { blockLabel, TOUCH } from '@typos/renderer/src/montage/blocks'
import { config } from './config'
import { host, type HostClip, type HostTrack, type Pulse, type Scan, type SeqInfo } from './host'
import type { PBlock } from './store'

/**
 * A sequência do Premiere vista como a Montagem do Typos: só o pedaço que o bloco usa (o vídeo que está
 * embaixo, a fala do trecho com o contexto em volta, os vizinhos), já no formato que o Typos entende.
 */

const IMAGE = /\.(png|jpe?g|webp|gif|bmp|tiff?)$/i
const VIDEO = /\.(mp4|m4v|mov|mkv|webm|avi|mxf|mts|m2ts|ts|mpe?g|wmv)$/i
const AUDIO = /\.(mp3|wav|m4a|aac|flac|ogg|opus|aiff?)$/i
const kindOf = (p: string) => (IMAGE.test(p) ? 'image' : AUDIO.test(p) ? 'audio' : 'video')

const STANDARD: [string, number][] = [
  ['16:9', 16 / 9],
  ['9:16', 9 / 16],
  ['1:1', 1],
  ['4:5', 4 / 5]
]

/** o estilo com a proporção da sequência: o motion sai sempre do tamanho dela */
export function formatForSeq(f: Format | undefined, seq: { w: number; h: number }): Format {
  const ratio = seq.w / seq.h
  let aspect = STANDARD.find(([, r]) => Math.abs(r - ratio) / r < 0.01)?.[0]
  if (!aspect) {
    aspect = `${seq.w}×${seq.h}`
    // fora da lista que a tela de Estilo mostra (enumerable: false), mas conhecida por quem calcula tamanhos
    if (!(aspect in RESOLUTIONS)) Object.defineProperty(RESOLUTIONS, aspect, { value: aspect, enumerable: false })
  }
  return f ? { ...f, aspect } : { id: 'nenhum', name: 'Sem estilo', aspect, wpm: 150, maxSeconds: null, lang: 'pt-BR' }
}

// ---------- predefinições de exportação que vêm com o Premiere ----------
const epr = (dir: string) => {
  try {
    return readdirSync(dir)
      .filter((f) => /\.epr$/i.test(f))
      .map((f) => join(dir, f))
  } catch {
    return []
  }
}

export function findPreset(appPath: string, kind: 'video' | 'audio'): string | null {
  const c = config()
  const mine = kind === 'video' ? c.videoPreset : c.audioPreset
  if (mine && existsSync(mine)) return mine
  const list = epr(join(appPath, 'MediaIO', 'systempresets', kind === 'video' ? '4E49434B_48323634' : '3F3F3F3F_57415645'))
  if (kind === 'audio') return list.find((p) => /48/.test(baseName(p))) ?? list[0] ?? null
  const same = list.filter((p) => /match|corresponder|coincidir|igualar/i.test(baseName(p)))
  return same.find((p) => /high|alta/i.test(baseName(p))) ?? same[0] ?? list.find((p) => /1080/.test(baseName(p))) ?? list[0] ?? null
}

async function premiereExport(o: { app: string; kind: 'video' | 'audio'; out: string; from: number; to: number; above: number | null; onlyAudio?: Record<number, boolean> }) {
  const preset = findPreset(o.app, o.kind)
  if (!preset) throw new Error('não achei a predefinição de exportação do Premiere (dá pra apontar em Ajustes)')
  const said = await host('render', { file: o.out, preset, from: o.from, to: o.to, above: o.above, onlyAudio: o.onlyAudio })
  const st = await fs.stat(o.out).catch(() => null)
  if (!st?.size) throw new Error(`o Premiere não exportou o trecho (${said || 'sem mensagem'})`)
  return o.out
}

// ---------- o vídeo de baixo ----------
export interface Layer {
  c: HostClip
  track: HostTrack
}

/** o que aparece embaixo do bloco: das trilhas ligadas até a dele, sem os marcadores do plugin */
export function layersUnder(scan: Scan, id: string, track: number, from: number, to: number): Layer[] {
  return scan.video
    .filter((t) => t.index <= track && !t.muted)
    .flatMap((t) => t.clips.filter((c) => c.kind !== 'place' && c.id !== id && c.start < to - 0.01 && c.end > from + 0.01).map((c) => ({ c, track: t })))
}

/** por que o trecho não dá pra ler direto dos arquivos (null = dá) */
export function whyExport(list: Layer[], size: (path: string) => { w: number; h: number } | null, seq: { w: number; h: number }): string | null {
  for (const { c, track } of list) {
    if (c.nested) return `"${c.name}" é uma sequência aninhada`
    if (c.adjustment) return 'tem camada de ajuste'
    if (!c.path || !(VIDEO.test(c.path) || IMAGE.test(c.path))) return `"${c.name}" não é um vídeo ou imagem comum`
    if (Math.abs(c.speed - 1) > 0.001) return `"${c.name}" está com a velocidade mudada`
    if (!c.plain) return `"${c.name}" tem efeito, movimento ou opacidade`
    if (track.mixed) return `tem transição na trilha V${track.index + 1}`
    const s = size(c.path)
    const k = (c.scale ?? 100) / 100
    if (!s || Math.abs(s.w * k - seq.w) > 2 || Math.abs(s.h * k - seq.h) > 2) return `"${c.name}" não ocupa a tela inteira`
  }
  return new Set(list.map((x) => x.c.blend)).size > 1 ? 'tem modo de mesclagem' : null
}

// ---------- o áudio ----------
const direct = (c: HostClip) => !!c.path && !c.nested && Math.abs(c.speed - 1) < 0.001 && !IMAGE.test(c.path)

const stat = async (p: string) => fs.stat(p).then((s) => `${s.size}|${s.mtimeMs}`, () => '')

/** soma os trechos de áudio num WAV do tamanho pedido (com cache: o mesmo trecho não é mixado de novo) */
export async function mixWav(folder: string, name: string, layers: ALayer[], from: number, to: number): Promise<string> {
  const ff = await findFfmpeg()
  if (!ff) throw new Error('O ffmpeg não foi encontrado (Ajustes → Mídia).')
  const marks = await Promise.all(layers.map((l) => stat(l.path)))
  const out = join(folder, `${name}-${createHash('sha1').update(JSON.stringify([layers, marks, from, to])).digest('hex').slice(0, 12)}.wav`)
  if (existsSync(out)) return out
  await fs.mkdir(folder, { recursive: true })
  const r = await run(ff.ffmpeg, partAudioArgs({ from, to, audio: layers, outWav: out }), { timeoutMs: 5 * 60000 })
  if (r.code !== 0) {
    await fs.rm(out, { force: true }).catch(() => null)
    throw new Error('O ffmpeg não conseguiu ler o áudio do trecho: ' + r.err.split('\n').slice(-3).join(' ').slice(0, 300))
  }
  return out
}

const toLayer = (c: HostClip): ALayer => {
  const g = Math.pow(10, (c.db ?? 0) / 20)
  return { path: c.path, t0: c.start, t1: c.end, src0: c.offset, env: [[0, g], [c.end - c.start, g]] }
}

// ---------- juntar tudo ----------
export interface Read {
  data: MontageData
  /** o bloco com a trilha e o tempo de agora */
  block: InstructionBlock
  /** o que o autor precisa saber sobre a leitura do trecho */
  notes: string[]
}

export interface ReadOpts {
  p: PBlock
  seq: SeqInfo
  pulse: Pulse
  /** a trilha do bloco (0 = V1) */
  track: number
  /** os outros blocos desta sequência, com o tempo e a trilha de agora */
  others: { block: InstructionBlock; track: number }[]
  onStage: (label: string) => void
}

const EDGE = 0.5

export async function readTimeline(o: ReadOpts): Promise<Read> {
  const { p, seq } = o
  const b: InstructionBlock = { ...p.block, track: 'V' + o.track }
  const from = Math.max(0, b.start - p.before)
  const to = b.end + p.after
  o.onStage('Lendo a timeline do Premiere…')
  const scan = await host('scan', { from: Math.min(from, Math.max(0, b.start - EDGE)), to: Math.max(to, b.end + EDGE) })
  const notes: string[] = []
  const media = new Map<string, MontageMedia>()
  const clips: MontageClip[] = []
  const htmlOf = new Map(o.others.filter((x) => x.block.preview?.html).map((x) => [x.block.id, x.block.preview!.html]))

  const addMedia = async (path: string, name: string): Promise<MontageMedia> => {
    const got = media.get(path)
    if (got) return got
    const kind = kindOf(path)
    const i = kind === 'audio' ? { error: '' } : await api.probeMedia(path)
    const id = /[\\/]previas[\\/]([^\\/]+)[\\/]clipe-/i.exec(path)?.[1] ?? ''
    const info = 'error' in i ? null : i
    const m: MontageMedia = { id: 'm' + media.size, bin: 'baixo', path, name, kind, duration: info?.duration ?? 0, hasAudio: false, hasVideo: kind !== 'audio', width: info?.width, height: info?.height, fps: info?.fps, motionHtml: htmlOf.get(id) }
    media.set(path, m)
    return m
  }
  const put = (track: string, m: MontageMedia, start: number, end: number, offset: number) =>
    clips.push({ id: 'c' + clips.length, track, media: m.id, start, in: offset, out: offset + end - start, audioOff: true })

  const folder = join(p.dir, 'previas', b.id, 'embaixo')
  const exportVideo = async (tag: string, a: number, z: number, above: number | null) => {
    await fs.mkdir(folder, { recursive: true })
    for (const f of await fs.readdir(folder)) if (f.startsWith(`premiere-${tag}-`)) await fs.rm(join(folder, f), { force: true }).catch(() => null)
    return premiereExport({ app: o.pulse.app, kind: 'video', out: join(folder, `premiere-${tag}-${Date.now()}.mp4`), from: a, to: z, above })
  }

  // ---- o que está embaixo
  const under = layersUnder(scan, b.id, o.track, b.start, b.end)
  const extra: MontageTrack[] = []
  if (under.length) {
    for (const { c } of under) if (c.path && (VIDEO.test(c.path) || IMAGE.test(c.path))) await addMedia(c.path, c.name)
    const why = whyExport(under, (path) => {
      const m = media.get(path)
      return m?.width && m.height ? { w: m.width, h: m.height } : null
    }, seq)
    let exported = false
    if (p.under === 'fiel' || (p.under === 'auto' && why)) {
      o.onStage('O Premiere está exportando o vídeo de baixo…')
      try {
        const file = await exportVideo('baixo', b.start, b.end, o.track)
        const m = await addMedia(file, under.map((x) => x.c.name).filter((x, i, a) => a.indexOf(x) === i).join(' + '))
        extra.push({ id: 'fiel', kind: 'video', name: 'Embaixo' })
        put('fiel', m, b.start, b.end, 0)
        exported = true
      } catch (e) {
        notes.push(`O vídeo de baixo foi lido direto dos arquivos, sem efeitos nem recortes: ${(e as Error).message}.`)
      }
    } else if (why) notes.push(`Leitura rápida: ${why}, e isso não aparece pro Claude. Use "Fiel" pra ele ver igual ao Premiere.`)
    if (!exported) for (const { c, track } of under) if (media.has(c.path)) put('V' + track.index, media.get(c.path)!, c.start, c.end, IMAGE.test(c.path) ? 0 : c.offset)
  }

  // ---- as emendas com o que toca antes e depois
  for (const side of ['prev', 'next'] as const) {
    if (!(side === 'prev' ? b.fromPrev : b.toNext)) continue
    const t = side === 'prev' ? b.start : b.end
    if (o.others.some((x) => !x.block.approved && Math.abs((side === 'prev' ? x.block.end : x.block.start) - t) <= TOUCH)) continue
    const [a, z] = side === 'prev' ? [Math.max(0, t - EDGE), t] : [t, t + EDGE]
    if (z - a < 0.1) continue
    const at = side === 'prev' ? t - 1 / 30 : t + 0.001
    const seen = layersUnder(scan, b.id, scan.video.length, at, at + 0.02).filter((x) => x.c.start <= at && x.c.end > at)
    const top = seen[seen.length - 1]
    if (!top) continue
    if (!extra.some((x) => x.id === 'borda')) extra.unshift({ id: 'borda', kind: 'video', name: 'Emendas' })
    if (top.c.id && top.c.plain) put('borda', await addMedia(top.c.path, top.c.name), top.c.start, top.c.end, top.c.offset)
    else
      try {
        o.onStage('O Premiere está exportando os quadros da emenda…')
        put('borda', await addMedia(await exportVideo(side === 'prev' ? 'antes' : 'depois', a, z, null), top.c.name), a, z, 0)
      } catch (e) {
        if (!top.c.path) throw new Error(`Não deu pra pegar o quadro da emenda: ${(e as Error).message}.`)
        put('borda', await addMedia(top.c.path, top.c.name), top.c.start, top.c.end, IMAGE.test(top.c.path) ? 0 : top.c.offset)
      }
  }

  // ---- a fala do trecho, com o contexto em volta (e o resto do som, que toca na prévia mas não é transcrito)
  o.onStage('Juntando o áudio do trecho…')
  const own = new RegExp(`[\\\\/]previas[\\\\/]${b.id}[\\\\/]sons-`, 'i')
  const sound = scan.audio.filter((t) => !t.muted).map((t) => ({ ...t, clips: t.clips.filter((c) => c.start < to && c.end > from && !own.test(c.path)) }))
  const aFolder = join(p.dir, 'previas', b.id, 'audio')
  for (const deaf of [false, true]) {
    const group = sound.filter((t) => p.deaf.includes(t.index) === deaf && t.clips.length)
    const all = group.flatMap((t) => t.clips)
    if (!all.length) continue
    let file = ''
    const odd = all.find((c) => !direct(c))
    if (odd) {
      try {
        o.onStage('O Premiere está exportando o áudio do trecho…')
        await fs.mkdir(aFolder, { recursive: true })
        file = await premiereExport({
          app: o.pulse.app,
          kind: 'audio',
          out: join(aFolder, `premiere-${deaf ? 'resto' : 'fala'}-${Date.now()}.wav`),
          from,
          to,
          above: null,
          onlyAudio: Object.fromEntries(group.map((t) => [t.index, true]))
        })
      } catch (e) {
        notes.push(`O som de "${odd.name}" ficou de fora: ${(e as Error).message}.`)
      }
    }
    if (!file) {
      const ok = all.filter(direct)
      if (!ok.length) continue
      file = await mixWav(aFolder, deaf ? 'resto' : 'escuta', ok.map(toLayer), from, to)
    }
    const id = deaf ? 'resto' : 'fala'
    media.set(file, { id, bin: deaf ? 'baixo' : 'narration', path: file, name: group.map((t) => t.name).join(', '), kind: 'audio', duration: to - from, hasAudio: true, hasVideo: false })
    extra.push({ id: 'A-' + id, kind: 'audio', name: deaf ? 'Sem escuta' : 'Fala', deaf: deaf || undefined })
    clips.push({ id: 'som-' + id, track: 'A-' + id, media: id, start: from, in: 0, out: to - from })
  }

  // ---- material bruto: o que está importado no projeto do Premiere
  if (b.useRaw)
    for (const x of await host('media', { max: 300 })) {
      if (media.has(x.path)) media.get(x.path)!.bin = 'raw'
      else if (IMAGE.test(x.path) || VIDEO.test(x.path) || AUDIO.test(x.path)) media.set(x.path, { id: 'm' + media.size, bin: 'raw', path: x.path, name: x.name, kind: kindOf(x.path), duration: 0, hasAudio: false, hasVideo: !AUDIO.test(x.path) })
    }

  const tracks: MontageTrack[] = [
    ...extra.filter((t) => t.id === 'borda'),
    ...[...scan.video].reverse().map((t) => ({ id: 'V' + t.index, kind: 'video' as const, name: t.name })),
    ...extra.filter((t) => t.id !== 'borda')
  ]
  return {
    block: b,
    notes,
    data: {
      bins: [
        { id: 'narration', name: 'Fala', role: 'narration' },
        { id: 'raw', name: 'Material bruto', role: 'raw' },
        { id: 'baixo', name: 'Na timeline', role: 'custom' }
      ],
      media: [...media.values()],
      tracks,
      clips,
      markers: [],
      blocks: [b, ...o.others.filter((x) => !x.block.approved).map((x) => ({ ...x.block, track: 'V' + x.track }))]
    }
  }
}

export const clipName = (b: InstructionBlock) => 'Typos · ' + blockLabel(b)
