#!/usr/bin/env node
/** no lugar do Claude Code: guarda o pedido que recebeu e responde uma animação simples */
const fs = require('fs')
const path = require('path')
const input = fs.readFileSync(0, 'utf8')
const dir = path.join(process.env.PP_WORK, 'pedidos')
fs.mkdirSync(dir, { recursive: true })
fs.writeFileSync(path.join(dir, `${String(fs.readdirSync(dir).length).padStart(2, '0')}.txt`), input)
const html = (extra) => `<!doctype html><html><head><meta charset="utf-8"><style>
html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#10131a}
video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
#b{position:absolute;left:200px;top:400px;width:200px;height:200px;background:#ff3355;animation:m 2s linear forwards}
@keyframes m{to{transform:translateX(1200px)}}
</style></head><body><video src="embaixo.mp4" muted playsinline></video><div id="b">${extra}</div></body></html>`
let result
if (input.includes('<guia>')) result = `<guia>Guia de teste</guia><demo>${html('')}</demo>`
else if (input.includes('AJUSTE na prévia atual')) result = '<edits><edit><old>background:#ff3355</old><new>background:#33ff55</new></edit></edits>'
else result = `<demo>${html('')}</demo>`
console.log(JSON.stringify({ is_error: false, result }))
