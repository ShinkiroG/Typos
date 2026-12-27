import { useState } from 'react'
import { Download, FileDown } from 'lucide-react'
import { dialog } from 'electron'
import type { Format } from '@typos/renderer/src/lib'
import { fromPrefs, importStyles, typosHere, type OnClash, type Source } from './importTypos'

/** escolher quais estilos do Typos trazer e o que fazer com os que já estão aqui */
export function Importar({ formats, onFormats, onNote }: { formats: Format[]; onFormats: (f: Format[]) => void; onNote: (t: string, bad?: boolean) => void }) {
  const [src, setSrc] = useState<Source | null>(null)
  const [ids, setIds] = useState<string[]>([])
  const [clash, setClash] = useState<OnClash>('copia')
  const [busy, setBusy] = useState(false)
  const have = new Set(formats.map((f) => f.id))
  const open = (s: Source) => {
    setSrc(s)
    // de saída, só o que ainda não está no plugin
    setIds(s.formats.filter((f) => !have.has(f.id)).map((f) => f.id))
  }
  const fail = (e: unknown) => onNote('Não deu pra importar: ' + (e as Error).message, true)
  const here = async () => {
    const s = await typosHere()
    if (s) open(s)
    else onNote('Não achei os estilos do Typos neste PC. Se ele está em outro, exporte as preferências lá e importe o arquivo aqui.', true)
  }
  const file = async () => {
    const r = await dialog.showOpenDialog({ title: 'Preferências do Typos (.typosprefs)', properties: ['openFile'], filters: [{ name: 'Typos', extensions: ['typosprefs'] }] })
    if (r.filePaths[0]) open(await fromPrefs(r.filePaths[0]))
  }
  const go = async () => {
    if (!src) return
    setBusy(true)
    try {
      const r = await importStyles(src, ids, clash, formats)
      onFormats(r.formats)
      onNote(r.added === 1 ? '1 estilo importado.' : `${r.added} estilos importados.`)
      setSrc(null)
    } catch (e) {
      fail(e)
    } finally {
      setBusy(false)
    }
  }
  const clashing = ids.some((id) => have.has(id))
  return (
    <div className="pp-import">
      <small>Os estilos daqui são cópias: editar, renomear ou excluir aqui não muda o Typos.</small>
      <div className="pp-ctx-row">
        <button className="btn small" onClick={() => here().catch(fail)}>
          <Download size={12} /> Importar do Typos
        </button>
        <button className="btn small" onClick={() => file().catch(fail)}>
          <FileDown size={12} /> De um arquivo…
        </button>
      </div>
      {src && (
        <>
          {src.formats.map((f) => (
            <label key={f.id} className="pp-check">
              <input type="checkbox" checked={ids.includes(f.id)} onChange={(e) => setIds((l) => (e.target.checked ? [...l, f.id] : l.filter((x) => x !== f.id)))} />
              <span>{f.name}</span>
              <small>
                {f.motion?.learned ? 'treinado' : 'sem treino'}
                {have.has(f.id) ? ' · já está aqui' : ''}
              </small>
            </label>
          ))}
          {clashing && (
            <label className="pp-check">
              Os que já estão aqui:
              <select value={clash} onChange={(e) => setClash(e.target.value as OnClash)}>
                <option value="copia">entram como outro estilo</option>
                <option value="trocar">são trocados pelos do Typos (o que mudou aqui se perde)</option>
              </select>
            </label>
          )}
          <div className="pp-ctx-row">
            <button className="btn small primary" disabled={!ids.length || busy} onClick={go}>
              Importar {ids.length || ''}
            </button>
            <button className="btn small" onClick={() => setSrc(null)}>
              Cancelar
            </button>
          </div>
        </>
      )}
    </div>
  )
}
