import { afterEach, describe, expect, it, vi } from 'vitest'
import { act, createElement as h } from 'react'
import { createRoot } from 'react-dom/client'
import { Schema } from '@tiptap/pm/model'
import { Hold } from '../components/Hold'
import { indexClips } from '../montage/clipIndex'
import { butted } from '../montage/engine'
import { Holding } from '../audioCache'
import { buildTiming, clipEndT, computeStats, docBlocks, type MontageClip } from '../lib'

const clip = (id: string, track: string, start: number, len: number, p: Partial<MontageClip> = {}): MontageClip => ({ id, track, media: 'm', start, in: 0, out: len, ...p })

describe('índice dos cortes da timeline', () => {
  it('acha os mesmos vizinhos e pares que procurar em todos', () => {
    const clips: MontageClip[] = []
    for (const track of ['A', 'B']) {
      let t = 0
      for (let i = 0; i < 120; i++) {
        // tempos quebrados, com vãos de tamanhos em volta da folga do "colado"
        const len = 0.3 + ((i * 7919) % 1000) / 333
        clips.push(clip(track + i, track, t, len, { splice: i % 2 ? 0.02 : undefined, link: i % 3 ? undefined : 'L' + i }))
        t = clipEndT(clips[clips.length - 1]) + [0, 0.0005, 0.0019, 0.0021, 0.5][i % 5]
      }
    }
    const ix = indexClips(clips)
    for (const c of clips) {
      expect(ix.byTrack.get(c.track)).toContain(c)
      expect(ix.linked.has(c.id)).toBe(!!c.link && clips.some((x) => x.link === c.link && x.id !== c.id))
      if (c.splice) expect(ix.before.get(c.id)).toBe(clips.find((x) => x.id !== c.id && x.track === c.track && butted(x, c)))
    }
  })
})

describe('contas do roteiro por bloco', () => {
  const schema = new Schema({
    nodes: {
      doc: { content: 'block+' },
      paragraph: { group: 'block', content: 'text*', attrs: { seconds: { default: null } } },
      chapter: { group: 'block', content: 'text*' },
      sonora: { group: 'block', content: 'text*', attrs: { seconds: { default: 5 } } },
      text: {}
    }
  })
  const p = (text: string, seconds: number | null = null) => schema.node('paragraph', { seconds }, text ? schema.text(text) : [])
  const ch = schema.node('chapter', null, schema.text('Começo'))
  const say = p('uma  fala qualquer')

  it('um bloco reaproveitado em outro lugar tem a posição e o tempo do lugar novo', () => {
    const a = schema.node('doc', null, [ch, say])
    const b = schema.node('doc', null, [ch, p('outra antes'), schema.node('sonora'), say])
    expect(buildTiming(a, 60).words.map((w) => a.textBetween(w.from, w.to))).toEqual(['uma', 'fala', 'qualquer'])
    const t = buildTiming(b, 60)
    expect(t.words.map((w) => b.textBetween(w.from, w.to))).toEqual(['outra', 'antes', 'uma', 'fala', 'qualquer'])
    expect(t.words[2].start).toBeCloseTo(7)
    expect(t.total).toBeCloseTo(10)
    expect(computeStats(b, 60)).toMatchObject({ words: 5, seconds: 10, chapters: 1, sonoras: 1 })
  })

  it('fala com ritmo próprio sai marcada; a lista de blocos é a mesma enquanto o texto não muda', () => {
    const d = schema.node('doc', null, [p('devagar', 9), say])
    expect(buildTiming(d, 60).segments.map((s) => !!s.custom)).toEqual([true, false])
    expect(docBlocks(d)).toBe(docBlocks(d))
    expect(docBlocks(d)[0]).toEqual({ index: 0, type: 'paragraph', text: 'devagar', seconds: 9 })
  })
})

describe('tela escondida', () => {
  it('não redesenha à toa, mas acompanha os dados dela', () => {
    ;(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true
    const seen: number[] = []
    const Child = ({ v }: { v: number }) => (seen.push(v), null)
    const root = createRoot(document.createElement('div'))
    const show = (active: boolean, dep: string, v: number) => act(() => root.render(h(Hold, { active, deps: [dep], children: h(Child, { v }) })))
    show(true, 'a', 1)
    show(true, 'a', 2)
    show(false, 'a', 3) // saiu da frente: fica sabendo
    show(false, 'a', 4) // escondida e nada dela mudou
    show(false, 'b', 5) // mudou um dado dela
    show(true, 'b', 6) // voltou
    expect(seen).toEqual([1, 2, 3, 5, 6])
    act(() => root.unmount())
  })
})

describe('áudio decodificado dividido', () => {
  afterEach(() => vi.unstubAllGlobals())
  const stub = (ok = true) => {
    const decode = vi.fn(async () => ({}) as AudioBuffer)
    vi.stubGlobal('fetch', vi.fn(async () => ({ ok, arrayBuffer: async () => new ArrayBuffer(4) })))
    vi.stubGlobal('OfflineAudioContext', class { decodeAudioData = decode })
    return decode
  }

  it('dois players usam a mesma cópia; ela só sai da memória quando os dois fecham', async () => {
    const decode = stub()
    const [a, b, c] = [new Holding(), new Holding(), new Holding()]
    expect(await a.take('x.wav', 48000)).toBe(await b.take('x.wav', 48000))
    expect(decode).toHaveBeenCalledTimes(1)
    a.release()
    await c.take('x.wav', 48000)
    expect(decode).toHaveBeenCalledTimes(1)
    b.release()
    c.release()
    await new Holding().take('x.wav', 48000)
    expect(decode).toHaveBeenCalledTimes(2)
  })

  it('um arquivo que falhou é tentado de novo', async () => {
    stub(false)
    const a = new Holding()
    await expect(a.take('y.wav', 48000)).rejects.toThrow()
    const decode = stub()
    await a.take('y.wav', 48000)
    expect(decode).toHaveBeenCalledTimes(1)
    a.release()
  })
})
