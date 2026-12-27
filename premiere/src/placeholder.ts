import { promises as fs } from 'fs'
import { join } from 'path'

/** o marcador do bloco: uma imagem translúcida do tamanho da sequência, que o Premiere move e apara como um clipe */
export async function placeholder(dir: string, id: string, seq: { w: number; h: number }): Promise<string> {
  const c = document.createElement('canvas')
  c.width = seq.w
  c.height = seq.h
  const g = c.getContext('2d')!
  const u = Math.min(seq.w, seq.h) / 100
  g.fillStyle = 'rgba(111, 125, 255, 0.10)'
  g.fillRect(0, 0, seq.w, seq.h)
  g.strokeStyle = 'rgba(111, 125, 255, 0.9)'
  g.lineWidth = u * 0.6
  g.setLineDash([u * 3, u * 2])
  g.strokeRect(u, u, seq.w - 2 * u, seq.h - 2 * u)
  const text = 'BLOCO DE INSTRUÇÃO'
  g.font = `600 ${u * 2.6}px "Segoe UI", sans-serif`
  const w = g.measureText(text).width + u * 4
  g.fillStyle = 'rgba(16, 19, 26, 0.85)'
  g.fillRect(u * 3, u * 3, w, u * 5)
  g.fillStyle = '#c9ceff'
  g.textBaseline = 'middle'
  g.fillText(text, u * 5, u * 5.6)
  const blob = await new Promise<Blob>((ok, no) => c.toBlob((b) => (b ? ok(b) : no(new Error('não deu pra desenhar o bloco'))), 'image/png'))
  const file = join(dir, 'blocos', id + '.png')
  await fs.mkdir(join(dir, 'blocos'), { recursive: true })
  await fs.writeFile(file, Buffer.from(await blob.arrayBuffer()))
  return file
}
