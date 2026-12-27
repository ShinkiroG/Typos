import { ipcMain } from 'electron'

/** sem corretor no painel (os dicionários pesam dezenas de MB); a lista de idiomas o Estilo usa */
export function initSpell() {
  ipcMain.handle('spell:languages', () => ['pt-BR', 'pt-PT', 'en-US', 'en-GB', 'es-ES'])
  ipcMain.handle('spell:check', () => [])
  ipcMain.handle('spell:suggest', () => [])
  ipcMain.handle('spell:add', () => null)
}
