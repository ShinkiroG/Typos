import { useCallback, useEffect, useRef, useState } from 'react'
import { AlertTriangle, CheckCircle2, Crosshair, Film, GripVertical, Plus, RefreshCw, Trash2, X } from 'lucide-react'
import { formatTime, type Attachment, type Format, type InstructionBlock } from '@typos/renderer/src/lib'
import { BlockForm, BlockPreviewBox, type BlockBusy } from '@typos/renderer/src/montage/BlockPanel'
import { blockDur, blockLabel } from '@typos/renderer/src/montage/blocks'
import { rememberPrompt } from '@typos/renderer/src/montage/prompts'
import { host, type OnTimeline, type Pulse, type Scan, type SeqInfo } from './host'
import { approve, makePreview, redoPreview, stop, type Job } from './motion'
import { clipName, layersUnder } from './sequence'
import { changeStore, dirOfClip, dirOfProject, freshBlock, loadStore, saveBlock, type PBlock } from './store'
import { placeholder } from './placeholder'
import { config } from './config'

/** um bloco da sequência aberta: onde ele está agora e o que o plugin guarda dele */
interface Row {
  on: OnTimeline
  p: PBlock
  /** o mesmo bloco aparece mais de uma vez (copiado ou cortado no Premiere) */
  twice?: boolean
}

type Task = { id: string; what: 'preview' | 'approve' | 'redo'; tweak?: { text: string; files: Attachment[] } }

/** o tempo do bloco pelo que está na timeline (num motion aprovado e aparado, o bloco continua inteiro) */
function timed(p: PBlock, on: OnTimeline): PBlock {
  const b = p.block
  const start = on.kind === 'clip' ? on.start - on.offset : on.start
  const end = on.kind === 'clip' ? start + blockDur(b) : on.end
  const approved = on.kind === 'clip'
  if (Math.abs(b.start - start) < 1e-4 && Math.abs(b.end - end) < 1e-4 && !!b.approved === approved) return p
  return { ...p, block: { ...b, start: +start.toFixed(5), end: +end.toFixed(5), approved } }
}

const snap = (t: number, fps: number) => Math.round(t * fps) / fps

