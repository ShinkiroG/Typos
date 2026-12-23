import { fileUrl } from './lib'

/**
 * Áudio decodificado, um só pro app inteiro. A narração toca na Montagem, na timeline do roteiro e nos
 * recortes, e cada uma tinha a cópia dela na memória (perto de 700 MB por hora de som). Quem usa pega com
 * `take` e devolve com `drop`; quando ninguém mais usa, a memória é liberada.
 */
const held = new Map<string, { buffer: Promise<AudioBuffer>; users: number }>()

/** decodifica (ou reaproveita) um arquivo, na taxa da saída de som */
export function take(path: string, sampleRate: number): Promise<AudioBuffer> {
  const key = keyOf(path, sampleRate)
  let e = held.get(key)
  if (!e) {
    const buffer = (async () => {
      const res = await fetch(fileUrl(path))
      if (!res.ok) throw new Error(`Não achei o áudio ${path}`)
      // fora do contexto que toca: quem pediu primeiro pode fechar o dele no meio
      return new OfflineAudioContext(1, 1, sampleRate).decodeAudioData(await res.arrayBuffer())
    })()
    e = { buffer, users: 0 }
    held.set(key, e)
    // deu errado: a próxima tentativa lê de novo
    const mine = e
    buffer.catch(() => held.get(key) === mine && held.delete(key))
  }
  e.users++
  return e.buffer
}

/** quem pegou não precisa mais */
export function drop(path: string, sampleRate: number) {
  const key = keyOf(path, sampleRate)
  const e = held.get(key)
  if (e && --e.users <= 0) held.delete(key)
}

const keyOf = (path: string, sampleRate: number) => `${sampleRate}|${path}`

/** o que um player pegou, pra devolver tudo de uma vez quando ele fechar */
export class Holding {
  private items: [string, number][] = []
  private closed = false

  take(path: string, sampleRate: number) {
    const buffer = take(path, sampleRate)
    if (this.closed) drop(path, sampleRate)
    else {
      const item: [string, number] = [path, sampleRate]
      this.items.push(item)
      buffer.catch(() => (this.items = this.items.filter((x) => x !== item)))
    }
    return buffer
  }

  release() {
    this.closed = true
    for (const [path, rate] of this.items) drop(path, rate)
    this.items = []
  }
}
