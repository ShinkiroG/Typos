#!/usr/bin/env node
/** o ffmpeg de verdade, menos o Whisper: no lugar dele, uma palavra a cada segundo com o tempo do arquivo */
const { spawnSync } = require('child_process')
const fs = require('fs')
const args = process.argv.slice(2)
const w = args.find((a) => a.includes('whisper='))
if (!w) {
  const r = spawnSync(process.env.PP_FFMPEG, args, { stdio: 'inherit' })
  process.exit(r.status ?? 1)
}
const out = w.match(/destination=([^:]+(?:\\\\:[^:]+)*)/)[1].replace(/\\\\:/g, ':')
const inFile = args[args.indexOf('-i') + 1]
const d = Number(spawnSync(process.env.PP_FFPROBE, ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', inFile]).stdout)
fs.writeFileSync(out, Array.from({ length: Math.floor(d) }, (_, i) => JSON.stringify({ start: i * 1000 + 200, end: i * 1000 + 700, text: `palavra${i}` })).join('\n'))
