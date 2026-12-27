import { describe, expect, it, vi } from 'vitest'
import { deflateSync } from 'zlib'
import { lowerColorMix } from '../css.mjs'
import type { HostClip, HostTrack, Scan } from '../src/host'
import { insideOf } from '../src/importTypos'
import { formatForSeq, layersUnder, whyExport } from '../src/sequence'
import { decodePng, resizeRaw } from '../src/shim/png'

// o código do Typos importa o electron, que no plugin é trocado na compilação
vi.mock('electron', () => ({ app: {}, BrowserWindow: class {} }))

const clip = (o: Partial<HostClip>): HostClip => ({ id: '', name: 'a.mp4', path: 'C:\\v\\a.mp4', kind: 'media', start: 0, end: 10, offset: 0, speed: 1, plain: true, nested: false, adjustment: false, blend: 18, ...o }) as HostClip
const track = (index: number, clips: HostClip[], o: Partial<HostTrack> = {}) => ({ index, name: 'V' + (index + 1), muted: false, mixed: false, clips, ...o }) as HostTrack
const seq = { w: 1920, h: 1080 }
const full = () => seq

describe('o vídeo de baixo', () => {
  const scan = { video: [track(0, [clip({}), clip({ name: 'depois', start: 12, end: 20 })]), track(1, [clip({ name: 'mudo' })], { muted: true }), track(2, [clip({ name: 'marcador', kind: 'place' })]), track(3, [clip({ name: 'em cima' })])], audio: [] } as unknown as Scan
  it('é o que está nas trilhas ligadas até a do bloco, sem marcadores', () => {
    expect(layersUnder(scan, 'b1', 2, 2, 8).map((l) => l.c.name)).toEqual(['a.mp4'])
  })
  it('lê direto do arquivo quando o clipe está sem efeito e na tela toda', () => {
    expect(whyExport([{ c: clip({}), track: track(0, []) }], full, seq)).toBeNull()
  })
  it('pede pro Premiere exportar quando o arquivo sozinho não mostra o que está na tela', () => {
    const why = (o: Partial<HostClip>, t = track(0, []), size: () => { w: number; h: number } | null = full) => whyExport([{ c: clip(o), track: t }], size, seq)
    expect(why({ nested: true })).toContain('aninhada')
    expect(why({ speed: 2 })).toContain('velocidade')
    expect(why({ plain: false })).toContain('efeito')
    expect(why({ path: '' })).toContain('não é um vídeo')
    expect(why({}, track(0, [], { mixed: true }))).toContain('transição')
    expect(why({}, undefined, () => ({ w: 640, h: 360 }))).toContain('tela inteira')
    expect(why({ scale: 50 }, undefined, () => ({ w: 3840, h: 2160 }))).toBeNull()
  })
})

describe('a importação dos estilos', () => {
  it('só copia mídia que está mesmo dentro da pasta do Typos', () => {
    expect(insideOf('C:\\A\\Typos', 'c:\\a\\typos\\format-media\\x.png')).toBe('format-media/x.png')
    expect(insideOf('C:\\A\\Typos', 'C:\\A\\Typos-outro\\x.png')).toBeNull()
    expect(insideOf('C:\\A\\Typos', 'C:\\A\\Typos\\..\\segredo.txt')).toBeNull()
  })
  it('o motion sai na proporção da sequência', () => {
    expect(formatForSeq({ id: 'x', name: 'x', aspect: '16:9', wpm: 150, maxSeconds: null }, { w: 1080, h: 1920 }).aspect).toBe('9:16')
  })
})

describe('os quadros gravados pelo navegador', () => {
  const chunk = (type: string, body: Buffer) => {
    const len = Buffer.alloc(4)
    len.writeUInt32BE(body.length)
    return Buffer.concat([len, Buffer.from(type), body, Buffer.alloc(4)])
  }
  const png = (w: number, h: number, type: number, lines: number[][]) => {
    const head = Buffer.alloc(13)
    head.writeUInt32BE(w, 0)
    head.writeUInt32BE(h, 4)
    head[8] = 8
    head[9] = type
    return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]), chunk('IHDR', head), chunk('IDAT', deflateSync(Buffer.from(lines.flat()))), chunk('IEND', Buffer.alloc(0))])
  }
  it('viram pixels BGRA, com os filtros do PNG desfeitos', () => {
    // linha 1: sem filtro; linha 2: filtro Up (soma a de cima)
    const r = decodePng(png(2, 2, 2, [[0, 10, 20, 30, 40, 50, 60], [2, 1, 1, 1, 2, 2, 2]]))
    expect([...r.data]).toEqual([30, 20, 10, 255, 60, 50, 40, 255, 31, 21, 11, 255, 62, 52, 42, 255])
  })
  it('mudam de tamanho sem perder a cor', () => {
    const r = resizeRaw(decodePng(png(2, 2, 6, [[0, 9, 8, 7, 255, 9, 8, 7, 255], [0, 9, 8, 7, 255, 9, 8, 7, 255]])), 1, 1)
    expect([r.width, r.height, ...r.data]).toEqual([1, 1, 7, 8, 9, 255])
  })
})

describe('as cores no Chromium do Premiere', () => {
  it('color-mix() ganha antes uma versão já calculada', () => {
    const css = lowerColorMix(':root{--a:#ff0000}.x{color:color-mix(in srgb, var(--a) 50%, transparent)}')
    expect(css).toMatch(/color:\s*rgba\(255, ?0, ?0, ?0?\.5\);?\s*color:\s*color-mix/)
  })
})
