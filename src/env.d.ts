/// <reference types="vite/client" />

declare module 'splitpanes' {
  import type { DefineComponent } from 'vue'
  export const Splitpanes: DefineComponent<any, any, any>
  export const Pane: DefineComponent<any, any, any>
}

// Emception modules served from public/emception/ via Vite middleware
declare module '/emception/FileSystem.mjs' {
  const FileSystem: any
  export default FileSystem
}
declare module '/emception/LlvmBoxProcess.mjs' {
  const LlvmBoxProcess: any
  export default LlvmBoxProcess
}
declare module '/emception/BinaryenBoxProcess.mjs' {
  const BinaryenBoxProcess: any
  export default BinaryenBoxProcess
}
