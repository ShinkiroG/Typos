import { app } from 'electron'
import { join } from 'path'
import { promises as fs } from 'fs'
import { serial, writeAtomic } from './fsx'

/** Conexões de IA e quem faz cada tarefa (ver main/ai.ts). Chaves nunca saem do main. */
export interface AiSettings {
  anthropicKey?: string
  anthropicModel?: string
  openaiKey?: string
  openaiTextModel?: string
  openaiImageModel?: string
  /** caminho manual do claude.exe, se não for achado sozinho */
  claudeCodePath?: string
  /** caminho manual do codex.exe, se não for achado sozinho */
  codexPath?: string
  /** modelo do Codex (vazio = o padrão do Codex) */
  codexModel?: string
  /** modelo do Claude pro motion dos blocos (Claude Code e API da Anthropic); vazio = o padrão da conexão */
  motionModel?: string
  routeText?: 'claude-code' | 'codex' | 'anthropic' | 'openai'
  routeImage?: 'claude-code' | 'codex' | 'anthropic' | 'openai'
}

export interface AppSettings {
  lastParent?: string
  autoUpdate: boolean
  /** fica só no PC do usuário (userData), nunca vai pro renderer nem pro repositório */
  elevenLabsKey?: string
  ai?: AiSettings
  /** caminho manual do ffmpeg.exe (Montagem) */
  ffmpegPath?: string
  /** caminho manual do yt-dlp.exe */
  ytdlpPath?: string
  /** modelo do Whisper pro corte automático */
  whisperModel?: string
  /** quantos arquivos o Whisper lê ao mesmo tempo (1–4) */
  whisperParallel?: number
  /** atalhos trocados pelo usuário (id da ação → tecla); o resto usa o padrão */
  keys?: Record<string, string>
  /** gravação do clipe de motion: 'cpu' (x264, qualidade máxima, padrão) ou 'gpu' (NVENC da NVIDIA, bem mais rápido) */
  motionEncoder?: 'cpu' | 'gpu'
  /** quadros por segundo do clipe de motion em HTML (30 padrão; 60 pra render em 60 fps) */
  motionFps?: 30 | 60
  /** motion blur do clipe de motion em HTML: quantos subquadros misturar por quadro (0 = desligado) */
  motionBlur?: 0 | 4 | 8
  /** resolução do clipe de motion aprovado: lado menor em 1080 (Full HD, padrão) ou 2160 (4K) */
  motionRes?: 1080 | 2160
  /** render da timeline (partes e letterings): 'gpu' (NVENC, padrão quando a placa existe) ou 'cpu' (x264) */
  renderEncoder?: 'cpu' | 'gpu'
  /** caminho manual do AfterFX.exe (motion no After Effects); vazio = procura sozinho */
  aePath?: string
  /** workspace YouTube (simula a página do vídeo); vazio = ligado */
  youtubePage?: boolean
}

const DEFAULTS: AppSettings = { autoUpdate: true }
const file = () => join(app.getPath('userData'), 'settings.json')

export async function loadSettings(): Promise<AppSettings> {
  try {
    return { ...DEFAULTS, ...JSON.parse(await fs.readFile(file(), 'utf8')) }
  } catch {
    return { ...DEFAULTS }
  }
}

const queue = serial()

/**
 * Junta o patch ao que está salvo. Em fila e com gravação atômica: dois ajustes mudados ao mesmo tempo
 * não se perdem, e uma queda no meio da gravação não deixa o settings.json (com as chaves) pela metade.
 */
export function saveSettings(patch: Partial<AppSettings>): Promise<AppSettings> {
  return queue('settings', async () => {
    const next = { ...(await loadSettings()), ...patch }
    await fs.mkdir(app.getPath('userData'), { recursive: true })
    await writeAtomic(file(), JSON.stringify(next, null, 2))
    return next
  })
}
