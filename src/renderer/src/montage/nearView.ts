/**
 * Avisa quando um elemento chega perto da área visível de uma caixa que rola (e quando sai). Um observador
 * por caixa, dividido por todos: a timeline tem centenas de ondas de áudio e só as que aparecem precisam
 * estar desenhadas.
 */
const observers = new WeakMap<Element, { io: IntersectionObserver; calls: Map<Element, (near: boolean) => void> }>()

export function watchNear(root: Element, el: Element, call: (near: boolean) => void) {
  let o = observers.get(root)
  if (!o) {
    const calls = new Map<Element, (near: boolean) => void>()
    // uma tela de folga pra cada lado: rolando, a onda já está pronta quando aparece
    const io = new IntersectionObserver((list) => list.forEach((e) => calls.get(e.target)?.(e.isIntersecting)), { root, rootMargin: '100% 100%' })
    o = { io, calls }
    observers.set(root, o)
  }
  const { io, calls } = o
  calls.set(el, call)
  io.observe(el)
  return () => {
    calls.delete(el)
    io.unobserve(el)
  }
}
