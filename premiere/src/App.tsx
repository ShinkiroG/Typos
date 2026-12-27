import { useCallback, useEffect, useRef, useState } from 'react'
import { X } from 'lucide-react'
import { api, migrateFormat, type Format } from '@typos/renderer/src/lib'
import { StyleStudio } from '@typos/renderer/src/style/StyleStudio'
import { AskDialog } from '@typos/renderer/src/components/AskDialog'
import { Blocos } from './Blocos'
import { Ajustes } from './Ajustes'
import { host, premiereVersion, type Pulse } from './host'

type Tab = 'blocos' | 'estilo' | 'ajustes'
const NOTHING: Pulse = { version: '', app: '', project: '', seq: null }

/** a imagem ou o vídeo aberto em tela cheia no painel (o Estilo pede pelo evento rs:preview) */
function Lightbox() {
  const [src, setSrc] = useState<string | null>(null)
  useEffect(() => {
    const show = (e: Event) => setSrc((e as CustomEvent<string>).detail)
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setSrc(null)
    window.addEventListener('rs:preview', show)
    window.addEventListener('keydown', esc)
    return () => {
      window.removeEventListener('rs:preview', show)
      window.removeEventListener('keydown', esc)
    }
  }, [])
  if (!src) return null
  return (
    <div className="lightbox" onClick={() => setSrc(null)}>
      {/\.(mp4|webm|mov|m4v)(#|$)/i.test(decodeURIComponent(src)) ? <video src={src} controls autoPlay onClick={(e) => e.stopPropagation()} /> : <img src={src} />}
    </div>
  )
}

export function App({ welcome }: { welcome: string }) {
  const [tab, setTab] = useState<Tab>('blocos')
  const [pulse, setPulse] = useState<Pulse>(NOTHING)
  const [trouble, setTrouble] = useState('')
  const [formats, setFormats] = useState<Format[] | null>(null)
  const formatsRef = useRef<Format[]>([])
  const [styleId, setStyleId] = useState('')
  const [note, setNote] = useState<{ text: string; bad?: boolean } | null>(welcome ? { text: welcome } : null)

  useEffect(() => {
    api.loadFormats().then((fs: Format[]) => {
      const list = fs.map(migrateFormat)
      formatsRef.current = list
      setFormats(list)
      setStyleId((id) => id || list[0]?.id || '')
    })
  }, [])
  /** a lista de estilos do plugin: muda aqui e no disco (nunca no Typos) */
  const changeFormats = useCallback((next: Format[] | ((cur: Format[]) => Format[])) => {
    const list = typeof next === 'function' ? next(formatsRef.current) : next
    formatsRef.current = list
    setFormats(list)
    api.saveFormats(list)
  }, [])

  // o Premiere não avisa o painel quando a seleção ou a agulha mudam: pergunta de leve, só com o painel visível
  useEffect(() => {
    let off = false
    let timer: ReturnType<typeof setTimeout>
    let last = ''
    let bad = 0
    const tick = async () => {
      if (document.visibilityState === 'visible') {
        const p = await host('pulse').then(
          (x) => {
            bad = 0
            if (!off) setTrouble('')
            return x
          },
          (e: Error) => {
            // uma falha solta acontece (o Premiere ocupado); duas seguidas o autor precisa ver
            if (++bad > 1 && !off) setTrouble(e.message)
            return null
          }
        )
        const key = JSON.stringify(p)
        if (!off && p && key !== last) {
          last = key
          setPulse(p)
        }
      }
      if (!off) timer = setTimeout(tick, bad ? 2500 : 700)
    }
    void tick()
    return () => {
      off = true
      clearTimeout(timer)
    }
  }, [])

  useEffect(() => {
    if (!note || note.bad) return
    const t = setTimeout(() => setNote(null), 8000)
    return () => clearTimeout(t)
  }, [note])
  const say = useCallback((text: string, bad?: boolean) => setNote({ text, bad }), [])

  if (!formats) return null
  return (
    <div className="pp">
      <nav className="pp-tabs">
        {(
          [
            ['blocos', 'Blocos'],
            ['estilo', 'Estilo'],
            ['ajustes', 'Ajustes']
          ] as const
        ).map(([id, label]) => (
          <button key={id} className={tab === id ? 'on' : ''} onClick={() => setTab(id)}>
            {label}
          </button>
        ))}
        <span className="st-grow" />
        <small title={pulse.project}>{pulse.seq?.name ?? ''}</small>
      </nav>
      {note && (
        <div className={'pp-note' + (note.bad ? ' bad' : '')}>
          <span>{note.text}</span>
          <button className="icon-btn" title="Fechar" onClick={() => setNote(null)}>
            <X size={13} />
          </button>
        </div>
      )}
      {/* as três ficam montadas: um motion ou um treino em andamento não para ao trocar de aba */}
      <div className="pp-page" hidden={tab !== 'blocos'}>
        {trouble && (
          <div className="pp-note bad">
            <span>
              {trouble}
              <br />
              <small>
                Premiere {premiereVersion()} · plugin {PLUGIN_VERSION}. Feche e abra o Premiere. Se continuar, mande um print desta mensagem.
              </small>
            </span>
          </div>
        )}
        <Blocos pulse={pulse} formats={formats} onFormats={changeFormats} onNote={say} trouble={!!trouble} />
      </div>
      <div className="pp-page pp-studio" hidden={tab !== 'estilo'}>
        <StyleStudio active={tab === 'estilo'} formats={formats} activeId={formats.some((f) => f.id === styleId) ? styleId : (formats[0]?.id ?? '')} onChange={changeFormats} onSelect={setStyleId} />
      </div>
      <div className="pp-page" hidden={tab !== 'ajustes'}>
        {tab === 'ajustes' && <Ajustes pulse={pulse} formats={formats} onFormats={changeFormats} onNote={say} />}
      </div>
      <Lightbox />
      <AskDialog />
    </div>
  )
}
