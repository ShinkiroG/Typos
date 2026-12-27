import { join } from 'path'
import { mkdirSync, readFileSync } from 'fs'
import { writeAtomic } from '@typos/main/fsx'
import { plugDir } from './shim/paths'

/** os ajustes que só existem no plugin (os outros são os do Typos, no settings.json ao lado) */
export interface Config {
  /** contexto de fala dos blocos novos (s) */
  before: number
  after: number
  /** navegador que grava as animações; vazio = procura sozinho */
  browser: string
  /** predefinições de exportação do Premiere (.epr); vazio = procura sozinho */
  videoPreset: string
  audioPreset: string
  /** já trouxe os estilos do Typos na primeira vez */
  imported: boolean
}

const DEFAULTS: Config = { before: 8, after: 5, browser: '', videoPreset: '', audioPreset: '', imported: false }
const file = () => join(plugDir(), 'premiere.json')

let cur: Config | null = null

export function config(): Config {
  if (cur) return cur
  try {
    cur = { ...DEFAULTS, ...JSON.parse(readFileSync(file(), 'utf8')) }
  } catch {
    cur = { ...DEFAULTS }
  }
  return cur!
}

export async function setConfig(p: Partial<Config>) {
  cur = { ...config(), ...p }
  mkdirSync(plugDir(), { recursive: true })
  await writeAtomic(file(), JSON.stringify(cur, null, 2))
  return cur
}
