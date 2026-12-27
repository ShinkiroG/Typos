/**
 * Um Premiere de mentira pro teste: roda o host.jsx de verdade em cima de objetos com os mesmos nomes e
 * comportamentos que o plugin usa (trilhas, clipes, importação, exportação de trecho). Carregado antes da
 * página, no lugar do CEP.
 */
const vm = require('vm')
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')

const W = process.env.PP_WORK
const TICKS = 254016000000
const log = []
const EPS = 1e-6

class Time {
  constructor(s = 0) {
    this.seconds = s
  }
  get ticks() {
    return String(Math.round(this.seconds * TICKS))
  }
}
const coll = (list, extra = {}) => new Proxy(list, { get: (t, k) => (k === 'numItems' || k === 'numTracks' ? t.length : k in extra ? extra[k] : t[k]) })

const ProjectItemType = { CLIP: 1, BIN: 2, ROOT: 3, FILE: 4 }
class Item {
  constructor(name, type, file = '', dur = 0) {
    Object.assign(this, { name, type, file, dur, list: [], span: null })
    this.children = coll(this.list)
    this.nodeId = 'i' + Math.random()
  }
  getMediaPath() {
    return this.file
  }
  isSequence() {
    return this.type === 1 && this.file === '' && !!this.nested
  }
  createBin(n) {
    const b = new Item(n, ProjectItemType.BIN)
    this.list.push(b)
    return b
  }
  setInPoint(s) {
    this.span = [s, this.span ? this.span[1] : this.dur]
  }
  setOutPoint(s) {
    this.span = [this.span ? this.span[0] : 0, s]
  }
  setColorLabel() {}
  setScaleToFrameSize() {
    this.fitted = true
  }
}
const prop = (v, varying = false) => ({ getValue: () => v, isTimeVarying: () => varying })
class Clip {
  constructor(track, item, start, end, inn, o = {}) {
    Object.assign(this, { track, projectItem: item, s: start, e: end, i: inn, name: item.name, disabled: false, sel: false, nodeId: 'c' + Math.random(), speed: 1 }, o)
    const base = track.kind === 'v' ? [{ matchName: 'AE.ADBE Opacity', displayName: 'Opacidade', properties: coll([prop(100), prop(18)]) }, { matchName: 'AE.ADBE Motion', displayName: 'Movimento', properties: coll([prop([0.5, 0.5]), prop(100), prop(100), prop(true), prop(0), prop([0.5, 0.5]), prop(0)]) }] : [{ matchName: 'audioVolume', displayName: 'Volume', properties: coll([prop(false), prop(0.17782794)]) }]
    this.components = coll([...base, ...(o.fx ? [{ matchName: 'AE.ADBE Gaussian Blur 2', displayName: 'Desfoque', properties: coll([]) }] : [])])
  }
  get start() {
    return new Time(this.s)
  }
  set start(t) {
    if (!(t instanceof Time)) throw new Error('start não é Time')
    this.i += this.projectItem.file.endsWith('.png') ? 0 : t.seconds - this.s
    this.s = t.seconds
  }
  get end() {
    return new Time(this.e)
  }
  set end(t) {
    if (!(t instanceof Time)) throw new Error('end não é Time')
    this.e = t.seconds
  }
  get inPoint() {
    return new Time(this.i)
  }
  get parentTrackIndex() {
    return this.track.list().indexOf(this.track)
  }
  isSelected() {
    return this.sel
  }
  setSelected(v) {
    this.sel = !!v
  }
  isSpeedReversed() {
    return 0
  }
  getSpeed() {
    return this.speed
  }
  isAdjustmentLayer() {
    return false
  }
  remove() {
    this.track.items.splice(this.track.items.indexOf(this), 1)
    return true
  }
}
class Track {
  constructor(kind, name, list) {
    Object.assign(this, { kind, name, list, items: [], muted: false })
    this.clips = coll(this.items)
    this.transitions = coll([])
  }
  isMuted() {
    return this.muted
  }
  setMute(v) {
    this.muted = !!v
  }
  isLocked() {
    return false
  }
  overwriteClip(item, at) {
    const still = item.file.endsWith('.png')
    const [a, b] = item.span ?? [0, still ? 5 : item.dur]
    const end = at + (b - a)
    // passa por cima do que estiver no caminho, como o Premiere
    for (const c of [...this.items]) {
      if (c.e <= at + EPS || c.s >= end - EPS) continue
      log.push({ apagou: c.name })
      if (c.s >= at && c.e <= end) c.remove()
      else if (c.s < at) c.e = at
      else c.s = end
    }
    this.items.push(new Clip(this, item, at, end, still ? 0 : a))
    this.items.sort((x, y) => x.s - y.s)
    return true
  }
}

