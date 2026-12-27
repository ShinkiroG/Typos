import { homedir, tmpdir } from 'os'
import { join } from 'path'

const roaming = () => process.env.APPDATA ?? join(homedir(), 'AppData', 'Roaming')

/** onde o plugin guarda os estilos e ajustes dele (nunca mexe na pasta do Typos) */
export const plugDir = () => join(roaming(), 'Typos-Premiere')
/** a pasta do Typos: só é lida, na importação */
export const typosDir = () => process.env.TYPOS_DIR ?? join(roaming(), 'Typos')

export function osPath(name: string) {
  const home = homedir()
  if (name === 'userData') return plugDir()
  if (name === 'temp') return tmpdir()
  if (name === 'home') return home
  if (name === 'appData') return roaming()
  if (name === 'documents') return join(home, 'Documents')
  if (name === 'desktop') return join(home, 'Desktop')
  if (name === 'downloads') return join(home, 'Downloads')
  if (name === 'videos') return join(home, 'Videos')
  return home
}
