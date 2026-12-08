// 插件宿主：把 manifest 转成命令/菜单注册进命令表；首次执行命令时才 import 插件代码
// 插件代码通过 dnote://plugin/<id>/<main> 加载，运行在渲染进程（与界面同等权限，无 Node）
import type { EditorView } from '@codemirror/view'
import { EditorSelection } from '@codemirror/state'
import type { PluginManifest, PluginTitle, TreeNode } from '../types'
import { getLang } from './i18n'
import { setPluginCommands, isBuiltinKey, type Command, type CmdCtx, type MenuContrib } from './commands'
import { toast, prompt as askText, confirm as askConfirm } from '../components/Dialog'
import { version as APP_VERSION } from '../../package.json'

export const PLUGIN_API_VERSION = 1
export { APP_VERSION }

export const titleOf = (x: PluginTitle) =>
  typeof x === 'string' ? x : x[getLang()] ?? x.en ?? x.zh ?? Object.values(x)[0] ?? ''
export const pluginCommandId = (pluginId: string, cmdId: string) => `plugin:${pluginId}.${cmdId}`

// ---- 暴露给插件的 API 类型（文档见 docs/plugins.md，改动需同步）
export interface PluginEditor {
  getText(): string
  setText(text: string): void
  getSelection(): string
  getSelections(): string[]
  /** 光标位置（主选区的 head），line 从 0 开始 */
  getCursor(): { line: number; ch: number }
  replaceSelection(text: string): void
  insert(text: string): void
  /** 对每个选区做变换；空选区原样保留 */
  transformSelections(fn: (text: string) => string): void
  /** 有选区时变换选区，否则变换整个文档 */
  transformSelectionOrDoc(fn: (text: string) => string): void
}
export interface PluginCtx {
  /** 当前 Markdown 编辑器；没有可编辑的标签时为 null */
  editor: PluginEditor | null
  /** 当前标签文件（vault 相对路径） */
  file: { path: string; name: string } | null
}
type Handler = (ctx: PluginCtx) => unknown
export interface PluginApi {
  readonly apiVersion: number
  readonly version: string
  readonly language: string
  readonly manifest: PluginManifest
  command(id: string, run: Handler): void
  notice(msg: string, type?: 'info' | 'error'): void
  prompt(title: string, value?: string, placeholder?: string): Promise<string | null>
  confirm(title: string, message: string): Promise<boolean>
  vault: {
    read(path: string): Promise<string>
    write(path: string, text: string): Promise<void>
    exists(path: string): Promise<boolean>
    create(path: string, text?: string): Promise<string>
    list(): Promise<string[]>
  }
  settings: {
    get<T = unknown>(): Promise<T | null>
    set(data: unknown): Promise<void>
  }
}

interface Loaded {
  manifest: PluginManifest
  key: string
  mod?: Promise<void>
  handlers: Map<string, Handler>
}
const loaded = new Map<string, Loaded>()
let bust = 0

function makeEditor(view: EditorView): PluginEditor {
  const st = () => view.state
  const transform = (fn: (text: string) => string, wholeIfEmpty: boolean) => {
    const s = st()
    if (wholeIfEmpty && s.selection.ranges.every((r) => r.empty)) {
      const text = fn(s.doc.toString())
      view.dispatch({ changes: { from: 0, to: s.doc.length, insert: text }, scrollIntoView: true })
      return
    }
    // 先全部计算，任何一个抛错都不修改文档
    const out = s.selection.ranges.map((r) => (r.empty ? null : fn(s.sliceDoc(r.from, r.to))))
    let i = 0
    view.dispatch(s.changeByRange((r) => {
      const text = out[i++]
      if (text == null) return { range: r }
      return { changes: { from: r.from, to: r.to, insert: text }, range: EditorSelection.range(r.from, r.from + text.length) }
    }), { scrollIntoView: true })
  }
  return {
    getText: () => st().doc.toString(),
    setText: (text) => view.dispatch({ changes: { from: 0, to: st().doc.length, insert: text } }),
    getSelection: () => { const r = st().selection.main; return st().sliceDoc(r.from, r.to) },
    getSelections: () => st().selection.ranges.map((r) => st().sliceDoc(r.from, r.to)),
    getCursor: () => {
      const head = st().selection.main.head
      const line = st().doc.lineAt(head)
      return { line: line.number - 1, ch: head - line.from }
    },
    replaceSelection: (text) => view.dispatch(st().replaceSelection(text), { scrollIntoView: true }),
    insert: (text) => view.dispatch(st().replaceSelection(text), { scrollIntoView: true }),
    transformSelections: (fn) => transform(fn, false),
    transformSelectionOrDoc: (fn) => transform(fn, true),
  }
}

