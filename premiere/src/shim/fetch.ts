import http, { type IncomingMessage } from 'http'
import https from 'https'
import { Readable } from 'stream'

/**
 * fetch pro código do Typos que roda no processo principal (OpenAI, ElevenLabs, modelos do Whisper).
 * No painel o fetch é o do navegador, com regras de site; este sai pelo Node, como no Typos.
 */

type Init = { method?: string; headers?: Record<string, string>; body?: string | Uint8Array; redirect?: string }

class Reply {
  readonly status: number
  readonly ok: boolean
  readonly headers: { get: (k: string) => string | null }
  constructor(readonly body: IncomingMessage) {
    this.status = body.statusCode ?? 0
    this.ok = this.status >= 200 && this.status < 300
    this.headers = {
      get: (k) => {
        const v = body.headers[k.toLowerCase()]
        return v === undefined ? null : Array.isArray(v) ? v.join(', ') : v
      }
    }
  }
  private async all() {
    const parts: Buffer[] = []
    for await (const c of this.body) parts.push(c as Buffer)
    return Buffer.concat(parts)
  }
  async arrayBuffer() {
    const b = await this.all()
    return b.buffer.slice(b.byteOffset, b.byteOffset + b.length) as ArrayBuffer
  }
  async text() {
    return (await this.all()).toString('utf8')
  }
  async json() {
    return JSON.parse(await this.text())
  }
}

export function nodeFetch(url: string, init: Init = {}, hops = 0): Promise<Reply> {
  return new Promise((ok, no) => {
    const u = new URL(url)
    const lib = u.protocol === 'http:' ? http : https
    const body = init.body === undefined ? null : Buffer.from(init.body as string)
    const headers: Record<string, string> = { 'User-Agent': 'typos', ...init.headers, ...(body ? { 'Content-Length': String(body.length) } : {}) }
    const req = lib.request(u, { method: init.method ?? 'GET', headers }, (res) => {
      const to = res.headers.location
      if (to && [301, 302, 303, 307, 308].includes(res.statusCode ?? 0)) {
        res.resume()
        if (hops > 8) return no(new Error('redirecionamentos demais'))
        const next = new URL(to, u)
        // outro site não recebe a chave
        const kept = Object.fromEntries(Object.entries(init.headers ?? {}).filter(([k]) => next.host === u.host || !/^(authorization|xi-api-key|x-api-key)$/i.test(k)))
        return nodeFetch(next.href, { ...init, headers: kept }, hops + 1).then(ok, no)
      }
      ok(new Reply(res))
    })
    req.on('error', no)
    req.end(body ?? undefined)
  })
}

/** Readable.fromWeb do código do Typos: aqui o corpo já é um stream do Node */
export const fromWeb = (body: unknown) => body as Readable
