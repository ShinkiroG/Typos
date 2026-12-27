import { inflateSync } from 'zlib'

export interface Raw {
  width: number
  height: number
  /** pixels BGRA, na ordem que o ffmpeg recebe (-pix_fmt bgra) */
  data: Buffer
}

/**
 * PNG (8 bits, RGB ou RGBA, sem entrelaçar: o que o Page.captureScreenshot devolve) → pixels BGRA.
 * O Typos grava os quadros crus que a janela do Electron entrega; aqui eles chegam em PNG.
 */
export function decodePng(png: Buffer): Raw {
  if (png.length < 33 || png.readUInt32BE(0) !== 0x89504e47) throw new Error('o quadro não veio em PNG')
  let width = 0
  let height = 0
  let channels = 0
  const idat: Buffer[] = []
  for (let p = 8; p + 8 <= png.length; ) {
    const len = png.readUInt32BE(p)
    const type = png.toString('latin1', p + 4, p + 8)
    const at = p + 8
    if (type === 'IHDR') {
      width = png.readUInt32BE(at)
      height = png.readUInt32BE(at + 4)
      const color = png[at + 9]
      channels = color === 6 ? 4 : color === 2 ? 3 : 0
      if (png[at + 8] !== 8 || !channels || png[at + 12] !== 0) throw new Error('formato de PNG não esperado')
    } else if (type === 'IDAT') idat.push(png.subarray(at, at + len))
    else if (type === 'IEND') break
    p = at + len + 4
  }
  const src = inflateSync(idat.length === 1 ? idat[0] : Buffer.concat(idat))
  const stride = width * channels
  if (src.length < (stride + 1) * height) throw new Error('o quadro veio pela metade')
  unfilter(src, stride, height, channels)
  const data = Buffer.allocUnsafe(width * height * 4)
  let o = 0
  for (let y = 0; y < height; y++) {
    let i = y * (stride + 1) + 1
    for (let x = 0; x < width; x++, i += channels, o += 4) {
      data[o] = src[i + 2]
      data[o + 1] = src[i + 1]
      data[o + 2] = src[i]
      data[o + 3] = channels === 4 ? src[i + 3] : 255
    }
  }
  return { width, height, data }
}

/** desfaz o filtro de cada linha no próprio buffer (1 byte de filtro + a linha) */
function unfilter(b: Buffer, stride: number, height: number, bpp: number) {
  for (let y = 0; y < height; y++) {
    const row = y * (stride + 1) + 1
    const up = row - (stride + 1)
    const end = row + stride
    switch (b[row - 1]) {
      case 0:
        break
      case 1:
        for (let i = row + bpp; i < end; i++) b[i] = b[i] + b[i - bpp]
        break
      case 2:
        if (y) for (let i = row, u = up; i < end; i++, u++) b[i] = b[i] + b[u]
        break
      case 3:
        for (let i = row, u = up; i < end; i++, u++) b[i] = b[i] + (((i - row >= bpp ? b[i - bpp] : 0) + (y ? b[u] : 0)) >> 1)
        break
      case 4:
        for (let i = row, u = up; i < end; i++, u++) {
          const a = i - row >= bpp ? b[i - bpp] : 0
          const c = y ? b[u] : 0
          const d = y && i - row >= bpp ? b[u - bpp] : 0
          const pa = Math.abs(c - d)
          const pb = Math.abs(a - d)
          const pc = Math.abs(a + c - 2 * d)
          b[i] = b[i] + (pa <= pb && pa <= pc ? a : pb <= pc ? c : d)
        }
        break
      default:
        throw new Error('filtro de PNG desconhecido')
    }
  }
}

/** muda o tamanho pelo pixel mais próximo (só acontece se um quadro sair 1 px diferente do primeiro) */
export function resizeRaw(r: Raw, width: number, height: number): Raw {
  if (r.width === width && r.height === height) return r
  const data = Buffer.allocUnsafe(width * height * 4)
  for (let y = 0; y < height; y++) {
    const sy = Math.min(r.height - 1, Math.floor((y * r.height) / height))
    for (let x = 0; x < width; x++) {
      const sx = Math.min(r.width - 1, Math.floor((x * r.width) / width))
      r.data.copy(data, (y * width + x) * 4, (sy * r.width + sx) * 4, (sy * r.width + sx) * 4 + 4)
    }
  }
  return { width, height, data }
}
