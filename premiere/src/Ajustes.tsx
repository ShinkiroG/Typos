import { useEffect, useState } from 'react'
import { Download, FolderOpen, Loader2 } from 'lucide-react'
import { dialog } from 'electron'
import { loadSettings, saveSettings } from '@typos/main/settings'
import { findFfmpeg } from '@typos/main/media'
import { api, type Format } from '@typos/renderer/src/lib'
import { AiSection } from '@typos/renderer/src/components/AiSection'
import { config, setConfig } from './config'
import type { Pulse } from './host'
import { findBrowser, setBrowserPath } from './shim/browser'
import { findPreset } from './sequence'
import { Importar } from './Importar'

const pick = async (title: string, extensions: string[]) => {
  const r = await dialog.showOpenDialog({ title, properties: ['openFile'], filters: [{ name: title, extensions }] })
  return r.canceled ? null : (r.filePaths[0] ?? null)
}

/** uma linha "o que é, onde está, trocar" */
function Where({ label, path, missing, onPick, onAuto }: { label: string; path: string | null; missing: string; onPick: () => void; onAuto?: () => void }) {
  return (
    <div className="pp-where">
      <span>{label}</span>
      <small className={path ? '' : 'bad'} title={path ?? ''}>
        {path ?? missing}
      </small>
      <button className="btn small" onClick={onPick}>
        <FolderOpen size={12} /> Apontar
      </button>
      {onAuto && (
        <button className="btn small" title="Volta a procurar sozinho" onClick={onAuto}>
          Automático
        </button>
      )}
    </div>
  )
}

export function Ajustes({ pulse, formats, onFormats, onNote }: { pulse: Pulse; formats: Format[]; onFormats: (f: Format[]) => void; onNote: (t: string, bad?: boolean) => void }) {
  const [c, setC] = useState(config())
  const [ff, setFf] = useState<string | null>(null)
  const [enc, setEnc] = useState<Awaited<ReturnType<typeof api.motionEncoder>> | null>(null)
  const change = async (p: Partial<typeof c>) => setC({ ...(await setConfig(p)) })
  useEffect(() => {
    findFfmpeg().then((f) => setFf(f?.ffmpeg ?? null))
    api.motionEncoder().then(setEnc)
  }, [])
  const setFfmpeg = async (path: string | undefined) => {
    await saveSettings({ ffmpegPath: path })
    setFf((await findFfmpeg(true))?.ffmpeg ?? null)
  }
  const sec = (v: string) => Math.max(0, Math.min(120, Number(v) || 0))
  return (
    <div className="pp-settings">
      <section>
        <h3>Estilos do Typos</h3>
        <Importar formats={formats} onFormats={onFormats} onNote={onNote} />
      </section>
      <section>
        <h3>Blocos novos</h3>
        <div className="pp-ctx-row">
          <span>Contexto da fala</span>
          <label>
            <input type="number" min={0} max={120} value={c.before} onChange={(e) => change({ before: sec(e.target.value) })} /> s antes
          </label>
          <label>
            <input type="number" min={0} max={120} value={c.after} onChange={(e) => change({ after: sec(e.target.value) })} /> s depois
          </label>
        </div>
      </section>
      <section>
        <h3>Gravação</h3>
        <Where label="ffmpeg" path={ff} missing="não encontrado: sem ele nada é gravado" onPick={async () => {
          const p = await pick('ffmpeg.exe', ['exe'])
          if (p) await setFfmpeg(p)
        }} onAuto={() => setFfmpeg(undefined)} />
        <Where label="Navegador" path={c.browser || findBrowser()} missing="não achei o Edge nem o Chrome" onPick={async () => {
          const p = await pick('Edge ou Chrome', ['exe'])
          if (!p) return
          setBrowserPath(p)
          await change({ browser: p })
        }} onAuto={() => (setBrowserPath(''), change({ browser: '' }))} />
        <Where label="Exportar vídeo" path={findPreset(pulse.app, 'video')} missing="predefinição H.264 do Premiere não encontrada" onPick={async () => {
          const p = await pick('Predefinição de vídeo (.epr)', ['epr'])
          if (p) await change({ videoPreset: p })
        }} onAuto={() => change({ videoPreset: '' })} />
        <Where label="Exportar áudio" path={findPreset(pulse.app, 'audio')} missing="predefinição WAV do Premiere não encontrada" onPick={async () => {
          const p = await pick('Predefinição de áudio (.epr)', ['epr'])
          if (p) await change({ audioPreset: p })
        }} onAuto={() => change({ audioPreset: '' })} />
        {enc && (
          <div className="pp-ctx-row">
            <label>
              Clipe{' '}
              <select value={enc.gpu ? enc.mode : 'cpu'} disabled={!enc.gpu} onChange={async (e) => setEnc(await api.motionEncoder(e.target.value as 'cpu' | 'gpu'))}>
                <option value="cpu">Qualidade máxima (CPU)</option>
                <option value="gpu">Rápido (GPU NVIDIA)</option>
              </select>
            </label>
            <label>
              <select value={enc.blur} onChange={async (e) => setEnc(await api.motionEncoder({ blur: Number(e.target.value) as 0 | 4 | 8 }))}>
                <option value={0}>Sem motion blur</option>
                <option value={4}>Motion blur (4×)</option>
                <option value={8}>Motion blur fino (8×)</option>
              </select>
            </label>
          </div>
        )}
        <small>O tamanho e os quadros por segundo do clipe são sempre os da sequência.</small>
      </section>
      <section>
        <h3>Transcrição (Whisper)</h3>
        <Whisper onNote={onNote} />
      </section>
      <section>
        <h3>After Effects</h3>
        <AfterEffects onNote={onNote} />
      </section>
      <section>
        <h3>ElevenLabs</h3>
        <Eleven />
      </section>
      <section>
        <h3>IA</h3>
        <AiSection />
      </section>
      <section>
        <button className="btn small" onClick={() => api.errorReport().then((r) => r && onNote('Relatório salvo em ' + r.path))}>
          Gerar relatório de erro
        </button>
      </section>
    </div>
  )
}