const ff = (...a) => execFileSync(process.env.PP_FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...a])
const durOf = (f) => {
  try {
    return Number(execFileSync(process.env.PP_FFPROBE, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', f]).toString())
  } catch {
    return 0
  }
}

const V = []
const A = []
const root = new Item('root', ProjectItemType.ROOT)
const seq = {
  sequenceID: 'seq-1',
  name: 'Episódio 12',
  timebase: String(Math.round((TICKS * 1001) / 30000)),
  frameSizeHorizontal: 1920,
  frameSizeVertical: 1080,
  videoTracks: coll(V),
  audioTracks: coll(A),
  io: [-400000, -400000],
  now: 5,
  getInPoint: () => String(seq.io[0]),
  getOutPoint: () => String(seq.io[1]),
  setInPoint: (s) => (seq.io[0] = Number(s)),
  setOutPoint: (s) => (seq.io[1] = Number(s)),
  getPlayerPosition: () => new Time(seq.now),
  setPlayerPosition: (t) => (seq.now = Number(t) / TICKS),
  getSelection: () => V.flatMap((t) => t.items.filter((c) => c.sel)),
  exportAsMediaDirect(out, preset, range) {
    log.push({ exportou: path.basename(out), preset: path.basename(preset), range, io: [...seq.io], mudasV: V.map((t) => t.muted), mudasA: A.map((t) => t.muted), escondidos: V.flatMap((t) => t.items.filter((c) => c.disabled).map((c) => c.name)) })
    const d = String(seq.io[1] - seq.io[0])
    if (out.endsWith('.wav')) ff('-f', 'lavfi', '-i', 'sine=220:r=48000', '-t', d, out)
    else ff('-f', 'lavfi', '-i', 'testsrc2=s=1920x1080:r=30', '-t', d, '-pix_fmt', 'yuv420p', out)
    return 'No Error'
  }
}
V.push(new Track('v', 'V1', () => V))
V.push(new Track('v', 'V2', () => V))
A.push(new Track('a', 'A1', () => A))
A.push(new Track('a', 'A2', () => A))

const film = new Item('gravacao.mp4', ProjectItemType.CLIP, path.join(W, 'gravacao.mp4'), 40)
const music = new Item('trilha.wav', ProjectItemType.CLIP, path.join(W, 'trilha.wav'), 40)
const title = new Item('Título', ProjectItemType.CLIP, '', 5)
root.list.push(film, music, title)
V[0].items.push(new Clip(V[0], film, 0, 30, 2))
A[0].items.push(new Clip(A[0], film, 0, 30, 2))
A[1].items.push(new Clip(A[1], music, 0, 30, 0))
V[1].items.push(new Clip(V[1], title, 14, 17, 0, { fx: true }))

// o projeto sobrevive a fechar e abrir o painel
const saved = path.join(W, 'timeline.json')
if (fs.existsSync(saved)) {
  const j = JSON.parse(fs.readFileSync(saved, 'utf8'))
  const items = new Map([film, music, title].map((i) => [i.name, i]))
  const back = (list, kind, tracks) => {
    list.length = 0
    for (const t of tracks) {
      const tr = new Track(kind, kind.toUpperCase() + (list.length + 1), () => list)
      for (const c of t) tr.items.push(new Clip(tr, items.get(c.item) ?? new Item(c.item, ProjectItemType.CLIP, c.file, c.dur), c.s, c.e, c.i, { name: c.name, fx: c.fx }))
      list.push(tr)
    }
  }
  back(V, 'v', j.v)
  back(A, 'a', j.a)
}
window.addEventListener('beforeunload', () => {
  const out = (list) => list.map((t) => t.items.map((c) => ({ item: c.projectItem.name, file: c.projectItem.file, dur: c.projectItem.dur, s: c.s, e: c.e, i: c.i, name: c.name, fx: c.fx })))
  fs.writeFileSync(saved, JSON.stringify({ v: out(V), a: out(A) }))
})

const context = vm.createContext({
  Time,
  ProjectItemType,
  $: {},
  app: {
    version: '26.5.2',
    path: path.join(W, 'Premiere'),
    enableQE() {},
    project: {
      path: path.join(W, 'Projeto Teste.prproj'),
      activeSequence: seq,
      rootItem: root,
      importFiles(paths, _ui, bin) {
        for (const p of paths) {
          if (!fs.existsSync(p)) return false
          bin.list.push(new Item(path.basename(p), ProjectItemType.CLIP, p, durOf(p)))
        }
        return true
      }
    }
  },
  qe: {
    project: {
      getActiveSequence: () => ({
        addTracks(v, _va, a = 0) {
          for (let i = 0; i < v; i++) V.push(new Track('v', 'V' + (V.length + 1), () => V))
          for (let i = 0; i < a; i++) A.push(new Track('a', 'A' + (A.length + 1), () => A))
        }
      })
    }
  }
})

context.$.global = context

/** o teste liga: o script do Premiere falha ou não volta */
let broken = ''
window.__adobe_cep__ = {
  getHostEnvironment: () => JSON.stringify({ appVersion: '26.5.2' }),
  evalScript(code, cb) {
    // o ExtendScript só recebe o que não depende da página de código do Windows
    if (/[^\x00-\x7f]/.test(code)) log.push({ acento: code.slice(0, 80) })
    if (broken) return void setTimeout(() => cb(broken), 5)
    let r
    try {
      r = String(vm.runInContext(code, context))
    } catch (e) {
      log.push({ evalScript: String(e) })
      r = 'EvalScript error.'
    }
    setTimeout(() => cb(r), 5)
  },
  registerKeyEventsInterest() {}
}
window.cep = { fs: { showOpenDialogEx: () => ({ data: window.__pick ?? [], err: 0 }), showSaveDialogEx: () => ({ data: '', err: 0 }) }, util: { openURLInDefaultBrowser() {} } }
/** o que o teste olha */
window.__fake = {
  log,
  breakHost: (r) => (broken = r),
  forgetHost: () => delete context.typosHost,
  drop: (file, track, at) => {
    const item = new Item(path.basename(file), ProjectItemType.CLIP, file, 0)
    root.list.push(item)
    V[track].overwriteClip(item, at)
  },
  mark: (a, b) => (seq.io = [a, b]),
  state: () => ({
    io: seq.io,
    v: V.map((t) => ({ muted: t.muted, clips: t.items.map((c) => [c.name, +c.s.toFixed(3), +c.e.toFixed(3), +c.i.toFixed(3), c.projectItem.file, c.disabled]) })),
    a: A.map((t) => ({ muted: t.muted, clips: t.items.map((c) => [c.name, +c.s.toFixed(3), +c.e.toFixed(3), c.projectItem.file]) }))
  }),
  drag: (name, by) => V.forEach((t) => t.items.forEach((c) => c.name === name && ((c.s += by), (c.e += by), (c.sel = true))))
}
