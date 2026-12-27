/** o plugin não se atualiza sozinho: a versão nova vem pelo instalador */
export const installMode = () => 'portable' as const
export const checkManually = async () => null
export const installDownloadedNow = async () => null
export const initUpdater = () => null
