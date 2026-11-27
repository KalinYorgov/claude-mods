export type FileStatus = 'reading' | 'read' | 'editing' | 'edited' | 'committed'

export type TouchedFile = { path: string; status: FileStatus; at: number; edits: number }

export type Root = { cwd: string; repo: string }

declare module 'claude-code' {
  interface PluginState {
    'file-tree': {
      files: Shaped<TouchedFile[]>
      root: Root
    }
  }
}
