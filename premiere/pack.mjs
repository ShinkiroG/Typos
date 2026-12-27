/**
 * O zip que o autor recebe: o painel, o instalador e a ferramenta de assinar da Adobe.
 *   ZXPSIGNCMD=<ZXPSignCmd.exe (win64)> npm run premiere:pack
 * A ferramenta não fica no repositório; ela vem no pacote npm zxp-provider (bin/4.1.1/win64).
 */
import { execFileSync } from 'child_process'
import { existsSync, promises as fs } from 'fs'
import { join } from 'path'

export async function pack(here, version) {
  const tool = process.env.ZXPSIGNCMD
  if (!tool || !existsSync(tool)) throw new Error('aponte a variável ZXPSIGNCMD pro ZXPSignCmd.exe')
  const name = `Typos-Premiere-${version}`
  const dir = join(here, 'dist', name)
  const install = join(here, 'install')
  await fs.mkdir(join(dir, 'ferramentas'), { recursive: true })
  await fs.cp(join(here, 'dist/Typos'), join(dir, 'Typos'), { recursive: true })
  await fs.copyFile(tool, join(dir, 'ferramentas/ZXPSignCmd.exe'))
  await fs.copyFile(join(install, 'instalar.ps1'), join(dir, 'ferramentas/instalar.ps1'))
  for (const f of ['Instalar.cmd', 'Desinstalar.cmd']) await fs.copyFile(join(install, f), join(dir, f))
  // o Bloco de Notas do Windows só reconhece os acentos com a marca do começo
  const text = await fs.readFile(join(install, 'LEIA-ME.txt'), 'utf8')
  await fs.writeFile(join(dir, 'LEIA-ME.txt'), '\ufeff' + text.replace(/\r?\n/g, '\r\n'))
  const zip = join(here, 'dist', name + '.zip')
  // o tar do Windows (10 em diante) também faz zip
  if (process.platform === 'win32') execFileSync('tar', ['-a', '-c', '-f', zip, name], { cwd: join(here, 'dist') })
  else execFileSync('zip', ['-qr', zip, name], { cwd: join(here, 'dist') })
  console.log('pacote: ' + zip)
}
