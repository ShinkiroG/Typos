/** as conversas com o Premiere: cada função daqui chama a de mesmo nome em host/host.jsx */

export interface SeqInfo {
  id: string
  name: string
  w: number
  h: number
  fps: number
  /** agulha (s) */
  t: number
  /** entrada e saída marcadas na sequência (sem marca, o Premiere devolve um número negativo enorme) */
  from: number
  to: number
}

/** um bloco na timeline: o marcador (place) ou o motion já aprovado (clip) */
export interface OnTimeline {
  id: string
  kind: 'place' | 'clip'
  path: string
  track: number
  start: number
  end: number
  /** segundo do arquivo que toca no começo do clipe */
  offset: number
  name: string
}

export interface Pulse {
  version: string
  app: string
  project: string
  seq: SeqInfo | null
  sel?: OnTimeline[]
}

export interface HostClip extends OnTimeline {
  speed: number
  nested: boolean
  plain?: boolean
  scale?: number
  blend?: string
  adjustment?: boolean
  db?: number
}
export interface HostTrack {
  index: number
  name: string
  muted: boolean
  /** tem transição do Premiere no trecho */
  mixed: boolean
  clips: HostClip[]
}
export interface Scan {
  /** de baixo pra cima, como o Premiere numera (0 = V1) */
  video: HostTrack[]
  audio: HostTrack[]
}

interface Calls {
  pulse: (a?: object) => Pulse
  blocks: (a?: object) => OnTimeline[]
  scan: (a: { from: number; to: number }) => Scan
  media: (a: { max: number }) => { path: string; name: string }[]
  add: (a: { id: string; png: string; name: string; start: number; end: number }) => OnTimeline
  move: (a: { id: string; start: number; end: number }) => OnTimeline
  rename: (a: { id: string; name: string }) => true
  drop: (a: { id: string }) => true
  select: (a: { id: string; go?: boolean }) => true
  swap: (a: { id: string; file: string; name: string; fit: boolean; sound?: string; seconds: number }) => OnTimeline
  render: (a: { file: string; preset: string; from: number; to: number; above: number | null; onlyAudio?: Record<number, boolean> }) => string
}

type Cep = { evalScript: (code: string, cb: (r: string) => void) => void; getHostEnvironment?: () => string; registerKeyEventsInterest?: (json: string) => void }
export const cep = () => (window as unknown as { __adobe_cep__?: Cep }).__adobe_cep__

const evalHost = (code: string, timeout = 0) =>
  new Promise<string>((ok, no) => {
    const c = cep()
    if (!c) return no(new Error('O painel precisa ser aberto dentro do Premiere.'))
    if (timeout) setTimeout(() => no(new Error('O Premiere não respondeu ao painel. Se o painel Adobe Stock estiver aberto, feche ele e reinicie o Premiere: algumas versões travam os plugins por causa dele.')), timeout)
    c.evalScript(code, ok)
  })

/**
 * Leva o host.jsx pro Premiere. O código vai dentro do próprio pedido, sem depender do caminho da pasta do
 * plugin, e um erro de leitura volta com a linha em vez de sumir.
 */
async function loadHost() {
  const said = await evalHost(`(function(){try{eval(${JSON.stringify(HOST_CODE)});return 'ok'}catch(e){return String(e.message||e)+' (linha '+e.line+')'}})()`, 15000)
  if (said !== 'ok') throw new Error(`O Premiere não carregou a parte do plugin que mexe na timeline: ${said}`)
}

// um pedido de cada vez: o Premiere roda um script por vez e a exportação de um trecho trava ele por alguns segundos
let chain: Promise<unknown> = Promise.resolve()
const MISSING = 'typos:falta'

export function host<K extends keyof Calls>(name: K, args?: Parameters<Calls[K]>[0]): Promise<ReturnType<Calls[K]>> {
  const job = async () => {
    const data = JSON.stringify(args ?? {}).replace(/[\u007f-\uffff]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'))
    // só a leitura de rotina tem limite: exportar um trecho pode levar minutos
    const ask = () => evalHost(`(typeof $.global.typosHost === 'function') ? $.global.typosHost(${JSON.stringify(name)}, ${data}) : '${MISSING}'`, name === 'pulse' ? 15000 : 0)
    let raw = await ask()
    if (raw === MISSING) {
      await loadHost()
      raw = await ask()
    }
    let r: { ok?: ReturnType<Calls[K]>; error?: string }
    try {
      r = JSON.parse(raw)
    } catch {
      throw new Error(`O Premiere não respondeu direito (${name}: ${String(raw).slice(0, 200) || 'vazio'}).`)
    }
    if (r.error !== undefined) throw new Error(r.error)
    return r.ok as ReturnType<Calls[K]>
  }
  const p = chain.then(job, job)
  chain = p.catch(() => null)
  return p
}

/** a versão do Premiere sem passar pelo script dele (que pode ser justamente o que não responde) */
export function premiereVersion() {
  try {
    return String(JSON.parse(cep()?.getHostEnvironment?.() ?? '{}').appVersion ?? '?')
  } catch {
    return '?'
  }
}