export function Blocos({ pulse, formats, onFormats, onNote, trouble }: { pulse: Pulse; formats: Format[]; onFormats: (f: (cur: Format[]) => Format[]) => void; onNote: (text: string, bad?: boolean) => void; trouble: boolean }) {
  const seq = pulse.seq
  const [rows, setRows] = useState<Row[]>([])
  const rowsRef = useRef(rows)
  rowsRef.current = rows
  const [styles, setStyles] = useState<Record<string, string>>({})
  const [sel, setSel] = useState<string | null>(null)
  const [busy, setBusy] = useState<BlockBusy | null>(null)
  const [queue, setQueue] = useState<Task[]>([])
  const [errors, setErrors] = useState<Record<string, string>>({})
  const [notes, setNotes] = useState<Record<string, string[]>>({})
  const [adding, setAdding] = useState(false)
  const abort = useRef<AbortController | null>(null)
  const live = useRef({ pulse, formats, styles })
  live.current = { pulse, formats, styles }

  const dir = pulse.project ? dirOfProject(pulse.project) : ''
  const seqId = seq?.id ?? ''

  const setRow = (id: string, f: (p: PBlock) => PBlock) => setRows((rs) => (rowsRef.current = rs.map((r) => (r.p.block.id === id ? { ...r, p: f(r.p) } : r))))

  // ---------- os blocos que estão na sequência ----------
  const refresh = useCallback(async () => {
    if (!seqId || !dir) return setRows([])
    const list = await host('blocks')
    const known = new Map(rowsRef.current.map((r) => [r.p.block.id, r.p]))
    const stores = new Map<string, Awaited<ReturnType<typeof loadStore>>>()
    const home = await loadStore(dir)
    stores.set(dir, home)
    setStyles(home.styles)
    const out = new Map<string, Row>()
    for (const on of list) {
      const again = out.get(on.id)
      if (again) {
        // o marcador manda: é ele que ainda vai virar motion
        out.set(on.id, { ...again, twice: true, ...(again.on.kind === 'clip' && on.kind === 'place' ? { on } : {}) })
        continue
      }
      let p = known.get(on.id)
      if (!p) {
        const at = dirOfClip(on.path) || dir
        if (!stores.has(at)) stores.set(at, await loadStore(at))
        const saved = stores.get(at)!.blocks[on.id]
        const fresh = freshBlock(at, on.start, on.end, config())
        // arrastado do painel, o clipe chega com o nome do arquivo
        const dropped = !saved?.block || /\.png$/i.test(on.name)
        p = saved ? { ...fresh, ...saved, dir: at } : { ...fresh, block: { ...fresh.block, id: on.id, name: on.name.replace(/^Typos · |^b\w+\.png$/g, '') } }
        if (dropped && on.kind === 'place') {
          p = timed(p, on)
          await saveBlock(p)
          await host('rename', { id: on.id, name: clipName(p.block) })
          setSel(on.id)
        }
      }
      out.set(on.id, { on, p })
    }
    const next = [...out.values()].map((r) => ({ ...r, p: timed(r.p, r.on) })).sort((a, z) => a.p.block.start - z.p.block.start)
    rowsRef.current = next
    setRows(next)
  }, [seqId, dir])

  const fail = (e: unknown) => onNote((e as Error).message, true)
  useEffect(() => {
    setSel(null)
    refresh().catch(fail)
  }, [refresh])
  // o Premiere não avisa quando a timeline muda: relê quando o painel ganha o foco e de vez em quando
  useEffect(() => {
    const again = () => document.visibilityState === 'visible' && !abort.current && void refresh().catch(() => null)
    window.addEventListener('focus', again)
    document.documentElement.addEventListener('mouseenter', again)
    const id = setInterval(again, 8000)
    return () => {
      window.removeEventListener('focus', again)
      document.documentElement.removeEventListener('mouseenter', again)
      clearInterval(id)
    }
  }, [refresh])

  // clicou num bloco na timeline: ele abre aqui
  const picked = pulse.sel?.map((x) => x.id).join() ?? ''
  useEffect(() => {
    const first = pulse.sel?.[0]
    if (!first) return
    if (rowsRef.current.some((r) => r.p.block.id === first.id)) setSel(first.id)
    else void refresh().then(() => setSel(first.id), () => null)
  }, [picked])
  // e o tempo dele acompanha o arrasto
  useEffect(() => {
    for (const on of pulse.sel ?? []) {
      const r = rowsRef.current.find((x) => x.p.block.id === on.id)
      if (r && !r.twice && timed(r.p, on) !== r.p) setRows((rs) => rs.map((x) => (x.p.block.id === on.id ? { ...x, on, p: timed(x.p, on) } : x)))
    }
  }, [pulse])

  // ---------- mudanças no bloco ----------
  const saving = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  const save = (id: string) => {
    clearTimeout(saving.current.get(id))
    saving.current.set(
      id,
      setTimeout(() => {
        const r = rowsRef.current.find((x) => x.p.block.id === id)
        if (r) saveBlock(r.p).catch((e) => onNote('Não deu pra salvar o bloco: ' + (e as Error).message, true))
      }, 400)
    )
  }
  const naming = useRef<ReturnType<typeof setTimeout> | null>(null)
  const patch = (id: string, p: Partial<InstructionBlock>) => {
    const { start, end, ...rest } = p
    if (start !== undefined || end !== undefined) {
      const b = rowsRef.current.find((x) => x.p.block.id === id)?.p.block
      if (!b || !seq) return
      const s = snap(start ?? b.start, seq.fps)
      const z = snap(end ?? b.end, seq.fps)
      host('move', { id, start: s, end: z }).then((on) => (setRows((rs) => rs.map((r) => (r.p.block.id === id ? { ...r, on, p: timed(r.p, on) } : r))), save(id)), fail)
    }
    if (!Object.keys(rest).length) return
    setRow(id, (x) => ({ ...x, block: { ...x.block, ...rest } }))
    save(id)
    if ('name' in rest) {
      if (naming.current) clearTimeout(naming.current)
      naming.current = setTimeout(() => {
        const r = rowsRef.current.find((x) => x.p.block.id === id)
        if (r) host('rename', { id, name: clipName(r.p.block) }).catch(() => null)
      }, 700)
    }
  }
  const patchExtra = (id: string, p: Partial<PBlock>) => {
    setRow(id, (x) => ({ ...x, ...p }))
    save(id)
  }

  // ---------- arrastar um bloco do painel pra timeline ----------
  // o arquivo do bloco precisa existir antes de o arrasto começar: fica sempre um pronto
  const spare = useRef<{ key: string; id: string; png: string } | null>(null)
  const [ready, setReady] = useState(false)
  const size = seq ? `${seq.w}x${seq.h}` : ''
  const prepare = useCallback(async () => {
    setReady(false)
    if (!dir || !size) return
    const key = `${dir}|${size}`
    const [w, h] = size.split('x').map(Number)
    const id = freshBlock(dir, 0, 5, config()).block.id
    const png = await placeholder(dir, id, { w, h })
    spare.current = { key, id, png }
    setReady(true)
  }, [dir, size])
  useEffect(() => {
    prepare().catch(() => null)
  }, [prepare])
  // cada arquivo é um bloco só: usado o pronto, vem outro (mesmo que o Premiere demore a mostrar o clipe)
  useEffect(() => {
    if (rows.some((r) => r.p.block.id === spare.current?.id)) prepare().catch(() => null)
  }, [rows, prepare])
  const drag = (e: React.DragEvent) => {
    if (!spare.current) return e.preventDefault()
    e.dataTransfer.effectAllowed = 'copy'
    e.dataTransfer.setData('com.adobe.cep.dnd.file.0', spare.current.png)
  }
  const dropped = async () => {
    const id = spare.current?.id
    // o Premiere importa o arquivo depois de soltar
    for (let i = 0; i < 8 && id; i++) {
      await new Promise((r) => setTimeout(r, 500))
      await refresh().catch(() => null)
      if (rowsRef.current.some((r) => r.p.block.id === id)) return
    }
  }

  const add = async () => {
    if (!seq || adding) return
    if (!dir) return onNote('Salve o projeto do Premiere antes: os blocos e os motions ficam numa pasta ao lado dele.', true)
    setAdding(true)
    try {
      const marked = seq.from >= 0 && seq.to > seq.from + 0.5
      const from = snap(Math.max(0, marked ? seq.from : seq.t), seq.fps)
      const to = snap(marked ? seq.to : from + 5, seq.fps)
      const p = freshBlock(dir, from, to, config())
      const png = await placeholder(dir, p.block.id, seq)
      await saveBlock(p)
      const on = await host('add', { id: p.block.id, png, name: clipName(p.block), start: from, end: to })
      const next = [...rowsRef.current, { on, p: timed(p, on) }].sort((a, z) => a.p.block.start - z.p.block.start)
      rowsRef.current = next
      setRows(next)
      setSel(p.block.id)
    } catch (e) {
      fail(e)
    } finally {
      setAdding(false)
    }
  }

  const styleId = styles[seqId] && formats.some((f) => f.id === styles[seqId]) ? styles[seqId] : (formats[0]?.id ?? '')
  const pickStyle = (id: string) => {
    setStyles((s) => ({ ...s, [seqId]: id }))
    changeStore(dir, (s) => void (s.styles[seqId] = id)).catch(fail)
  }

  // ---------- motion (um de cada vez, o resto espera na fila) ----------
  const runTask = async (t: Task) => {
    const t0 = Date.now()
    const ac = new AbortController()
    abort.current = ac
    setErrors(({ [t.id]: _, ...rest }) => rest)
    setBusy({ id: t.id, label: 'Preparando…', pct: null, t0 })
    const onStage: Job['onStage'] = (label, pct, span, frames) => setBusy((cur) => (cur && cur.label !== 'Cancelando…' ? { id: t.id, label, pct, span, t0, frames } : cur))
    /** o trecho relido na hora: o bloco pode ter sido movido desde a última vez */
    const job = async (): Promise<Job> => {
      await refresh()
      const now = live.current
      const r = rowsRef.current.find((x) => x.p.block.id === t.id)
      if (!r || !now.pulse.seq) throw new Error('O bloco não está mais na sequência aberta.')
      const f = (id?: string) => now.formats.find((x) => x.id === id)
      return {
        p: r.p,
        seq: now.pulse.seq,
        pulse: now.pulse,
        track: r.on.track,
        others: rowsRef.current.filter((x) => x !== r).map((x) => ({ block: x.p.block, track: x.on.track })),
        format: f(r.p.block.formatId) ?? f(now.styles[now.pulse.seq.id]) ?? now.formats[0],
        onStage,
        signal: ac.signal
      }
    }
    const keep = (p: Partial<InstructionBlock>, n: string[]) => {
      setRow(t.id, (x) => ({ ...x, block: { ...x.block, ...p } }))
      setNotes((m) => ({ ...m, [t.id]: n }))
      const r = rowsRef.current.find((x) => x.p.block.id === t.id)
      return r ? saveBlock(r.p) : Promise.resolve()
    }
    const importIt = async () => {
      const j = await job()
      const r = await approve(j)
      setRows((rs) => (rowsRef.current = rs.map((x) => (x.p.block.id === t.id ? { ...x, on: r.on } : x))))
      await keep(r.patch, r.notes)
      if (j.format) {
        const id = j.format.id
        onFormats((cur) => cur.map((f) => (f.id === id ? { ...f, motion: { ...(f.motion ?? { refs: [] }), memory: [...(f.motion?.memory ?? []), r.memory] } } : f)))
      }
      onNote(`${blockLabel(j.p.block)} está na timeline.`)
    }
    try {
      if (t.what === 'approve') await importIt()
      else {
        const j = await job()
        const r = t.what === 'redo' ? await redoPreview(j) : await makePreview(j, t.tweak)
        await keep(r.patch, r.notes)
        if (t.what === 'preview' && !t.tweak && j.p.block.autoApprove && !ac.signal.aborted) await importIt()
      }
    } catch (e) {
      const m = (e as Error).message
      if (m !== 'Cancelado.') setErrors((x) => ({ ...x, [t.id]: m }))
    } finally {
      abort.current = null
      setBusy(null)
    }
  }
  const ask = (t: Task) => setQueue((q) => (busy?.id === t.id || q.some((x) => x.id === t.id) ? q : [...q, t]))
  useEffect(() => {
    if (busy || abort.current || !queue.length) return
    const [next, ...rest] = queue
    setQueue(rest)
    void runTask(next)
  }, [queue, busy])
  const cancel = (id: string) => {
    abort.current?.abort()
    stop(id)
    setBusy((b) => (b ? { ...b, label: 'Cancelando…', pct: null } : null))
  }
  // trocar de sequência ou de projeto no meio não pode misturar os blocos: o que estava na fila sai
  useEffect(() => setQueue([]), [seqId])

  if (!seq) return trouble ? null : <Empty text={pulse.version ? 'Abra uma sequência no Premiere. Os blocos de instrução são criados nela.' : 'Falando com o Premiere…'} />
  const row = rows.find((r) => r.p.block.id === sel)
  const video = formats.find((f) => f.id === styleId)
  const b = row?.p.block
  const at = b ? queue.findIndex((x) => x.id === b.id) + 1 : 0
  return (
    <div className="pp-blocks">
      <div className="pp-bar">
        <button className="btn primary" disabled={adding || !!abort.current} onClick={add} title="Cria um bloco no trecho entre a entrada e a saída da sequência (I e O). Sem marcação, 5 segundos a partir da agulha.">
          <Plus size={14} /> Novo bloco
        </button>
        {ready && (
          <div className="pp-drag" draggable onDragStart={drag} onDragEnd={() => void dropped()} title="Arraste até uma trilha de vídeo e solte onde quiser o bloco. Ele entra como um clipe, por cima do que estiver naquela trilha.">
            <GripVertical size={13} /> Arraste pra timeline
          </div>
        )}
        <label className="pp-style" title="O estilo que os blocos desta sequência usam. Cada bloco pode escolher outro.">
          Estilo
          <select value={styleId} onChange={(e) => pickStyle(e.target.value)}>
            {!formats.length && <option value="">nenhum ainda</option>}
            {formats.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        </label>
        <button className="icon-btn" title="Ler a timeline de novo" onClick={() => refresh().catch(fail)}>
          <RefreshCw size={13} />
        </button>
      </div>
      {!!rows.length && (
        <div className="pp-list">
          {rows.map((r) => {
            const x = r.p.block
            const q = queue.some((t) => t.id === x.id)
            return (
              <button
                key={x.id}
                className={'pp-item' + (sel === x.id ? ' on' : '')}
                onClick={() => {
                  setSel(x.id)
                  host('select', { id: x.id, go: true }).catch(() => null)
                }}
              >
                <b>{x.name?.trim() || x.text.trim().slice(0, 40) || 'Bloco'}</b>
                <span>
                  {formatTime(x.start)} · {blockDur(x).toFixed(1)} s · V{r.on.track + 1}
                </span>
                <em className={errors[x.id] ? 'bad' : ''}>{busy?.id === x.id ? 'fazendo…' : q ? 'na fila' : errors[x.id] ? 'deu erro' : r.on.kind === 'clip' ? 'aprovado' : x.preview ? 'prévia pronta' : 'sem prévia'}</em>
              </button>
            )
          })}
        </div>
      )}
      {!rows.length && <Empty text="Nenhum bloco nesta sequência ainda. Arraste um bloco daqui até a timeline, ou clique em Novo bloco: ele entra na agulha, com 5 segundos, ou no trecho marcado com I e O. Depois é só mover e aparar, como um clipe." />}
      {row && b && (
        <div className="pp-block" key={b.id}>
          <div className="pp-head">
            <Film size={13} />
            <b>{blockLabel(b)}</b>
            <span className="st-grow" />
            <button className="icon-btn" title="Mostrar na timeline" onClick={() => host('select', { id: b.id, go: true }).catch(fail)}>
              <Crosshair size={13} />
            </button>
            <button
              className="icon-btn"
              title="Tirar da timeline (Ctrl+Z no Premiere desfaz)"
              disabled={busy?.id === b.id}
              onClick={() => host('drop', { id: b.id }).then(refresh, fail)}
            >
              <Trash2 size={13} />
            </button>
          </div>
          {row.twice && (
            <div className="pp-warn">
              <AlertTriangle size={13} /> Este bloco aparece mais de uma vez na sequência. O motion entra só no primeiro; pra um motion diferente, crie outro bloco.
            </div>
          )}
          {row.on.kind === 'clip' && (
            <div className="pp-ok">
              <CheckCircle2 size={13} /> Já está na timeline. Peça ajustes e aprove de novo pra trocar o clipe.
            </div>
          )}
          {errors[b.id] && (
            <div className="pp-warn">
              <AlertTriangle size={13} /> <span>{errors[b.id]}</span>
              <button className="icon-btn" title="Fechar" onClick={() => setErrors(({ [b.id]: _, ...rest }) => rest)}>
                <X size={12} />
              </button>
            </div>
          )}
          {notes[b.id]?.map((n) => (
            <div className="pp-warn soft" key={n}>
              <AlertTriangle size={13} /> <span>{n}</span>
            </div>
          ))}
          <BlockPreviewBox
            b={b}
            dir={row.p.dir}
            busy={busy}
            onGenerate={() => {
              rememberPrompt(b.text)
              ask({ id: b.id, what: 'preview' })
            }}
            onAdjust={(tweak) => ask({ id: b.id, what: 'preview', tweak })}
            onCancel={() => cancel(b.id)}
            onApprove={() => ask({ id: b.id, what: 'approve' })}
            onRerender={() => ask({ id: b.id, what: 'redo' })}
            queued={at}
            onUnqueue={() => setQueue((q) => q.filter((x) => x.id !== b.id))}
            onAuto={(autoApprove) => patch(b.id, { autoApprove })}
            onModel={(model) => patch(b.id, { model })}
          />
          <Listening row={row} seq={seq} patch={(p) => patchExtra(b.id, p)} />
          <BlockForm b={b} dir={row.p.dir} patch={(p) => patch(b.id, p)} formats={formats} videoFormat={video} />
        </div>
      )}
    </div>
  )
}

const Empty = ({ text }: { text: string }) => <div className="pp-empty">{text}</div>

/** o que o bloco vê e ouve: o vídeo de baixo, as trilhas de áudio e a margem de contexto */
function Listening({ row, seq, patch }: { row: Row; seq: SeqInfo; patch: (p: Partial<PBlock>) => void }) {
  const { p, on } = row
  const { start, end } = p.block
  const [scan, setScan] = useState<Scan | null>(null)
  useEffect(() => {
    let off = false
    const id = setTimeout(() => host('scan', { from: Math.max(0, start - p.before), to: end + p.after }).then((s) => !off && setScan(s), () => null), 250)
    return () => {
      off = true
      clearTimeout(id)
    }
  }, [p.block.id, start, end, on.track, p.before, p.after, seq.id])
  const under = scan ? [...new Set(layersUnder(scan, p.block.id, on.track, start, end).map((x) => x.c.name))] : []
  const sound = scan?.audio.filter((t) => !t.muted && t.clips.length) ?? []
  const sec = (v: string) => Math.max(0, Math.min(120, Number(v) || 0))
  return (
    <div className="pp-ctx">
      <div className="pp-ctx-row">
        <span title="O vídeo das trilhas de baixo entra no motion, sincronizado">Vídeo de baixo</span>
        <small>{!scan ? 'lendo…' : under.length ? under.slice(0, 4).join(', ') + (under.length > 4 ? ` e mais ${under.length - 4}` : '') : 'nada embaixo deste bloco'}</small>
      </div>
      <div className="seg">
        {(
          [
            ['auto', 'Automático', 'Lê direto dos arquivos quando dá; se tem efeito, zoom, texto ou sequência aninhada, exporta o trecho pelo Premiere'],
            ['rapido', 'Rápido', 'Sempre direto dos arquivos, sem efeitos nem reenquadramento'],
            ['fiel', 'Fiel', 'Sempre exporta o trecho pelo Premiere: igual ao monitor, mas trava o Premiere por alguns segundos']
          ] as const
        ).map(([id, label, title]) => (
          <button key={id} className={p.under === id ? 'on' : ''} title={title} onClick={() => patch({ under: id })}>
            {label}
          </button>
        ))}
      </div>
      <div className="pp-ctx-row">
        <span title="O bloco ouve o trecho dele e mais estes segundos em volta, só pra entender o assunto. A fala de fora não vira animação.">Contexto da fala</span>
        <label>
          <input type="number" min={0} max={120} step={1} value={p.before} onChange={(e) => patch({ before: sec(e.target.value) })} /> s antes
        </label>
        <label>
          <input type="number" min={0} max={120} step={1} value={p.after} onChange={(e) => patch({ after: sec(e.target.value) })} /> s depois
        </label>
      </div>
      <div className="pp-ctx-row pp-tracks">
        <span title="Desligue a trilha de música pra ela não atrapalhar a transcrição">Escutar</span>
        {!sound.length && <small>{scan ? 'sem áudio neste trecho' : 'lendo…'}</small>}
        {sound.map((t) => (
          <label key={t.index} title={t.clips.map((c) => c.name).join(', ')}>
            <input
              type="checkbox"
              checked={!p.deaf.includes(t.index)}
              onChange={(e) => patch({ deaf: e.target.checked ? p.deaf.filter((x) => x !== t.index) : [...p.deaf, t.index] })}
            />{' '}
            A{t.index + 1}
          </label>
        ))}
      </div>
    </div>
  )
}

