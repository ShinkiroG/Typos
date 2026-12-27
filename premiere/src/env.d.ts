/** versão do plugin (premiere/build.mjs) */
declare const PLUGIN_VERSION: string
/** o host/host.jsx inteiro, sem acentos crus */
declare const HOST_CODE: string
declare module '*.css'
declare module '*?raw' {
  const text: string
  export default text
}