type WhisperState = Awaited<ReturnType<typeof api.whisperStatus>>
function Whisper({ onNote }: { onNote: (t: string, bad?: boolean) => void }) {
  const [st, setSt] = useState<WhisperState | null>(null)
  const [pct, setPct] = useState<number | null>(null)
  const load = () => api.whisperStatus().then(setSt)
  useEffect(() => {
    void load()
    return api.onWhisperProgress((p) => setPct(p.pct))
  }, [])
  if (!st) return null
  const cur = st.models.find((m) => m.id === st.model) ?? st.models[0]
  return (
    <div className="pp-ctx-row">
      <select value={cur.id} onChange={(e) => api.whisperSetModel(e.target.value).then(load)}>
        {st.models.map((m) => (
          <option key={m.id} value={m.id}>
            {m.label}
            {m.ready ? '' : ` (baixar ${m.mb} MB)`}
          </option>
        ))}
      </select>
      {cur.ready && st.vad ? (
        <small>pronto</small>
      ) : (
        <button
          className="btn small primary"
          disabled={pct !== null}
          onClick={async () => {
            setPct(0)
            const r = await api.whisperDownload(cur.id)
            setPct(null)
            if ('error' in r) onNote(r.error, true)
            void load()
          }}
        >
          {pct === null ? <Download size={12} /> : <Loader2 size={12} className="spin" />} {pct === null ? 'Baixar o modelo' : `${Math.round(pct * 100)}%`}
        </button>
      )}
    </div>
  )
}

function AfterEffects({ onNote }: { onNote: (t: string, bad?: boolean) => void }) {
  const [st, setSt] = useState<Awaited<ReturnType<typeof api.aeInfo>> | null>(null)
  useEffect(() => void api.aeInfo().then(setSt), [])
  const pickAe = async (clear?: boolean) => {
    const r = await api.aePick(clear)
    if ('error' in r) onNote(r.error, true)
    else setSt(r)
  }
  return <Where label="AfterFX.exe" path={st?.found?.afterfx ?? null} missing="não encontrado (só faz falta pra motion no After Effects)" onPick={() => pickAe()} onAuto={() => pickAe(true)} />
}

function Eleven() {
  const [has, setHas] = useState(false)
  const [key, setKey] = useState('')
  useEffect(() => void loadSettings().then((s) => setHas(!!s.elevenLabsKey)), [])
  return (
    <div className="pp-ctx-row">
      <input type="password" placeholder={has ? 'chave salva' : 'chave da API (pra gerar efeitos sonoros)'} value={key} onChange={(e) => setKey(e.target.value)} />
      <button className="btn small" disabled={!key.trim()} onClick={() => api.setSettings({ elevenLabsKey: key.trim() }).then(() => (setHas(true), setKey('')))}>
        Salvar
      </button>
    </div>
  )
}
