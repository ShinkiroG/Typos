import { createServer } from 'http'
import { createReadStream, promises as fs } from 'fs'
import { randomBytes } from 'crypto'
import { basename, dirname, extname, resolve } from 'path'
import { plugDir, typosDir } from './paths'

/**
 * O rs://local/ do Typos (imagens, sons, vídeos e demos do PC na tela), feito com um servidor que só este
 * computador alcança: endereço 127.0.0.1, porta sorteada e um segredo novo a cada abertura do painel.
 */

const MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.bmp': 'image/bmp',
  '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.mp4': 'video/mp4',
  '.m4v': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.html': 'text/html; charset=utf-8'
}

const secret = randomBytes(24).toString('hex')

/** ajustes (com as chaves de API) nunca saem por aqui, nem os do plugin nem os do Typos */
function isPrivate(p: string) {
  const dir = dirname(resolve(p)).toLowerCase()
  return [plugDir(), typosDir()].some((d) => resolve(d).toLowerCase() === dir) && !MIME[extname(p).toLowerCase()]
}

/** a mesma regra do Typos pro HTML escrito pela IA: roda isolado, sem ler arquivos nem falar com a internet */
const htmlCsp = (origin: string) =>
  [
    "default-src 'none'",
    "script-src 'unsafe-inline' 'unsafe-eval'",
    `style-src 'unsafe-inline' ${origin} data:`,
    `img-src ${origin} data: blob:`,
    `media-src ${origin} data: blob:`,
    `font-src ${origin} data:`,
    "connect-src 'none'",
    "form-action 'none'",
    "base-uri 'none'"
  ].join('; ')

/** sobe o servidor e devolve o começo dos endereços: <base><caminho absoluto codificado> */
export function serveFiles(): Promise<string> {
  let base = ''
  const server = createServer(async (req, res) => {
    const end = (code: number, headers = {}) => {
      res.writeHead(code, headers)
      res.end()
    }
    try {
      const [, key, enc] = (req.url ?? '').split('?')[0].split('/')
      if (key !== secret || !enc || req.headers.host !== new URL(base).host) return end(403)
      const p = decodeURIComponent(enc)
      if (isPrivate(p)) return end(403)
      const st = await fs.stat(p).catch(() => null)
      if (!st?.isFile()) return end(404)
      const ext = extname(p).toLowerCase()
      const headers: Record<string, string | number> = {
        'Access-Control-Allow-Origin': '*',
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-cache',
        'Content-Type': MIME[ext] ?? 'application/octet-stream'
      }
      if (ext === '.html') headers['Content-Security-Policy'] = htmlCsp(new URL(base).origin)
      const m = /bytes=(\d*)-(\d*)/.exec(req.headers.range ?? '')
      let start = 0
      let last = st.size - 1
      let code = 200
      if (m && st.size > 0 && (m[1] || m[2])) {
        start = m[1] ? Number(m[1]) : Math.max(0, st.size - Number(m[2]))
        if (m[1] && m[2]) last = Math.min(Number(m[2]), last)
        if (start > last) return end(416, { ...headers, 'Content-Range': `bytes */${st.size}` })
        headers['Content-Range'] = `bytes ${start}-${last}/${st.size}`
        code = 206
      }
      headers['Content-Length'] = Math.max(0, last - start + 1)
      res.writeHead(code, headers)
      if (req.method === 'HEAD' || st.size === 0) return void res.end()
      const s = createReadStream(p, { start, end: last, highWaterMark: 512 * 1024 })
      s.on('error', () => res.destroy())
      res.on('close', () => s.destroy())
      s.pipe(res)
    } catch {
      end(500)
    }
  })
  return new Promise((ok, no) => {
    server.on('error', no)
    server.listen(0, '127.0.0.1', () => {
      const a = server.address()
      base = `http://127.0.0.1:${typeof a === 'object' && a ? a.port : 0}/${secret}/`
      ok(base)
    })
  })
}

/** o caminho do PC por trás de um endereço deste servidor (null se não for um) */
export const pathOfUrl = (url: string) => (url.includes(secret) ? decodeURIComponent(basename(new URL(url).pathname)) : null)
