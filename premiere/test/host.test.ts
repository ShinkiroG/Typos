import { readFileSync } from 'fs'
import { join } from 'path'
import { runInNewContext } from 'vm'
import { describe, expect, it } from 'vitest'

const code = readFileSync(join(__dirname, '../host/host.jsx'), 'utf8')

describe('o script do Premiere', () => {
  const load = (project: object) => {
    const g = { app: { version: '26.5.2', path: '', project }, $: {} as { global?: object } } as { app: object; $: { global?: object }; typosHost?: (n: string, a?: object) => string }
    g.$.global = g
    runInNewContext(code, g)
    return JSON.parse(g.typosHost!('pulse'))
  }
  const seq = { sequenceID: 's', name: 'Sequence 01', frameSizeHorizontal: 1920, frameSizeVertical: 1080, timebase: '8475667200' }

  it('acha a sequência mesmo que a agulha, a marcação e a seleção falhem', () => {
    const r = load({ path: 'G:\\Vídeos\\HERÓI.prproj', activeSequence: seq })
    expect(r.ok.seq).toMatchObject({ name: 'Sequence 01', t: 0, from: -1 })
    expect(r.ok.project).toBe('G:\\Vídeos\\HERÓI.prproj')
  })
  it('sem sequência ativa, usa a única do projeto; com várias, não escolhe', () => {
    expect(load({ path: '', activeSequence: null, sequences: { numSequences: 1, 0: seq } }).ok.seq.name).toBe('Sequence 01')
    expect(load({ path: '', activeSequence: null, sequences: { numSequences: 2, 0: seq, 1: seq } }).ok.seq).toBeNull()
  })
})