function flatten(nodes: TreeNode[], out: string[] = []) {
  for (const n of nodes) {
    if (n.type === 'file') out.push(n.path)
    else if (n.children) flatten(n.children, out)
  }
  return out
}

function makeApi(p: Loaded): PluginApi {
  const declared = new Set(p.manifest.commands.map((c) => c.id))
  const id = p.manifest.id
  return {
    apiVersion: PLUGIN_API_VERSION,
    version: APP_VERSION,
    get language() { return getLang() },
    manifest: p.manifest,
    command(cmd, run) {
      if (!declared.has(cmd)) throw new Error(`command "${cmd}" is not declared in manifest.json`)
      if (typeof run !== 'function') throw new Error(`command "${cmd}": handler must be a function`)
      p.handlers.set(cmd, run)
    },
    notice: (msg, type = 'info') => toast(`[${p.manifest.name}] ${msg}`, type),
    prompt: (title, value, placeholder) => askText(title, value, placeholder),
    confirm: (title, message) => askConfirm(title, message),
    vault: {
      read: (path) => window.api.read(path),
      write: (path, text) => window.api.write(path, text),
      exists: (path) => window.api.exists(path),
      create: (path, text) => window.api.create(path, text),
      list: async () => flatten(await window.api.tree()),
    },
    settings: {
      get: async <T,>() => (await window.api.plugins.getData(id)) as T | null,
      set: (data) => window.api.plugins.setData(id, data),
    },
  }
}

function activate(p: Loaded) {
  if (!p.mod) {
    const { id, main } = p.manifest
    const url = `dnote://plugin/${id}/${main.split('/').map(encodeURIComponent).join('/')}?v=${p.key}`
    p.mod = import(/* @vite-ignore */ url).then(async (mod: { activate?: (api: PluginApi) => unknown }) => {
      if (typeof mod.activate !== 'function') throw new Error(`${main} must export function activate(dnote)`)
      await mod.activate(makeApi(p))
    })
    p.mod.catch(() => { p.mod = undefined; p.handlers.clear() }) // 失败后允许下次重试
  }
  return p.mod
}

async function runPlugin(pluginId: string, cmdId: string, ctx: CmdCtx) {
  const p = loaded.get(pluginId)
  if (!p) return
  try {
    await activate(p)
    const h = p.handlers.get(cmdId)
    if (!h) throw new Error(`command "${cmdId}" was declared but never registered via dnote.command()`)
    const view = ctx.hasEditor ? await new Promise<EditorView>((res) => ctx.actions.withEditor(res)) : null
    const name = ctx.filePath?.split('/').pop() ?? ''
    await h({ editor: view && makeEditor(view), file: ctx.filePath ? { path: ctx.filePath, name } : null })
  } catch (e) {
    console.error(`[plugin ${pluginId}]`, e)
    toast(`[${p.manifest.name}] ${e instanceof Error ? e.message : String(e)}`, 'error')
  }
}

/** 根据已安装 manifest 和启用列表重建插件命令/菜单；未改动的插件保留已加载的模块 */
export function loadPlugins(manifests: PluginManifest[], enabled: string[]) {
  const on = new Set(enabled)
  const next = new Map<string, Loaded>()
  for (const m of manifests) {
    if (!on.has(m.id)) continue
    const key = `${m.mtime}-${bust}`
    const old = loaded.get(m.id)
    next.set(m.id, old && old.key === key ? { ...old, manifest: m } : { manifest: m, key, handlers: new Map() })
  }
  loaded.clear()
  next.forEach((v, k) => loaded.set(k, v))

  const cmds: Command[] = []
  const menus: MenuContrib[] = []
  for (const { manifest: m } of next.values()) {
    for (const c of m.commands) {
      cmds.push({
        id: pluginCommandId(m.id, c.id),
        label: () => titleOf(c.title),
        key: c.key,
        keyDisabled: !!c.key && isBuiltinKey(c.key),
        enabled: (x) => x.hasVault && (!c.editor || x.hasEditor),
        run: (x) => { void runPlugin(m.id, c.id, x) },
      })
    }
    for (const mm of m.menus) {
      menus.push({
        menu: mm.menu,
        ...(mm.submenu && { submenu: () => titleOf(mm.submenu!) }),
        items: mm.items.map((it) => (it === '-' ? '-' : pluginCommandId(m.id, it))),
      })
    }
  }
  setPluginCommands(cmds, menus)
}

/** “重新加载插件”：丢弃已加载模块，下次执行时重新 import */
export function bumpPlugins() { bust++ }
