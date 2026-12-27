/**
 * O Chromium do Premiere não conhece color-mix(). Cada declaração que usa ganha antes uma versão com a
 * cor já calculada; um navegador novo usa a de sempre, que continua logo depois.
 */

const hex = (h) => {
  let s = h.slice(1)
  if (s.length <= 4) s = [...s].map((c) => c + c).join('')
  const n = [0, 2, 4, 6].map((i) => parseInt(s.slice(i, i + 2) || 'ff', 16))
  return [n[0], n[1], n[2], n[3] / 255]
}

function color(text, vars, depth = 0) {
  const t = text.trim()
  if (/^#[0-9a-f]{3,8}$/i.test(t)) return hex(t)
  if (t === 'transparent') return [0, 0, 0, 0]
  if (t === 'white') return [255, 255, 255, 1]
  if (t === 'black') return [0, 0, 0, 1]
  const rgb = t.match(/^rgba?\(([^)]+)\)$/i)
  if (rgb) {
    const n = rgb[1].split(/[\s,/]+/).filter(Boolean).map((x) => (x.endsWith('%') ? parseFloat(x) / 100 : Number(x)))
    return [n[0], n[1], n[2], n[3] ?? 1]
  }
  // cor que muda por elemento (--blk, --tc…): sem valor fixo, vale a de destaque
  const v = t.match(/^var\((--[\w-]+)/)
  if (v && depth < 5) return color(vars.get(v[1]) ?? vars.get('--accent') ?? '#6f7dff', vars, depth + 1)
  return null
}

/** separa por vírgula sem entrar nos parênteses */
function split(s) {
  const out = ['']
  let d = 0
  for (const c of s) {
    if (c === '(') d++
    if (c === ')') d--
    if (c === ',' && !d) out.push('')
    else out[out.length - 1] += c
  }
  return out
}

function mix(args, vars) {
  const [, a, b] = split(args)
  const part = (s) => {
    const m = s.trim().match(/^(.*?)(?:\s+([\d.]+)%)?$/s)
    return { c: color(m[1], vars), p: m[2] === undefined ? null : Number(m[2]) / 100 }
  }
  const x = part(a)
  const y = part(b)
  if (!x.c || !y.c) return null
  const p = x.p ?? (y.p === null ? 0.5 : 1 - y.p)
  const alpha = x.c[3] * p + y.c[3] * (1 - p)
  const ch = [0, 1, 2].map((i) => (alpha ? Math.round((x.c[i] * x.c[3] * p + y.c[i] * y.c[3] * (1 - p)) / alpha) : 0))
  return `rgba(${ch.join(',')},${Math.round(alpha * 1000) / 1000})`
}

/** troca cada color-mix(...) de um valor; null se algum não deu */
function flat(value, vars) {
  let v = value
  for (let at = v.lastIndexOf('color-mix('); at >= 0; at = v.lastIndexOf('color-mix(')) {
    let d = 0
    let end = at + 9
    for (; end < v.length; end++) {
      if (v[end] === '(') d++
      if (v[end] === ')' && !--d) break
    }
    const c = mix(v.slice(at + 10, end), vars)
    if (!c) return null
    v = v.slice(0, at) + c + v.slice(end + 1)
  }
  return v
}

export function lowerColorMix(css) {
  const vars = new Map()
  for (const m of css.matchAll(/:root\s*\{([^}]*)\}/g)) for (const d of m[1].matchAll(/(--[\w-]+)\s*:\s*([^;]+)/g)) vars.set(d[1], d[2].trim())
  return css.replace(/([{;]\s*)([\w-]+)(\s*:\s*)([^;{}]*color-mix\([^;{}]*)/g, (all, pre, prop, sep, value) => {
    const v = flat(value, vars)
    return v ? `${pre}${prop}${sep}${v};${prop}${sep}${value}` : all
  })
}
