import { memo, useEffect, useState, type ReactNode } from 'react'

interface Props {
  /** está na tela? */
  active: boolean
  /** o que essa parte mostra ou usa: mudou, ela é atualizada mesmo escondida (tarefas em segundo plano leem daqui) */
  deps: unknown[]
  children: ReactNode
}

/**
 * Parte da tela que fica montada mesmo escondida (Montagem, Render, Clipes…). Na frente, redesenha como
 * sempre; escondida, só quando os dados dela mudam, em vez de a cada tecla digitada no roteiro.
 */
export const Hold = memo(
  function Hold({ children }: Props) {
    return <>{children}</>
  },
  (a, b) => !a.active && !b.active && a.deps.length === b.deps.length && a.deps.every((d, i) => Object.is(d, b.deps[i]))
)

/** o valor depois que ele para de mudar por `ms` (um arrasto muda a montagem dezenas de vezes por segundo) */
export function useSettled<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setSettled(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return settled
}
