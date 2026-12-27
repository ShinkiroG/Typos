/**
 * O fluxo inteiro do plugin com um Premiere de mentira (fake-premiere.cjs), num Electron antigo que tem quase
 * o mesmo Chromium e Node do painel de verdade.
 *   PP_WORK=<pasta nova, é apagada> xvfb-run -a <electron 17> --no-sandbox premiere/test/e2e.cjs
 */
const { app, BrowserWindow } = require('electron')
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { execFileSync } = require('child_process')

const W = process.env.PP_WORK
const here = __dirname
const bin = (n) => execFileSync('which', [n]).toString().trim()
Object.assign(process.env, {
  PP_FFMPEG: bin('ffmpeg'),
  PP_FFPROBE: bin('ffprobe'),
  PP_DIST: path.join(here, '../dist/Typos'),
  APPDATA: path.join(W, 'appdata'),
  TYPOS_BROWSER: process.env.TYPOS_BROWSER ?? '/opt/pw-browsers/chromium'
})

// ---------- cenário ----------
fs.rmSync(W, { recursive: true, force: true })
const T = path.join(W, 'appdata/Typos')
const mk = (p) => fs.mkdirSync(p, { recursive: true })
for (const d of ['format-media/frames', 'whisper', 'estilos/est1']) mk(path.join(T, d))
mk(path.join(W, 'Premiere/MediaIO/systempresets/4E49434B_48323634'))
mk(path.join(W, 'Premiere/MediaIO/systempresets/3F3F3F3F_57415645'))
fs.writeFileSync(path.join(W, 'Premiere/MediaIO/systempresets/4E49434B_48323634/Match Source - High bitrate.epr'), '')
fs.writeFileSync(path.join(W, 'Premiere/MediaIO/systempresets/3F3F3F3F_57415645/Waveform Audio 48kHz 16-bit.epr'), '')
fs.writeFileSync(path.join(W, 'Projeto Teste.prproj'), '')
const ff = (...a) => execFileSync(process.env.PP_FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', ...a])
ff('-f', 'lavfi', '-i', 'testsrc=s=1920x1080:r=30', '-f', 'lavfi', '-i', 'sine=440:r=48000', '-t', '40', '-pix_fmt', 'yuv420p', '-preset', 'ultrafast', path.join(W, 'gravacao.mp4'))
ff('-f', 'lavfi', '-i', 'sine=110:r=48000', '-t', '40', path.join(W, 'trilha.wav'))
const ref = path.join(T, 'format-media/ref.png')
ff('-f', 'lavfi', '-i', 'color=c=orange:s=320x180', '-frames:v', '1', ref)
for (const m of ['ggml-large-v3.bin', 'ggml-silero-v5.1.2.bin']) fs.writeFileSync(path.join(T, 'whisper', m), 'x')
fs.writeFileSync(path.join(T, 'estilos/est1/assets.md'), 'memória')
const motion = { refs: [{ id: 'r1', kind: 'image', path: ref, name: 'ref.png' }], colors: ['#ff3355', '#ffffff'], learned: { at: '2026-01-01T00:00:00Z', provider: 'claude-code', guide: 'GUIA DO DOCUMENTÁRIO', demoHtml: '<!doctype html><body style="background:#223">demo</body>' } }
fs.writeFileSync(
  path.join(T, 'formats.json'),
  JSON.stringify([
    { id: 'est1', name: 'Documentário', aspect: '16:9', wpm: 150, maxSeconds: null, lang: 'pt-BR', rules: 'REGRA DO DOCUMENTÁRIO', motion },
    { id: 'est2', name: 'Shorts', aspect: '9:16', wpm: 160, maxSeconds: 60, lang: 'pt-BR' }
  ])
)
fs.writeFileSync(path.join(T, 'settings.json'), JSON.stringify({ autoUpdate: true, ffmpegPath: path.join(here, 'fake-ffmpeg.cjs'), ai: { routeText: 'claude-code', claudeCodePath: path.join(here, 'fake-claude.cjs') } }))
const typosHash = () => crypto.createHash('sha1').update(fs.readFileSync(path.join(T, 'formats.json'))).update(fs.readFileSync(path.join(T, 'settings.json'))).digest('hex')
const before = typosHash()

// ---------- teste ----------
let failed = 0
const check = (name, ok, extra) => {
  if (!ok) failed++
  console.log(`${ok ? '✓' : '✗'} ${name}${ok || extra === undefined ? '' : ' → ' + (typeof extra === 'string' ? extra : JSON.stringify(extra))}`)
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const probe = (f) => JSON.parse(execFileSync(process.env.PP_FFPROBE, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', f]).toString())
/** a cor média de um quadradinho de um quadro do vídeo */
const pixel = (f, t, x, y) => [...execFileSync(process.env.PP_FFMPEG, ['-v', 'error', '-ss', String(t), '-i', f, '-frames:v', '1', '-vf', `crop=16:16:${x}:${y},scale=1:1`, '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-'])]

app.whenReady().then(async () => {
  const win = new BrowserWindow({ width: 460, height: 900, show: true, webPreferences: { nodeIntegration: true, contextIsolation: false, sandbox: false, webSecurity: true, preload: path.join(here, 'fake-premiere.cjs') } })
  win.webContents.on('console-message', (_e, level, text, line, src) => level >= 2 && !/Security Warning/.test(text) && console.log('  [console]', text.slice(0, 400), path.basename(src) + ':' + line))
  const js = (code) => win.webContents.executeJavaScript(`(async()=>{${code}})()`)
  const until = async (what, code, ms = 60000) => {
    for (const end = Date.now() + ms; Date.now() < end; await sleep(150)) if (await js(`return !!(${code})`).catch(() => false)) return true
    check('esperando ' + what, false, await js('return document.body.innerText.slice(0,1500)'))
    return false
  }
  const click = (text, scope = 'document') =>
    js(`const e=[...${scope}.querySelectorAll('button')].find(b=>b.offsetParent&&!b.disabled&&b.textContent.trim().startsWith(${JSON.stringify(text)}));if(!e)throw new Error('sem botão ${text}');e.click()`)
  const type = (sel, text) =>
    js(`const e=[...document.querySelectorAll(${JSON.stringify(sel)})].find(x=>x.offsetParent);const p=Object.getPrototypeOf(e);Object.getOwnPropertyDescriptor(p,'value').set.call(e,${JSON.stringify(text)});e.dispatchEvent(new Event(e.tagName==='SELECT'?'change':'input',{bubbles:true}))`)
  const shot = async (name) => fs.writeFileSync(path.join(W, name + '.png'), (await win.webContents.capturePage()).toPNG())
  const state = () => js('return window.__fake.state()')
  const formats = () => JSON.parse(fs.readFileSync(path.join(W, 'appdata/Typos-Premiere/formats.json'), 'utf8'))
  const asks = () => fs.readdirSync(path.join(W, 'pedidos')).sort().map((f) => fs.readFileSync(path.join(W, 'pedidos', f), 'utf8'))

  try {
    await win.loadFile(path.join(process.env.PP_DIST, 'index.html'))
    if (!(await until('o painel abrir', `document.querySelector('.pp-tabs')`, 20000))) return
    check('traz os 2 estilos do Typos na primeira abertura', formats().length === 2)
    const copied = formats()[0].motion.refs[0].path
    check('a referência do estilo é copiada', copied.includes('Typos-Premiere') && fs.existsSync(copied), copied)
    check('a memória dos assets vem junto', fs.existsSync(path.join(W, 'appdata/Typos-Premiere/estilos/est1/assets.md')))
    await until('a sequência', `document.querySelector('.pp-bar')`)
    await shot('1-vazio')

    // bloco novo no trecho marcado
    await js('window.__fake.mark(5, 9)')
    await sleep(900)
    await click('Novo bloco')
    await until('o bloco', `document.querySelector('.pp-block')`)
    let s = await state()
    let mark = s.v[2]?.clips.find((c) => /blocos/.test(c[4]))
    check('sem espaço com folga na V2 (o título está perto), cria a V3 e o marcador entra de 5 a 9 s', mark && Math.abs(mark[1] - 5) < 0.02 && Math.abs(mark[2] - 9) < 0.02, s.v)
    await type('.blk-form textarea', 'quadrado vermelho atravessando a tela')
    await until('o que está embaixo', `document.querySelector('.pp-ctx').innerText.includes('gravacao.mp4')`)
    // a música não atrapalha a transcrição
    await js(`[...document.querySelectorAll('.pp-tracks label')].find(l=>l.textContent.includes('A2')).querySelector('input').click()`)
    await shot('2-bloco')

    await click('Gerar prévia')
    await until('a prévia', `document.querySelector('.blk-prev video')||document.querySelector('.pp-warn:not(.soft)')`, 120000)
    check('a prévia sai sem erro', !(await js(`return document.querySelector('.pp-warn:not(.soft)')?.innerText`)), await js(`return document.querySelector('.pp-warn:not(.soft)')?.innerText`))
    const ask = asks()[0] ?? ''
    // o bloco começa em 5 s e o contexto é de 5 s antes (não há mais) e 5 depois: a palavra N do áudio cai em N+0,2−5 s
    check('a fala do trecho vai com o tempo certo', /\[0\.2s\] palavra5/.test(ask), ask.match(/## O que é falado neste[\s\S]{0,300}/)?.[0])
    check('a fala de antes e de depois vai só como contexto', /Antes do bloco[\s\S]*palavra4[\s\S]*Depois do bloco[\s\S]*palavra9/.test(ask) && !/\[0\.2s\][^\n]*palavra9/.test(ask), ask.match(/## O que é falado antes[\s\S]{0,600}/)?.[0])
    check('o vídeo de baixo vai no pedido', ask.includes('embaixo.mp4') && ask.includes('gravacao.mp4'))
    check('o estilo treinado vai no pedido', ask.includes('GUIA DO DOCUMENTÁRIO') && ask.includes('REGRA DO DOCUMENTÁRIO'))
    check('lê direto dos arquivos quando dá', !(await js('return window.__fake.log')).some((x) => x.exportou), await js('return window.__fake.log'))
    await sleep(500)
    await shot('3-previa')

    // ajuste em cima da prévia
    await click('Pedir ajustes')
    await sleep(200)
    await type('.blk-adjust textarea', 'quadrado verde')
    await click('Enviar ajuste')
    await until('o ajuste', `document.querySelector('.blk-prev-busy')`)
    await until('o ajuste acabar', `!document.querySelector('.blk-prev-busy')`, 120000)

    // o bloco foi arrastado 1 s na timeline depois da prévia: o clipe entra onde ele está agora
    await js(`window.__fake.drag('${mark[0]}', 1)`)
    await sleep(2500)
    await click('Aprovar e importar')
    await until('o clipe', `document.querySelector('.pp-ok')||document.querySelector('.pp-warn:not(.soft)')`, 180000)
    s = await state()
    const clip = s.v[2].clips.find((c) => /previas.*clipe-/.test(c[4]))
    check('o clipe entra no lugar do bloco', clip && Math.abs(clip[1] - 6) < 0.02 && Math.abs(clip[2] - 10) < 0.05 && !s.v[2].clips.some((c) => /blocos/.test(c[4])), s.v)
    if (clip) {
      const p = probe(clip[4])
      const v = p.streams.find((x) => x.codec_type === 'video')
      check('o clipe tem o tamanho e os quadros da sequência', v.width === 1920 && v.height === 1080 && v.avg_frame_rate === '30000/1001' && Math.abs(p.format.duration - 4) < 0.05, [v.width, v.height, v.avg_frame_rate, p.format.duration])
      check('o clipe vem sem som', !p.streams.some((x) => x.codec_type === 'audio'))
      // em 1 s o quadrado andou 600 px (de 200 pra 800); verde depois do ajuste
      const on = pixel(clip[4], 1, 890, 490)
      const off = pixel(clip[4], 1, 300, 490)
      check('a animação está no tempo certo e com o ajuste', on[1] > 200 && on[0] < 110 && on[2] < 130 && !(off[1] > 200 && off[0] < 110 && off[2] < 130), [on, off])
      ff('-ss', '1', '-i', clip[4], '-frames:v', '1', path.join(W, 'quadro.png'))
    }
    check('o resto da timeline fica igual', s.v[0].clips.length === 1 && s.a[0].clips.length === 1 && s.v[1].clips.some((c) => c[0] === 'Título' && c[1] === 14))
    check('a entrada e a saída da sequência ficam como estavam', s.io[0] === 5 && s.io[1] === 9, s.io)
    check('o motion aprovado entra na memória do estilo', formats()[0].motion.memory?.length === 1)
    await shot('4-aprovado')

    // trecho com efeito por cima: exporta pelo Premiere
    await js('window.__fake.mark(13, 16)')
    await sleep(900)
    await click('Novo bloco')
    await until('o segundo bloco', `document.querySelectorAll('.pp-item').length===2`)
    s = await state()
    check('o segundo bloco aproveita a trilha livre', s.v.length === 3 && s.v[2].clips.length === 2, s.v)
    await click('Gerar prévia')
    await until('a prévia 2', `document.querySelector('.blk-prev video')||document.querySelector('.pp-warn:not(.soft)')`, 120000)
    const exp = (await js('return window.__fake.log')).filter((x) => x.exportou)
    check('com efeito, exporta o trecho pelo Premiere', exp.length === 1 && Math.abs(exp[0].io[0] - 13) < 0.03 && Math.abs(exp[0].io[1] - 16) < 0.03 && exp[0].range === 1, exp)
    check('a trilha do bloco fica muda na exportação', exp[0]?.mudasV.join() === 'false,false,true', exp)
    s = await state()
    check('e tudo volta como estava', !s.v.some((t) => t.muted || t.clips.some((c) => c[5])) && Math.abs(s.io[0] - 13) < 1e-6 && Math.abs(s.io[1] - 16) < 1e-6, s)
    check('nenhum clipe do autor foi apagado', !(await js('return window.__fake.log')).some((x) => x.apagou), await js('return window.__fake.log'))

    // arrastar um bloco do painel até a V3, em 20 s
    await until('o bloco de arrastar', `document.querySelector('.pp-drag')`)
    const file = await js(`const d=new DataTransfer();const e=document.querySelector('.pp-drag');e.dispatchEvent(new DragEvent('dragstart',{dataTransfer:d,bubbles:true,cancelable:true}));const f=d.getData('com.adobe.cep.dnd.file.0');window.__fake.drop(f,2,20);e.dispatchEvent(new DragEvent('dragend',{dataTransfer:d,bubbles:true}));return f`)
    check('o arquivo do bloco já existe quando o arrasto começa', !!file && fs.existsSync(file), file)
    await until('o bloco arrastado', `document.querySelectorAll('.pp-item').length===3`)
    s = await state()
    check('o bloco arrastado vira um bloco de instrução, com nome e aberto no painel', s.v[2].clips.some((c) => c[1] === 20 && c[0] === 'Typos · Bloco 0:20') && (await js(`return document.querySelector('.pp-head b').textContent`)) === 'Bloco 0:20', s.v[2])
    await sleep(800)
    check('e já tem outro pronto pra arrastar', (await js(`const d=new DataTransfer();document.querySelector('.pp-drag').dispatchEvent(new DragEvent('dragstart',{dataTransfer:d,bubbles:true,cancelable:true}));return d.getData('com.adobe.cep.dnd.file.0')`)) !== file)

    // o Premiere esquece o script, ou responde com erro: o painel se recupera e diz o que houve
    await js('window.__fake.forgetHost()')
    await sleep(1500)
    check('recarrega o script sozinho', !(await js(`return document.querySelector('.pp-note.bad')?.innerText`)))
    await js(`window.__fake.breakHost('EvalScript error.')`)
    await until('o erro', `document.querySelector('.pp-note.bad')?.innerText.includes('EvalScript error')`, 12000)
    check('mostra a versão do Premiere junto do erro', await js(`return document.querySelector('.pp-note.bad').innerText.includes('26.5.2')`))
    await shot('4b-erro')
    await js(`window.__fake.breakHost('')`)
    await until('voltar ao normal', `!document.querySelector('.pp-note.bad')`, 8000)
    check('nada com acento cru vai pro Premiere', !(await js('return window.__fake.log')).some((x) => x.acento), await js('return window.__fake.log'))

    // reabrir o painel: os blocos voltam
    await win.reload()
    await until('reabrir', `document.querySelectorAll('.pp-item').length===3`, 20000)
    check('ao reabrir, os blocos e as prévias continuam', await js(`return document.querySelector('.pp-list').innerText.includes('aprovado')&&document.querySelector('.pp-list').innerText.includes('prévia pronta')`))

    // a tela de Estilo do Typos
    await click('Estilo', `document.querySelector('.pp-tabs')`)
    await sleep(1200)
    await shot('5-estilo')
    const names = await js(`return document.querySelector('.pp-studio').innerText`)
    check('a tela de Estilo abre com os estilos importados', names.includes('Documentário'), names.slice(0, 300))
    const last = (list) => list[list.length - 1]
    const side = await js(`const e=document.querySelector('.pp-studio');return e.scrollWidth-e.clientWidth`)
    check('a tela de Estilo cabe no painel estreito', side <= 0, side)
    await js('window.confirm=()=>true')
    await type('.st-name', 'Documentário novo')
    await click('Salvar estilo')
    await sleep(700)
    check('renomeia o estilo', formats()[0].name === 'Documentário novo' && formats()[0].motion.learned.guide === 'GUIA DO DOCUMENTÁRIO', formats().map((f) => f.name))
    await click('Treinar de novo')
    await sleep(500)
    for (const end = Date.now() + 40000; Date.now() < end && formats()[0].motion.learned.guide !== 'Guia de teste'; ) await sleep(200)
    check('treina de novo o estilo importado', formats()[0].motion.learned.guide === 'Guia de teste', formats()[0].motion.learned.guide)
    await js(`document.querySelector('[title^="Duplicar estilo"]').click()`)
    await sleep(300)
    await click('Salvar estilo')
    await sleep(700)
    check('duplica o estilo', formats().length === 3 && last(formats()).name.includes('(cópia)'), formats().map((f) => f.name))
    await js(`document.querySelector('[title="Excluir estilo"]').click()`)
    await sleep(700)
    check('exclui o estilo', formats().length === 2 && !formats().some((f) => f.name.includes('(cópia)')), formats().map((f) => f.name))
    await js(`document.querySelector('.pp-studio').scrollTop=1e6`)
    await sleep(200)
    await shot('5b-estilo-fim')
    win.setSize(1100, 900)
    await sleep(600)
    await shot('6-estilo-largo')
    win.setSize(460, 900)
    await click('Ajustes', `document.querySelector('.pp-tabs')`)
    await sleep(800)
    await shot('7-ajustes')
    const over = await js(`const p=document.querySelector('.pp-settings');const r=p.getBoundingClientRect().right;return [...p.querySelectorAll('*')].filter(e=>e.getBoundingClientRect().right>r+1).slice(0,4).map(e=>e.className||e.tagName)`)
    check('os Ajustes cabem no painel estreito', !over.length, over)
    await click('Importar do Typos')
    await sleep(400)
    await js(`document.querySelector('.pp-check input').click()`)
    await sleep(100)
    await click('Importar 1')
    await until('importar de novo', `document.querySelector('.pp-note')`)
    check('importar de novo entra como outro estilo', formats().length === 3 && formats()[2].name.includes('do Typos'), formats().map((f) => f.name))
    check('o Typos não foi alterado', typosHash() === before)
  } catch (e) {
    check('o teste foi até o fim', false, String(e?.stack ?? e))
    await shot('erro').catch(() => null)
  } finally {
    console.log(failed ? `${failed} falha(s)` : 'tudo certo')
    app.exit(failed ? 1 : 0)
  }
})
