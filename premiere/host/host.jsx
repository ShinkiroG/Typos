/*
 * O lado do Premiere: o painel chama typosHost("função", {dados}) e recebe um JSON de volta.
 * ExtendScript é JavaScript ES3 (sem let, JSON, map, forEach). Só o que mexe na timeline fica aqui;
 * as decisões ficam no painel.
 */
/* global app, qe, Time, ProjectItemType, $ */
$.global.typosHost = (function () {
  var TICKS = 254016000000
  /* o bloco se reconhece pelo caminho do arquivo dele, então sobrevive a mover, cortar e salvar o projeto */
  var PLACE = /[\\\/]blocos[\\\/](b\w+)\.png$/i
  var CLIP = /[\\\/]previas[\\\/]([^\\\/]+)[\\\/]clipe-[^\\\/]+\.mp4$/i
  var SOUND = /[\\\/]previas[\\\/]([^\\\/]+)[\\\/]sons-[^\\\/]+\.wav$/i
  var EPS = 0.004

  function str(s) {
    var out = '"'
    s = String(s)
    for (var i = 0; i < s.length; i++) {
      var c = s.charAt(i)
      var n = s.charCodeAt(i)
      if (c === '"' || c === '\\') out += '\\' + c
      else if (n < 32 || n > 126) out += '\\u' + ('000' + n.toString(16)).slice(-4)
      else out += c
    }
    return out + '"'
  }
  function json(v) {
    var i
    var parts = []
    if (v === null || v === undefined) return 'null'
    if (typeof v === 'number') return isFinite(v) ? String(v) : 'null'
    if (typeof v === 'boolean') return v ? 'true' : 'false'
    if (typeof v === 'string' || v instanceof String) return str(v)
    if (v instanceof Array) {
      for (i = 0; i < v.length; i++) parts.push(json(v[i]))
      return '[' + parts.join(',') + ']'
    }
    for (i in v) if (v.hasOwnProperty(i) && typeof v[i] !== 'function') parts.push(str(i) + ':' + json(v[i]))
    return '{' + parts.join(',') + '}'
  }

  /** a sequência ativa; com o foco num painel solto ela pode vir vazia: se o projeto só tem uma, é ela */
  function current() {
    var p = app.project
    if (!p) return null
    if (p.activeSequence) return p.activeSequence
    try {
      if (p.sequences.numSequences === 1) return p.sequences[0]
    } catch (e) {}
    return null
  }
  function sequence() {
    var s = current()
    if (!s) throw new Error('Abra uma sequência no Premiere.')
    return s
  }
  function pathOf(item) {
    try {
      return item ? String(item.getMediaPath() || '') : ''
    } catch (e) {
      return ''
    }
  }
  function norm(p) {
    return String(p)
      .replace(/^\\\\\?\\/, '')
      .replace(/\//g, '\\')
      .toLowerCase()
  }
  function time(sec) {
    var t = new Time()
    t.seconds = sec
    return t
  }
  function fps(s) {
    return TICKS / Number(s.timebase)
  }
  function inOut(s) {
    var a = Number(s.getInPoint())
    var b = Number(s.getOutPoint())
    return { a: a, b: b }
  }
  function blockId(path) {
    var m = PLACE.exec(path) || CLIP.exec(path)
    return m ? m[1] : ''
  }

  function info(c, track) {
    var path = pathOf(c.projectItem)
    return {
      id: blockId(path),
      kind: PLACE.test(path) ? 'place' : 'clip',
      path: path,
      track: track,
      start: c.start.seconds,
      end: c.end.seconds,
      offset: c.inPoint.seconds,
      name: String(c.name)
    }
  }

  /** percorre os clipes das trilhas de vídeo; `f` devolve true pra parar */
  function eachVideo(s, f) {
    for (var t = 0; t < s.videoTracks.numTracks; t++) {
      var clips = s.videoTracks[t].clips
      for (var i = 0; i < clips.numItems; i++) if (f(clips[i], t)) return
    }
  }
  /** o clipe que representa o bloco na timeline (o marcador ou o motion já aprovado) */
  function holder(s, id) {
    var got = null
    eachVideo(s, function (c, t) {
      if (blockId(pathOf(c.projectItem)) === id) {
        got = { clip: c, track: t }
        return true
      }
    })
    if (!got) throw new Error('Não achei este bloco na sequência aberta.')
    return got
  }

  // ---------- leitura ----------
  function pulse() {
    var p = app.project
    var s = current()
    var out = { version: String(app.version), app: String(app.path || ''), project: p ? String(p.path || '') : '', seq: null }
    if (!s) return out
    // agulha, marcação e seleção são extras: se uma falhar, o painel continua funcionando
    var io = { a: -1, b: -1 }
    try {
      io = inOut(s)
    } catch (e) {}
    var at = 0
    try {
      at = s.getPlayerPosition().seconds
    } catch (e2) {}
    out.seq = {
      id: String(s.sequenceID),
      name: String(s.name),
      w: Number(s.frameSizeHorizontal),
      h: Number(s.frameSizeVertical),
      fps: fps(s),
      t: at,
      from: io.a,
      to: io.b
    }
    out.sel = []
    try {
      var sel = s.getSelection()
      for (var i = 0; sel && i < sel.length && i < 50; i++) {
        var id = blockId(pathOf(sel[i].projectItem))
        if (id) out.sel.push(info(sel[i], Number(sel[i].parentTrackIndex)))
      }
    } catch (e3) {}
    return out
  }

  function blocks() {
    var s = sequence()
    var out = []
    eachVideo(s, function (c, t) {
      if (blockId(pathOf(c.projectItem))) out.push(info(c, t))
    })
    return out
  }

  /** tamanho, posição, giro e opacidade no padrão, sem efeito nem animação? */
  function look(c) {
    var r = { plain: true, scale: 100, blend: '' }
    try {
      for (var i = 0; i < c.components.numItems; i++) {
        var k = c.components[i]
        var p = k.properties
        var name = String(k.matchName)
        var j
        if (/ADBE Motion$/.test(name)) {
          for (j = 0; j < p.numItems; j++) if (p[j].isTimeVarying()) r.plain = false
          var pos = p[0].getValue()
          r.scale = Number(p[1].getValue())
          if (Math.abs(pos[0] - 0.5) > 0.001 || Math.abs(pos[1] - 0.5) > 0.001 || Number(p[4].getValue()) !== 0) r.plain = false
          // depois da âncora vêm a antitremulação e, nas versões novas, o corte das bordas: 0 é o padrão
          for (j = 6; j < p.numItems; j++) if (typeof p[j].getValue() === 'number' && p[j].getValue() !== 0) r.plain = false
        } else if (/ADBE Opacity$/.test(name)) {
          if (p[0].isTimeVarying() || Math.abs(Number(p[0].getValue()) - 100) > 0.01) r.plain = false
          if (p.numItems > 1) r.blend = String(p[1].getValue())
        } else r.plain = false
      }
    } catch (e) {
      r.plain = false
    }
    return r
  }

  /** volume do clipe em dB (o Premiere guarda de 0 a 1, com +15 dB no topo) */
  function gain(c) {
    try {
      for (var i = 0; i < c.components.numItems; i++) {
        var k = c.components[i]
        if (!/^volume/i.test(String(k.displayName))) continue
        for (var j = 0; j < k.properties.numItems; j++) {
          var v = k.properties[j].getValue()
          if (typeof v !== 'number') continue
          return v > 0 ? (20 * Math.log(v)) / Math.LN10 + 15 : -100
        }
      }
    } catch (e) {}
    return 0
  }

  function readTracks(tracks, from, to, video) {
    var out = []
    for (var t = 0; t < tracks.numTracks; t++) {
      var tr = tracks[t]
      var row = { index: t, name: String(tr.name), muted: !!tr.isMuted(), clips: [], mixed: false }
      for (var i = 0; i < tr.clips.numItems; i++) {
        var c = tr.clips[i]
        if (c.end.seconds <= from + EPS || c.start.seconds >= to - EPS || c.disabled) continue
        var item = c.projectItem
        var x = info(c, t)
        x.speed = 1
        try {
          x.speed = c.isSpeedReversed() ? -1 : Number(c.getSpeed())
        } catch (e) {}
        x.nested = false
        try {
          x.nested = !!(item && item.isSequence())
        } catch (e2) {}
        if (video) {
          var l = look(c)
          x.plain = l.plain
          x.scale = l.scale
          x.blend = l.blend
          try {
            x.adjustment = !!c.isAdjustmentLayer()
          } catch (e3) {}
        } else x.db = gain(c)
        row.clips.push(x)
      }
      try {
        for (var k = 0; k < tr.transitions.numItems; k++) {
          var q = tr.transitions[k]
          if (q.end.seconds > from && q.start.seconds < to) row.mixed = true
        }
      } catch (e4) {}
      out.push(row)
    }
    return out
  }

  function scan(o) {
    var s = sequence()
    return { video: readTracks(s.videoTracks, o.from, o.to, true), audio: readTracks(s.audioTracks, o.from, o.to, false) }
  }

  /** arquivos importados no projeto (o "Material bruto" do bloco) */
  function media(o) {
    var out = []
    var walk = function (bin, where) {
      for (var i = 0; i < bin.children.numItems && out.length < o.max; i++) {
        var it = bin.children[i]
        if (it.type === ProjectItemType.BIN) walk(it, where + String(it.name) + '/')
        else {
          var p = pathOf(it)
          if (p && !blockId(p) && !SOUND.test(p)) out.push({ path: p, name: where + String(it.name) })
        }
      }
    }
    walk(app.project.rootItem, '')
    return out
  }

  // ---------- pôr na timeline ----------
  function bin() {
    var root = app.project.rootItem
    for (var i = 0; i < root.children.numItems; i++) if (root.children[i].type === ProjectItemType.BIN && String(root.children[i].name) === 'Typos') return root.children[i]
    return root.createBin('Typos')
  }
  function find(folder, path) {
    for (var i = 0; i < folder.children.numItems; i++) {
      var it = folder.children[i]
      if (it.type === ProjectItemType.BIN) {
        var in2 = find(it, path)
        if (in2) return in2
      } else if (norm(pathOf(it)) === norm(path)) return it
    }
    return null
  }
  function bring(path) {
    var got = find(app.project.rootItem, path)
    if (got) return got
    var b = bin()
    app.project.importFiles([path], true, b, false)
    got = find(b, path) || find(app.project.rootItem, path)
    if (!got) throw new Error('O Premiere não importou o arquivo ' + path)
    return got
  }
  function busy(track, from, to, skip) {
    for (var i = 0; i < track.clips.numItems; i++) {
      var c = track.clips[i]
      if (c.start.seconds < to - EPS && c.end.seconds > from + EPS && !(skip && c.nodeId === skip)) return true
    }
    return false
  }
  /** trilha livre no trecho, a partir de `first`; se não tem, cria uma no fim */
  function freeTrack(s, video, first, from, to) {
    var list = function () {
      return video ? s.videoTracks : s.audioTracks
    }
    for (var i = first; i < list().numTracks; i++) if (!list()[i].isLocked() && !busy(list()[i], from, to)) return i
    var n = list().numTracks
    app.enableQE()
    var q = qe.project.getActiveSequence()
    if (video) q.addTracks(1, n, 0)
    else q.addTracks(0, 0, 1, 1, n)
    if (list().numTracks <= n) throw new Error('Crie uma trilha de ' + (video ? 'vídeo' : 'áudio') + ' livre em cima deste trecho e tente de novo.')
    return list().numTracks - 1
  }
  function placed(track, path) {
    for (var i = 0; i < track.clips.numItems; i++) if (norm(pathOf(track.clips[i].projectItem)) === norm(path)) return track.clips[i]
    return null
  }

  function add(o) {
    var s = sequence()
    var item = bring(o.png)
    try {
      item.setOutPoint(o.end - o.start, 4)
    } catch (e) {}
    try {
      item.setColorLabel(1)
    } catch (e2) {}
    var top = 0
    eachVideo(s, function (c, t) {
      if (t + 1 > top && c.start.seconds < o.end - EPS && c.end.seconds > o.start + EPS) top = t + 1
    })
    // a imagem pode entrar com a duração padrão do Premiere antes de ser aparada: precisa caber sem apagar nada
    var t = freeTrack(s, true, top, o.start, Math.max(o.end, o.start + 12))
    s.videoTracks[t].overwriteClip(item, o.start)
    var c = placed(s.videoTracks[t], o.png)
    if (!c) throw new Error('O Premiere não pôs o bloco na timeline.')
    if (Math.abs(c.end.seconds - o.end) > EPS) c.end = time(o.end)
    c.name = o.name
    select({ id: o.id })
    return info(c, t)
  }

  function move(o) {
    var s = sequence()
    var h = holder(s, o.id)
    if (busy(s.videoTracks[h.track], o.start, o.end, h.clip.nodeId)) throw new Error('Tem outro clipe nesse tempo, na mesma trilha.')
    if (o.start >= h.clip.start.seconds) {
      h.clip.end = time(o.end)
      h.clip.start = time(o.start)
    } else {
      h.clip.start = time(o.start)
      h.clip.end = time(o.end)
    }
    var now = info(h.clip, h.track)
    if (Math.abs(now.start - o.start) > 0.05 || Math.abs(now.end - o.end) > 0.05) throw new Error('O Premiere não aceitou esse tempo pelo painel. Arraste ou apare o bloco direto na timeline.')
    return now
  }

  function rename(o) {
    holder(sequence(), o.id).clip.name = o.name
    return true
  }

  function drop(o) {
    holder(sequence(), o.id).clip.remove(false, false)
    return true
  }

  function select(o) {
    var s = sequence()
    eachVideo(s, function (c) {
      var mine = blockId(pathOf(c.projectItem)) === o.id
      if (mine || c.isSelected()) c.setSelected(mine, true)
    })
    if (o.go) s.setPlayerPosition(holder(s, o.id).clip.start.ticks)
    return true
  }

  /** troca o bloco (ou o motion aprovado antes) pelo clipe gravado, no mesmo lugar e na mesma trilha */
  function swap(o) {
    var s = sequence()
    var item = bring(o.file)
    var sound = o.sound ? bring(o.sound) : null
    var h = holder(s, o.id)
    var was = info(h.clip, h.track)
    var offset = was.kind === 'clip' ? was.offset : 0
    var i
    try {
      item.setInPoint(offset, 4)
      item.setOutPoint(offset + was.end - was.start, 4)
    } catch (e) {}
    if (o.fit) item.setScaleToFrameSize()
    h.clip.remove(false, false)
    var track = s.videoTracks[was.track]
    track.overwriteClip(item, was.start)
    var c = placed(track, o.file)
    if (!c) throw new Error('O Premiere não pôs o clipe na timeline. Desfaça com Ctrl+Z; o arquivo está em ' + o.file)
    if (c.end.seconds > was.end + EPS) c.end = time(was.end)
    c.name = o.name
    // os sons de uma aprovação anterior deste bloco saem antes de os novos entrarem
    for (var t = 0; t < s.audioTracks.numTracks; t++)
      for (i = s.audioTracks[t].clips.numItems - 1; i >= 0; i--) {
        var m = SOUND.exec(pathOf(s.audioTracks[t].clips[i].projectItem))
        if (m && m[1] === o.id) s.audioTracks[t].clips[i].remove(false, false)
      }
    if (sound) {
      var a = freeTrack(s, false, 1, was.start - offset, was.start - offset + o.seconds)
      s.audioTracks[a].overwriteClip(sound, was.start - offset)
    }
    return info(c, was.track)
  }

  // ---------- exportar um trecho como o Premiere mostra ----------
  function render(o) {
    var s = sequence()
    var io = inOut(s)
    var undo = []
    var i
    var mute = function (tr) {
      if (tr.isMuted()) return
      tr.setMute(1)
      undo.push(function () {
        tr.setMute(0)
      })
    }
    var hide = function (c) {
      c.disabled = true
      undo.push(function () {
        c.disabled = false
      })
    }
    try {
      for (i = 0; i < s.videoTracks.numTracks; i++) if (o.above !== null && i >= o.above) mute(s.videoTracks[i])
      for (i = 0; i < s.audioTracks.numTracks; i++) if (o.onlyAudio && !o.onlyAudio[i]) mute(s.audioTracks[i])
      // os marcadores dos outros blocos não são vídeo: não podem aparecer
      eachVideo(s, function (c) {
        if (!c.disabled && c.start.seconds < o.to && c.end.seconds > o.from && PLACE.test(pathOf(c.projectItem))) hide(c)
      })
      s.setInPoint(o.from)
      s.setOutPoint(o.to)
      return String(s.exportAsMediaDirect(o.file, o.preset, 1))
    } finally {
      while (undo.length) undo.pop()()
      s.setInPoint(io.a)
      s.setOutPoint(io.b)
    }
  }

  var calls = { pulse: pulse, blocks: blocks, scan: scan, media: media, add: add, move: move, rename: rename, drop: drop, select: select, swap: swap, render: render }
  return function (name, args) {
    try {
      return json({ ok: calls[name](args || {}) })
    } catch (e) {
      return json({ error: String(e.message || e) })
    }
  }
})()
