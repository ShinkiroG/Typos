/** o que o Chromium do CEP 11 (Premiere mais antigo) ainda não tem e o código do Typos ou as bibliotecas usam */
const add = (o: any, k: string, value: unknown) => k in o || Object.defineProperty(o, k, { value, writable: true, configurable: true })

function at(this: ArrayLike<unknown>, i: number) {
  const n = Math.trunc(i) || 0
  return this[n < 0 ? this.length + n : n]
}
add(Array.prototype, 'at', at)
add(String.prototype, 'at', at)
add(Array.prototype, 'findLast', function (this: unknown[], f: (x: unknown, i: number, a: unknown[]) => boolean) {
  for (let i = this.length - 1; i >= 0; i--) if (f(this[i], i, this)) return this[i]
})
add(Array.prototype, 'findLastIndex', function (this: unknown[], f: (x: unknown, i: number, a: unknown[]) => boolean) {
  for (let i = this.length - 1; i >= 0; i--) if (f(this[i], i, this)) return i
  return -1
})
add(Object, 'hasOwn', (o: object, k: PropertyKey) => Object.prototype.hasOwnProperty.call(o, k))
add(crypto, 'randomUUID', () => {
  const b = crypto.getRandomValues(new Uint8Array(16))
  b[6] = (b[6] & 15) | 64
  b[8] = (b[8] & 63) | 128
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
})
// basta pro que o Typos copia com ela: dados de JSON (estilos, nós do texto)
add(window, 'structuredClone', (v: unknown) => (v === undefined ? v : JSON.parse(JSON.stringify(v))))
export {}
