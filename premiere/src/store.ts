import { existsSync, promises as fs } from 'fs'
import { basename, dirname, extname, join } from 'path'
import { readJson, serial, writeJson } from '@typos/main/fsx'
import { newBlock } from '@typos/renderer/src/montage/blocks'
import type { InstructionBlock } from '@typos/renderer/src/lib'

/** o que o plugin guarda de cada bloco, além do que o Typos já guarda */
export interface PBlock {
  block: InstructionBlock
  /** a pasta "<projeto> - Typos" onde moram o bloco e as prévias dele */
  dir: string
  /** como ler o vídeo de baixo: direto dos arquivos, exportando pelo Premiere, ou escolher sozinho */
  under: 'auto' | 'rapido' | 'fiel'
  /** segundos de fala antes e depois que vão como contexto */
  before: number
  after: number
  /** trilhas de áudio que este bloco não escuta (índice no Premiere) */
  deaf: number[]
}

interface File1 {
  version: 1
  /** estilo padrão de cada sequência */
  styles: Record<string, string>
  blocks: Record<string, Omit<PBlock, 'dir'>>
}

const FILE = 'blocos.json'
const queue = serial()

/** a pasta do projeto do Premiere onde o plugin guarda tudo (ao lado do .prproj) */
export const dirOfProject = (prproj: string) => join(dirname(prproj), `${basename(prproj, extname(prproj))} - Typos`)

/** a pasta de um bloco, pelo caminho do arquivo que está na timeline (o projeto pode ter sido salvo com outro nome) */
export const dirOfClip = (path: string) => /^(.*)[\\/](?:blocos[\\/][^\\/]+|previas[\\/][^\\/]+[\\/][^\\/]+)$/.exec(path)?.[1] ?? ''

const empty = (): File1 => ({ version: 1, styles: {}, blocks: {} })

export async function loadStore(dir: string): Promise<File1> {
  return { ...empty(), ...(await readJson<Partial<File1>>(join(dir, FILE), {})) }
}

/** lê, muda e grava numa fila só (duas mudanças juntas não se atropelam) */
export function changeStore(dir: string, f: (s: File1) => void) {
  return queue(dir, async () => {
    const file = join(dir, FILE)
    // arquivo quebrado não vira um vazio por cima: fica guardado ao lado
    const s = await loadStore(dir)
    if (existsSync(file) && !Object.keys(s.blocks).length && (await fs.readFile(file, 'utf8').catch(() => '{}')).length > 200) await fs.copyFile(file, file + '.bak').catch(() => null)
    f(s)
    await fs.mkdir(dir, { recursive: true })
    await writeJson(file, s)
  })
}

export const saveBlock = ({ dir, ...p }: PBlock) => changeStore(dir, (s) => void (s.blocks[p.block.id] = p))

/** bloco novo; os segundos de contexto vêm dos Ajustes */
export const freshBlock = (dir: string, start: number, end: number, context: { before: number; after: number }): PBlock => ({
  block: { ...newBlock('bloco', start, end), dynamic: true },
  dir,
  under: 'auto',
  ...context,
  deaf: []
})
