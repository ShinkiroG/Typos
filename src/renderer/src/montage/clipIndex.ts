import { clipEndT, type MontageClip } from '../lib'
import { butted } from './engine'

/** o que a timeline pergunta de cada corte ao desenhar, respondido de uma vez (com centenas de cortes, procurar em todos pra cada um pesa) */
export interface ClipIndex {
  byTrack: Map<string, MontageClip[]>
  /** cortes que têm o outro lado do par (vídeo ↔ som) na timeline */
  linked: Set<string>
  /** o corte colado antes deste, na mesma faixa (só dos que têm crossfade) */
  before: Map<string, MontageClip>
}

const SLOT = 0.002

export function indexClips(clips: MontageClip[]): ClipIndex {
  const byTrack = new Map<string, MontageClip[]>()
  const pairs = new Map<string, number>()
  for (const c of clips) {
    const list = byTrack.get(c.track)
    if (list) list.push(c)
    else byTrack.set(c.track, [c])
    if (c.link) pairs.set(c.link, (pairs.get(c.link) ?? 0) + 1)
  }
  const linked = new Set(clips.filter((c) => c.link && pairs.get(c.link)! > 1).map((c) => c.id))
  const before = new Map<string, MontageClip>()
  for (const list of byTrack.values()) {
    const spliced = list.filter((c) => c.splice)
    if (!spliced.length) continue
    // cortes pelo fim, em gavetas do tamanho da folga: o vizinho está na gaveta do começo do corte ou nas do lado
    const ends = new Map<number, number[]>()
    list.forEach((c, i) => {
      const k = Math.floor(clipEndT(c) / SLOT)
      ends.set(k, [...(ends.get(k) ?? []), i])
    })
    for (const c of spliced) {
      const k = Math.floor(c.start / SLOT)
      const near = [k - 1, k, k + 1].flatMap((x) => ends.get(x) ?? []).sort((a, b) => a - b)
      const i = near.find((x) => list[x].id !== c.id && butted(list[x], c))
      if (i !== undefined) before.set(c.id, list[i])
    }
  }
  return { byTrack, linked, before }
}
