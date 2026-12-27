import { describe, expect, it, vi } from 'vitest'
import { blockPrompt, heardAround, newBlock } from '../montage/blocks'
import { api, type MontageData } from '../lib'

/** uma palavra por segundo, de 0 a 30 */
const words = Array.from({ length: 30 }, (_, i) => ({ s: i + 0.2, e: i + 0.7, w: `p${i}` }))
const data: MontageData = {
  bins: [{ id: 'narr', name: 'Narração', role: 'narration' }],
  media: [{ id: 'n', bin: 'narr', path: '/p/voz.wav', name: 'voz.wav', kind: 'audio', duration: 30, hasAudio: true, hasVideo: false }],
  tracks: [
    { id: 'V1', kind: 'video', name: 'V1' },
    { id: 'A1', kind: 'audio', name: 'A1' }
  ],
  clips: [{ id: 'c', media: 'n', track: 'A1', start: 0, in: 0, out: 30 }]
}

describe('A fala em volta do bloco', () => {
  const listen = (start: number, end: number, context: { before: number; after: number }) => {
    api.transcribe = vi.fn().mockResolvedValue({ words })
    return heardAround(data, newBlock('V1', start, end), 'pt', context)
  }

  it('separa o que é do bloco do que vem antes e depois, com o tempo contado do início do bloco', async () => {
    const r = await listen(10, 14, { before: 3, after: 2 })
    expect(r.words.map((w) => w.w)).toEqual(['p10', 'p11', 'p12', 'p13'])
    expect(r.words[0].t).toBeCloseTo(0.2)
    expect(r.around.before.map((w) => w.w)).toEqual(['p7', 'p8', 'p9'])
    expect(r.around.before[0].t).toBeCloseTo(-2.8)
    expect(r.around.after.map((w) => w.w)).toEqual(['p14', 'p15'])
  })
  it('no começo da timeline não há antes, e o tempo do bloco continua certo', async () => {
    const r = await listen(1, 3, { before: 8, after: 0 })
    expect(r.around.before.map((w) => w.w)).toEqual(['p0'])
    expect(r.words.map((w) => [w.w, Number(w.t.toFixed(1))])).toEqual([
      ['p1', 0.2],
      ['p2', 1.2]
    ])
    expect(r.around.after).toEqual([])
  })
  it('o pedido leva a fala em volta só quando ela é dada', () => {
    const base = { block: newBlock('V1', 10, 14), heard: [], hasAudio: true, scriptHere: [], falas: '', files: [], size: { w: 480, h: 270 } }
    const p = blockPrompt({ ...base, around: { before: [{ t: -1, w: 'antes' }], after: [{ t: 4.2, w: 'depois' }] } })
    expect(p).toContain('só contexto')
    expect(p).toMatch(/antes[\s\S]*depois/)
    expect(blockPrompt(base)).not.toContain('falado antes e depois')
  })
})
