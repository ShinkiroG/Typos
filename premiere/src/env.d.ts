/** versão do plugin (vem do package.json do Typos no build) */
declare const PLUGIN_VERSION: string
declare module '*.css'
declare module '*?raw' {
  const text: string
  export default text
}
