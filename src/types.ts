export interface TreeNode {
  name: string
  path: string
  type: 'file' | 'dir'
  mtime?: number
  children?: TreeNode[]
}

export interface VaultInfo { path: string; name: string; lastOpened?: number }

export interface SearchMatch { line: number; text: string; col: number; len: number }
export interface SearchResult { path: string; nameHit: boolean; matches: SearchMatch[] }

export type TagIndex = Record<string, string[]> // 标签 -> 文件（vault 相对路径）
export interface InboxItem { path: string; mtime: number; preview: string }

export interface GitStatus {
  isRepo: boolean
  branch?: string
  tracking?: string | null
  ahead?: number
  behind?: number
  conflicted?: string[]
  files?: { path: string; index: string; working: string }[]
  remote?: { name: string; url: string } | null
}
export interface GitCommit { hash: string; date: string; message: string; author: string }

export type ViewMode = 'edit' | 'preview' | 'split'

export interface Settings {
  language: 'zh' | 'en'
  theme: string
  customCss: string
  uiFont: string
  textFont: string
  monoFont: string
  uiFontSize: number
  fontSize: number
  lineHeight: number
  readableWidth: number // 0 = 不限制
  defaultMode: ViewMode
  autosave: boolean
  showLineNumbers: boolean
  showToolbar: boolean
  wordWrap: boolean
  showMenuBar: boolean
  vimMode?: boolean
  dailyFolder: string
  dailyFormat: string
  dailyTemplate: string
  inboxFolder: string
  captureShortcut: string // Electron accelerator，空 = 关闭
  newNoteFolder: string
  attachmentFolder: string
  gitAutoSyncMinutes: number
  gitPullOnOpen: boolean
  gitCommitMessage: string
  sidebarWidth: number
  enabledPlugins: string[] // 已启用的插件 id
}

export interface MenuItem { id?: string; label?: string; enabled?: boolean; checked?: boolean; type?: 'separator' }

export interface Api {
  init(): Promise<{ settings: Partial<Settings>; vaults: VaultInfo[]; vault: string | null; platform: string }>
  saveSettings(s: Settings): Promise<boolean> // false = 全局快捷键注册失败
  getSession(vault: string): Promise<Session | null>
  saveSession(vault: string, s: Session): Promise<void>
  listFonts(): Promise<string[]>
  popupMenu(items: MenuItem[]): Promise<string | null>
  setAppMenu(tpl: import('./lib/commands').MenuTpl[], showBar: boolean): Promise<void>
  onMenuCommand(cb: (id: string) => void): () => void
  openExternal(url: string): Promise<void>
  reveal(rel: string): Promise<void>
  openPath(rel: string): Promise<void>

  pickVault(): Promise<string | null>
  openVault(p: string): Promise<VaultInfo>
  closeVault(): Promise<void>
  forgetVault(p: string): Promise<VaultInfo[]>
  newWindow(p?: string): Promise<void>
  cloneVault(url: string, parent: string): Promise<VaultInfo>

  tree(): Promise<TreeNode[]>
  read(rel: string): Promise<string>
  exists(rel: string): Promise<boolean>
  write(rel: string, content: string): Promise<void>
  writeBinary(rel: string, bytes: Uint8Array): Promise<string>
  create(rel: string, content?: string): Promise<string>
  mkdir(rel: string): Promise<string>
  rename(from: string, to: string): Promise<string>
  trash(rel: string): Promise<void>
  search(q: string, opts?: { matchCase?: boolean; regex?: boolean }): Promise<SearchResult[]>
  tags(): Promise<TagIndex>
  inboxList(folder: string): Promise<InboxItem[]>

  git: {
    status(): Promise<GitStatus>
    init(): Promise<GitStatus>
    setRemote(url: string): Promise<GitStatus>
    commit(msg?: string): Promise<GitStatus>
    pull(): Promise<GitStatus>
    push(): Promise<GitStatus>
    sync(msg?: string): Promise<GitStatus>
    log(file?: string): Promise<GitCommit[]>
    show(hash: string, file: string): Promise<string>
    abortRebase(): Promise<GitStatus>
  }
  plugins: {
    list(): Promise<{ plugins: PluginManifest[]; errors: { id: string; error: string }[] }>
    openDir(): Promise<void>
    pick(kind: 'dir' | 'zip'): Promise<string | null>
    install(src: string, overwrite?: boolean): Promise<PluginInstallResult>
    remove(id: string): Promise<void>
    getData(id: string): Promise<unknown>
    setData(id: string, data: unknown): Promise<void>
  }
  onPluginsChanged(cb: () => void): () => void
  onVaultChanged(cb: (paths: string[]) => void): () => void
  onCapture(cb: () => void): () => void
}

// ---- 插件（manifest 由主进程 electron/plugins.cjs 校验）
export type PluginTitle = string | Partial<Record<'zh' | 'en', string>>
export interface PluginCommandDef { id: string; title: PluginTitle; key?: string; editor: boolean }
export interface PluginMenuDef { menu: 'file' | 'edit' | 'selection' | 'find' | 'view' | 'goto' | 'tools'; submenu?: PluginTitle; items: string[] }
export interface PluginManifest {
  id: string; name: string; version: string; apiVersion: number; main: string
  description: string; author: string
  commands: PluginCommandDef[]; menus: PluginMenuDef[]
  mtime: number
}
export type PluginInstallResult =
  | { conflict: true; id: string; name: string; version: string; installedVersion: string }
  | { conflict: false; manifest: PluginManifest }

// active / active2：左右两侧分屏各自的当前标签；focus：获得焦点的一侧
export interface Session { tabs: { path: string; mode: ViewMode; pane?: number }[]; active: string | null; active2?: string | null; focus?: number; sidebar?: string }

declare global {
  interface Window { api: Api }
}
