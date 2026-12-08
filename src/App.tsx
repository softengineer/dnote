import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Files, Search, CalendarDays, GitBranch, Settings as SettingsIcon, ArrowUpDown, PanelLeft, ChevronsUpDown, ChevronsLeft, ChevronsRight, Tags, Inbox } from 'lucide-react'
import type { GitStatus, PluginManifest, Settings, TagIndex, TreeNode, VaultInfo, ViewMode } from './types'
import { DEFAULT_SETTINGS, applySettings, localizeDefaults, renderTemplate } from './lib/settings'
import { formatDate } from './lib/date'
import { basename, dirname, fileUrl, isImage, isMarkdown, join, relative, sanitizeName, stem } from './lib/paths'
import { wordCount } from './lib/markdown'
import FormatToolbar from './components/FormatToolbar'
import type { EditorView } from '@codemirror/view'
import Editor, { type CursorInfo } from './components/Editor'
import Preview from './components/Preview'
import FileTree from './components/FileTree'
import SearchPanel from './components/SearchPanel'
import CalendarPanel from './components/CalendarPanel'
import GitPanel from './components/GitPanel'
import TagPanel from './components/TagPanel'
import InboxPanel from './components/InboxPanel'
import { addTags } from './lib/tags'
import TabBar from './components/TabBar'
import QuickSwitcher from './components/QuickSwitcher'
import CommandPalette, { type PaletteItem } from './components/CommandPalette'
import { allCommands, buildMenuTemplate, isEnabled, keyLabel, matchKey, paletteLabel, pluginCommands, registryVersion, runCommand, type AppActions, type CmdCtx } from './lib/commands'
import { bumpPlugins, loadPlugins } from './lib/plugins'
import { listHeadings } from './lib/editorCommands'
import SettingsModal from './components/SettingsModal'
import Welcome from './components/Welcome'
import { DialogHost, ToastHost, confirm, prompt, toast } from './components/Dialog'
import { setLang, t } from './lib/i18n'
const tr = t

type SideView = 'files' | 'search' | 'calendar' | 'tags' | 'inbox' | 'git'
interface Tab {
  id: string
  path: string
  kind: 'md' | 'image' | 'history'
  content: string
  saved: string
  version: number
  mode: ViewMode
  jump?: { line: number; nonce: number }
  syncLine?: number
  title?: string
  pane?: number // 所在分屏分组：0 左（默认）/ 1 右
}

const paneOf = (t: { pane?: number }) => t.pane ?? 0
// 左侧分组空了时，把右侧标签并回左侧（不出现只有右侧的分屏）
const normPanes = (ts: Tab[]) => (ts.length && !ts.some((t) => paneOf(t) === 0) ? ts.map((t) => ({ ...t, pane: 0 })) : ts)

let tabSeq = 0
const newId = () => 't' + ++tabSeq
const errMsg = (e: unknown) => String((e as Error)?.message ?? e)

function flatten(nodes: TreeNode[], out: { path: string; mtime: number }[] = []) {
  for (const n of nodes) {
    if (n.type === 'dir') flatten(n.children ?? [], out)
    else out.push({ path: n.path, mtime: n.mtime ?? 0 })
  }
  return out
}

export default function App() {
  const [ready, setReady] = useState(false)
  const [settings, setSettings] = useState<Settings>(DEFAULT_SETTINGS)
  setLang(settings.language) // 渲染前同步切换语言，保证本次渲染即使用新语言
  const [vaults, setVaults] = useState<VaultInfo[]>([])
  const [vault, setVault] = useState<VaultInfo | null>(null)
  const [tree, setTree] = useState<TreeNode[]>([])
  const [tabs, setTabs] = useState<Tab[]>([])
  // 分屏：标签按 pane 分成左右两组，每组有自己的当前标签；focusPane 为获得焦点的一组
  const [paneActive, setPaneActive] = useState<(string | null)[]>([null, null])
  const [focusPane, setFocusPane] = useState(0)
  const [splitRatio, setSplitRatio] = useState(0.5)
  const focusRef = useRef(0)
  const groupsRef = useRef<HTMLDivElement>(null)
  const [side, setSide] = useState<SideView>('files')
  const [sideHidden, setSideHidden] = useState(false)
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [git, setGit] = useState<GitStatus | null>(null)
  const [gitBusy, setGitBusy] = useState<string | null>(null)
  const [showSettings, setShowSettings] = useState(false)
  const [showSwitcher, setShowSwitcher] = useState(false)
  const [palette, setPalette] = useState<{ placeholder: string; items: PaletteItem[]; onPick: (id: string) => void } | null>(null)
  const [searchNonce, setSearchNonce] = useState(0)
  const [tagIndex, setTagIndex] = useState<TagIndex>({})
  const [tagFocus, setTagFocus] = useState<{ tag: string; nonce: number } | null>(null)
  const [vaultNonce, setVaultNonce] = useState(0) // vault 内文件变化计数，供草稿面板刷新

  const [editorViews, setEditorViews] = useState<Record<string, EditorView>>({})
  const [cursors, setCursors] = useState<Record<string, CursorInfo>>({})
  const tabsRef = useRef(tabs)
  tabsRef.current = tabs
  const isSplit = tabs.some((t) => paneOf(t) === 1)
  const paneTabs = [0, 1].map((p) => tabs.filter((t) => paneOf(t) === p))
  // 记录的当前标签已不在该组时（关闭/移动），退回该组最后一个标签
  const actives = paneTabs.map((pt, p) => pt.find((t) => t.id === paneActive[p])?.id ?? pt.at(-1)?.id ?? null)
  const focus = isSplit ? focusPane : 0
  const activeId = actives[focus]
  focusRef.current = focus
  const focusPaneAt = (p: number) => { focusRef.current = p; setFocusPane(p) }
  // 激活标签：所在分组的当前标签 + 焦点移到该组（尚未进入 tabs 的新标签属于焦点组）
  function setActiveId(id: string | null) {
    if (id == null) return
    const tab = tabsRef.current.find((t) => t.id === id)
    const p = tab ? paneOf(tab) : focusRef.current
    setPaneActive((a) => { const n = [...a]; n[p] = id; return n })
    focusPaneAt(p)
  }
  const activeRef = useRef(activeId)
  activeRef.current = activeId
  const [pluginList, setPluginList] = useState<{ plugins: PluginManifest[]; errors: { id: string; error: string }[] }>({ plugins: [], errors: [] })
  const [regVer, setRegVer] = useState(0)
  const settingsRef = useRef(settings)
  settingsRef.current = settings
  const saveTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>())
  const closedStack = useRef<string[]>([])
  const gitBusyRef = useRef<string | null>(null)
  const warnedKey = useRef<string | null>(null)

  const active = tabs.find((t) => t.id === activeId) ?? null

  // 当前文档变化时（打开/切换标签/恢复会话），展开文件树到该文件
  const activePath = active?.kind === 'history' ? null : active?.path ?? null
  useEffect(() => {
    if (!activePath) return
    const parts = dirname(activePath).split('/').filter(Boolean)
    if (!parts.length) return
    setExpanded((s) => {
      const dirs = parts.map((_, i) => parts.slice(0, i + 1).join('/'))
      if (dirs.every((d) => s.has(d))) return s
      const n = new Set(s); dirs.forEach((d) => n.add(d)); return n
    })
  }, [activePath])

  // ------------------------------------------------------------ 初始化 & 设置
  useEffect(() => {
    window.api.init().then(async (r) => {
      const s = localizeDefaults({ ...DEFAULT_SETTINGS, ...r.settings })
      setSettings(s)
      applySettings(s)
      setVaults(r.vaults)
      if (r.vault) await openVault(r.vault)
      setReady(true)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // ------------------------------------------------------------ 插件
  const refreshPlugins = () => window.api.plugins.list().then(setPluginList).catch((e) => toast(String(e.message ?? e), 'error'))
  useEffect(() => {
    refreshPlugins()
    return window.api.onPluginsChanged(() => refreshPlugins())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const enabledSig = settings.enabledPlugins.join('|')
  useEffect(() => {
    loadPlugins(pluginList.plugins, settingsRef.current.enabledPlugins)
    setRegVer(registryVersion())
  }, [pluginList, enabledSig])
  const reloadPlugins = async () => { bumpPlugins(); await refreshPlugins(); toast(tr('pluginReloaded')) }

  useEffect(() => {
    applySettings(settings)
    if (!ready) return
    const t = setTimeout(async () => {
      const ok = await window.api.saveSettings(settings)
      // 全局快捷键注册失败（被占用或格式无效）时提示一次
      if (!ok && warnedKey.current !== settings.captureShortcut) toast(tr('captureShortcutFailed', { key: settings.captureShortcut }), 'error')
      warnedKey.current = ok ? null : settings.captureShortcut
    }, 300)
    return () => clearTimeout(t)
  }, [settings, ready])

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: dark)')
    const h = () => applySettings(settingsRef.current)
    mq.addEventListener('change', h)
    return () => mq.removeEventListener('change', h)
  }, [])

  // ------------------------------------------------------------ 文件索引
  const files = useMemo(() => flatten(tree), [tree])
  const mdFiles = useMemo(() => files.filter((f) => isMarkdown(f.path)), [files])
  const linkIndex = useMemo(() => {
    const byStem = new Map<string, string>()
    const byName = new Map<string, string>()
    const byPath = new Map<string, string>()
    for (const f of files) {
      byName.set(basename(f.path).toLowerCase(), f.path)
      byPath.set(f.path.toLowerCase(), f.path)
      if (isMarkdown(f.path)) {
        byPath.set(f.path.replace(/\.(md|markdown)$/i, '').toLowerCase(), f.path)
        if (!byStem.has(stem(f.path).toLowerCase())) byStem.set(stem(f.path).toLowerCase(), f.path)
      }
    }
    return { byStem, byName, byPath }
  }, [files])
  const linkIndexRef = useRef(linkIndex)
  linkIndexRef.current = linkIndex

  const resolveLink = useCallback((target: string): string | null => {
    const t = target.trim().replace(/^\//, '').toLowerCase()
    const { byStem, byName, byPath } = linkIndexRef.current
    return byPath.get(t) ?? byName.get(t) ?? byStem.get(t) ?? null
  }, [])

  const noteNamesRef = useRef<string[]>([])
  noteNamesRef.current = useMemo(() => {
    const counts = new Map<string, number>()
    for (const f of mdFiles) counts.set(stem(f.path), (counts.get(stem(f.path)) ?? 0) + 1)
    return mdFiles.map((f) => (counts.get(stem(f.path))! > 1 ? f.path.replace(/\.md$/i, '') : stem(f.path)))
  }, [mdFiles])
  const getNoteNames = useCallback(() => noteNamesRef.current, [])

  const refreshTree = useCallback(async () => {
    try { setTree(await window.api.tree()) } catch (e) { toast(errMsg(e), 'error') }
  }, [])

  const refreshTags = useCallback(async () => {
    try { setTagIndex(await window.api.tags()) } catch { /* 忽略 */ }
  }, [])
  const tagsRef = useRef<string[]>([])
  tagsRef.current = useMemo(() => Object.keys(tagIndex).sort((a, b) => a.localeCompare(b, 'zh-CN')), [tagIndex])
  const getTags = useCallback(() => tagsRef.current, [])

  const refreshGit = useCallback(async () => {
    try { setGit(await window.api.git.status()) } catch { setGit({ isRepo: false }) }
  }, [])

  // ------------------------------------------------------------ vault
  async function openVault(p: string) {
    try {
      await flushAll()
      const v = await window.api.openVault(p)
      setVault(v)
      setTabs([])
      setPaneActive([null, null])
      focusPaneAt(0)
      setVaults((vs) => [v, ...vs.filter((x) => x.path !== v.path)])
      setTree(await window.api.tree())
      refreshTags()
      const st = await window.api.git.status().catch(() => ({ isRepo: false }) as GitStatus)
      setGit(st)
      const sess = await window.api.getSession(v.path)
      if (sess) {
        if (sess.sidebar) setSide(sess.sidebar as SideView)
        const restored: Tab[] = []
        for (const t of sess.tabs) {
          const tab = await loadTab(t.path, t.mode).catch(() => null)
          if (tab) restored.push({ ...tab, pane: t.pane === 1 ? 1 : 0 })
        }
        const norm = normPanes(restored)
        setTabs(norm)
        const pick = (p: number, path?: string | null) => norm.find((t) => paneOf(t) === p && t.path === path)?.id ?? null
        setPaneActive([pick(0, sess.active), pick(1, sess.active2)])
        focusPaneAt(sess.focus === 1 ? 1 : 0)
      }
      if (st.isRepo && st.remote && settingsRef.current.gitPullOnOpen) runGit('pull', undefined, true)
    } catch (e) {
      toast(errMsg(e), 'error')
    }
  }

  async function closeVault() {
    await flushAll()
    await window.api.closeVault()
    setVault(null)
    setTabs([])
    setTree([])
    setGit(null)
  }

  // 会话保存
  useEffect(() => {
    if (!vault) return
    const t = setTimeout(() => {
      window.api.saveSession(vault.path, {
        tabs: tabs.filter((x) => x.kind !== 'history').map((x) => ({ path: x.path, mode: x.mode, ...(paneOf(x) === 1 ? { pane: 1 } : {}) })),
        active: tabs.find((x) => x.id === actives[0])?.path ?? null,
        active2: tabs.find((x) => x.id === actives[1])?.path ?? null,
        focus,
        sidebar: side,
      })
    }, 500)
    return () => clearTimeout(t)
  }, [tabs, actives[0], actives[1], focus, side, vault])

  // 外部文件变化
  useEffect(() => {
    if (!vault) return
    let gitTimer: ReturnType<typeof setTimeout>
    let tagTimer: ReturnType<typeof setTimeout>
    return window.api.onVaultChanged(async (paths) => {
      refreshTree()
      setVaultNonce((n) => n + 1)
      clearTimeout(gitTimer)
      gitTimer = setTimeout(refreshGit, 800)
      clearTimeout(tagTimer)
      tagTimer = setTimeout(refreshTags, 500)
      const changed = new Set(paths)
      for (const tab of tabsRef.current) {
        if (tab.kind !== 'md' || !changed.has(tab.path)) continue
        let text: string
        try { text = await window.api.read(tab.path) } catch { continue }
        if (text === tab.saved) continue
        if (tab.content !== tab.saved) { toast(t('externalConflict', { name: basename(tab.path) }), 'error'); continue }
        setTabs((ts) => ts.map((t) => (t.id === tab.id ? { ...t, content: text, saved: text, version: t.version + 1 } : t)))
      }
    })
  }, [vault, refreshTree, refreshGit, refreshTags])

  // ------------------------------------------------------------ 标签页
  async function loadTab(path: string, mode?: ViewMode): Promise<Tab> {
    const pane = focusRef.current
    if (isImage(path)) return { id: newId(), path, kind: 'image', content: '', saved: '', version: 0, mode: 'preview', pane }
    const text = await window.api.read(path)
    return { id: newId(), path, kind: 'md', content: text, saved: text, version: 0, mode: mode ?? settingsRef.current.defaultMode, pane }
  }

  const updateTab = (id: string, patch: Partial<Tab> | ((t: Tab) => Partial<Tab>)) =>
    setTabs((ts) => ts.map((t) => (t.id === id ? { ...t, ...(typeof patch === 'function' ? patch(t) : patch) } : t)))

  async function saveTab(id: string) {
    clearTimeout(saveTimers.current.get(id))
    saveTimers.current.delete(id)
    const tab = tabsRef.current.find((t) => t.id === id)
    if (!tab || tab.kind !== 'md' || tab.content === tab.saved) return
    const content = tab.content
    try {
      await window.api.write(tab.path, content)
      // 同一文件可能在两侧分屏各有一个标签
      setTabs((ts) => ts.map((t) => (t.id === id || (t.kind === 'md' && t.path === tab.path) ? { ...t, saved: content } : t)))
    } catch (e) {
      toast(t('saveFailed', { err: errMsg(e) }), 'error')
    }
  }

  async function flushAll() {
    await Promise.all(tabsRef.current.filter((t) => t.content !== t.saved).map((t) => saveTab(t.id)))
  }

  const onEdit = (id: string, text: string) => {
    const path = tabsRef.current.find((t) => t.id === id)?.path
    // 同一文件在两侧分屏同时打开时，内容同步到所有对应标签（编辑器按差异更新）
    setTabs((ts) => ts.map((t) => (t.id === id || (t.kind === 'md' && t.path === path) ? { ...t, content: text } : t)))
    if (!settingsRef.current.autosave) return
    clearTimeout(saveTimers.current.get(id))
    saveTimers.current.set(id, setTimeout(() => saveTab(id), 1000))
  }

  async function openFile(path: string, opts: { newTab?: boolean; line?: number; mode?: ViewMode } = {}) {
    if (!isMarkdown(path) && !isImage(path)) return void window.api.openPath(path)
    const cand = tabsRef.current.filter((t) => t.path === path && t.kind !== 'history')
    const existing = cand.find((t) => paneOf(t) === focusRef.current) ?? cand[0]
    if (existing) {
      setActiveId(existing.id)
      if (opts.line) updateTab(existing.id, (t) => ({ jump: { line: opts.line!, nonce: Date.now() }, mode: t.mode === 'preview' ? 'edit' : t.mode }))
      return
    }
    let tab: Tab
    // 沿用当前标签的查看/编辑模式
    const curMd = tabsRef.current.find((t) => t.id === activeRef.current && t.kind === 'md')
    try { tab = await loadTab(path, opts.mode ?? curMd?.mode) } catch (e) { return toast(t('openFailed', { err: errMsg(e) }), 'error') }
    if (opts.line) { tab.jump = { line: opts.line, nonce: Date.now() }; if (tab.mode === 'preview') tab.mode = 'edit' }
    const cur = tabsRef.current.find((t) => t.id === activeRef.current)
    if (!opts.newTab && cur) {
      await saveTab(cur.id)
      setTabs((ts) => ts.map((t) => (t.id === cur.id ? tab : t)))
    } else {
      setTabs((ts) => {
        const i = ts.findIndex((t) => t.id === activeRef.current)
        const next = [...ts]
        next.splice(i + 1, 0, tab)
        return next
      })
    }
    setActiveId(tab.id)
  }

  async function closeTab(id: string) {
    const ts = tabsRef.current
    const i = ts.findIndex((t) => t.id === id)
    if (i < 0) return
    await saveTab(id)
    if (ts[i].kind !== 'history') closedStack.current.push(ts[i].path)
    const next = normPanes(ts.filter((t) => t.id !== id))
    setTabs(next)
    if (activeRef.current === id) {
      // 在同一分组内选相邻标签；分组空了则焦点回到左侧
      const same = ts.filter((t) => paneOf(t) === paneOf(ts[i]))
      const j = same.indexOf(ts[i])
      const rest = same.filter((t) => t.id !== id)
      const n = rest[Math.min(j, rest.length - 1)]
      if (n) setActiveId(n.id)
      else focusPaneAt(0)
    }
    // 关闭时仍是空白的草稿直接丢弃
    if (ts[i].kind === 'md' && isScratch(ts[i].path) && !ts[i].content.trim() && !next.some((t) => t.path === ts[i].path)) {
      window.api.trash(ts[i].path).then(refreshTree).catch(() => {})
    }
  }

  async function tabContext(id: string) {
    const tab = tabsRef.current.find((t) => t.id === id)!
    const r = await window.api.popupMenu([
      { id: 'close', label: t('close') }, { id: 'others', label: t('closeOthers') }, { id: 'right', label: t('closeRight') }, { id: 'all', label: t('closeAll') },
      { type: 'separator' }, { id: 'split', label: t('splitEditor') }, { id: 'move', label: t('moveToOtherSide') },
      { type: 'separator' }, { id: 'reveal', label: t('revealInFolder') }, { id: 'copy', label: t('copyPath') },
    ])
    const ts = tabsRef.current
    // 关闭操作只作用于该标签所在的分组
    const keep = (pred: (t: Tab, i: number) => boolean) => {
      const p = paneOf(tab)
      const ok = (x: Tab, i: number) => paneOf(x) !== p || pred(x, i)
      ts.forEach((x, i) => { if (!ok(x, i)) saveTab(x.id) })
      setTabs(normPanes(ts.filter(ok)))
    }
    const idx = ts.findIndex((t) => t.id === id)
    if (r === 'close') closeTab(id)
    else if (r === 'others') { keep((t) => t.id === id); setActiveId(id) }
    else if (r === 'right') keep((_t, i) => i <= idx)
    else if (r === 'all') keep(() => false)
    else if (r === 'split') splitTab(id)
    else if (r === 'move') moveToOtherSide(id)
    else if (r === 'reveal') window.api.reveal(tab.path)
    else if (r === 'copy') navigator.clipboard.writeText(tab.path)
  }

  // 分屏：在另一侧打开该标签（同一文件的两个标签内容实时同步，可分别查看/编辑）
  function splitTab(id?: string) {
    const ts = tabsRef.current
    const tab = ts.find((t) => t.id === (id ?? activeRef.current))
    if (!tab) return
    const to = 1 - paneOf(tab)
    const ex = ts.find((t) => paneOf(t) === to && t.path === tab.path && t.kind === tab.kind && t.title === tab.title)
    if (ex) return setActiveId(ex.id)
    const copy: Tab = { ...tab, id: newId(), pane: to, jump: undefined, syncLine: undefined }
    setTabs((xs) => [...xs, copy])
    setPaneActive((a) => { const n = [...a]; n[to] = copy.id; return n })
    focusPaneAt(to)
  }

  function moveToOtherSide(id: string) {
    const tab = tabsRef.current.find((t) => t.id === id)
    if (!tab) return
    const to = 1 - paneOf(tab)
    setTabs((ts) => normPanes(ts.map((t) => (t.id === id ? { ...t, pane: to } : t))))
    setPaneActive((a) => { const n = [...a]; n[to] = id; return n })
    focusPaneAt(to)
  }

  function reorderIn(p: number, a: number, b: number) {
    setTabs((ts) => {
      const ids = ts.filter((t) => paneOf(t) === p).map((t) => t.id)
      const ia = ts.findIndex((t) => t.id === ids[a]), ib = ts.findIndex((t) => t.id === ids[b])
      const n = [...ts]; const [x] = n.splice(ia, 1); n.splice(ib, 0, x); return n
    })
  }

  // 拖动两侧分屏之间的分隔条
  function startSplitResize(e: React.MouseEvent) {
    e.preventDefault()
    const rect = groupsRef.current!.getBoundingClientRect()
    const move = (ev: MouseEvent) => setSplitRatio(Math.min(0.85, Math.max(0.15, (ev.clientX - rect.left) / rect.width)))
    const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); document.body.style.cursor = '' }
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
    document.body.style.cursor = 'col-resize'
  }

  // ------------------------------------------------------------ 新建 / 日记 / 文件操作
  async function createNote(dir?: string, name?: string, content = '') {
    const folder = dir ?? settingsRef.current.newNoteFolder
    const n = name ?? (await prompt(t('newNote'), t('untitled')))
    if (!n) return
    try {
      const rel = await window.api.create(join(folder, sanitizeName(n).replace(/\.md$/i, '') + '.md'), content)
      await refreshTree()
      await openFile(rel, { newTab: true })
    } catch (e) { toast(errMsg(e), 'error') }
  }

  async function createFolder(dir: string) {
    const n = await prompt(t('newFolder'), t('newFolderName'))
    if (!n) return
    try {
      const rel = await window.api.mkdir(join(dir, sanitizeName(n)))
      await refreshTree()
      setExpanded((s) => new Set(s).add(dir).add(rel))
    } catch (e) { toast(errMsg(e), 'error') }
  }

  async function openDaily(d: Date) {
    const s = settingsRef.current
    const rel = join(s.dailyFolder, formatDate(d, s.dailyFormat) + '.md')
    try {
      if (!(await window.api.exists(rel))) {
        await window.api.create(rel, renderTemplate(s.dailyTemplate, { date: d, title: stem(rel) }, formatDate))
        await refreshTree()
      }
      await openFile(rel, { newTab: !tabsRef.current.find((t) => t.id === activeRef.current)?.path.startsWith(s.dailyFolder) })
    } catch (e) { toast(errMsg(e), 'error') }
  }

  function applyRename(from: string, to: string) {
    setTabs((ts) => ts.map((t) => {
      if (t.path === from) return { ...t, path: to }
      if (t.path.startsWith(from + '/')) return { ...t, path: to + t.path.slice(from.length) }
      return t
    }))
  }

  async function rename(node: TreeNode) {
    const isMd = node.type === 'file' && isMarkdown(node.name)
    const n = await prompt(t('rename'), isMd ? stem(node.name) : node.name)
    if (!n) return
    const to = join(dirname(node.path), sanitizeName(n) + (isMd && !/\.md$/i.test(n) ? '.md' : ''))
    await move(node.path, to)
  }

  async function move(from: string, to: string) {
    if (from === to) return
    if (to.startsWith(from + '/')) return toast(t('cannotMoveIntoSelf'), 'error')
    try {
      for (const t of tabsRef.current) if (t.path === from || t.path.startsWith(from + '/')) await saveTab(t.id)
      const final = await window.api.rename(from, to)
      applyRename(from, final)
      await refreshTree()
      return final
    } catch (e) { toast(errMsg(e), 'error') }
  }

  async function remove(node: TreeNode) {
    if (!(await confirm(t('delete'), t('confirmTrash', { path: node.path }), true))) return
    await removePath(node.path)
  }

  /** 去掉父目录也在列表中的子路径，避免重复移动/删除 */
  const topLevel = (paths: string[]) => paths.filter((x) => !paths.some((y) => y !== x && x.startsWith(y + '/')))

  async function moveMany(paths: string[], toDir: string) {
    for (const from of topLevel(paths)) await move(from, join(toDir, basename(from)))
  }

  async function moveManyPrompt(paths: string[]) {
    const r = await prompt(t('moveTo'), (dirname(paths[0]) || '') + '/', t('moveToPlaceholder'))
    if (r == null) return
    await moveMany(paths, r.replace(/^\/+|\/+$/g, ''))
  }

  async function removeMany(paths: string[]) {
    const list = topLevel(paths)
    if (!list.length) return
    const msg = list.length === 1 ? t('confirmTrash', { path: list[0] }) : t('confirmTrashMany', { n: list.length })
    if (!(await confirm(t('delete'), msg, true))) return
    for (const x of list) await removePath(x)
  }

  /** 每个文件各开一个新标签页（目录与非 md/图片文件跳过） */
  async function openMany(paths: string[]) {
    for (const x of paths) if (isMarkdown(x) || isImage(x)) await openFile(x, { newTab: true })
  }

  async function removePath(path: string) {
    try {
      await window.api.trash(path)
      const gone = tabsRef.current.filter((t) => t.path === path || t.path.startsWith(path + '/'))
      if (gone.length) {
        setTabs(normPanes(tabsRef.current.filter((t) => !gone.includes(t))))
      }
      await refreshTree()
    } catch (e) { toast(errMsg(e), 'error') }
  }

  // ------------------------------------------------------------ 草稿
  const isScratch = (p: string) => {
    const f = settingsRef.current.inboxFolder.replace(/^\/+|\/+$/g, '')
    return dirname(p) === f
  }

  async function newScratch() {
    try {
      const rel = await window.api.create(join(settingsRef.current.inboxFolder, formatDate(new Date(), 'YYYY-MM-DD HHmmss') + '.md'), '')
      await refreshTree()
      await openFile(rel, { newTab: true, mode: 'edit', line: 1 })
    } catch (e) { toast(errMsg(e), 'error') }
  }

  /** 草稿转为文章：选位置/标题，可加标签，然后移动过去 */
  async function promoteScratch(path: string) {
    const open = tabsRef.current.find((x) => x.path === path && x.kind === 'md')
    if (open) await saveTab(open.id)
    let text: string
    try { text = await window.api.read(path) } catch (e) { return toast(errMsg(e), 'error') }
    const first = text.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '').split('\n').map((l) => l.replace(/^#+\s*/, '').trim()).find(Boolean)
    const def = join(settingsRef.current.newNoteFolder, sanitizeName((first ?? stem(path)).slice(0, 60)))
    const target = await prompt(t('promoteTitle'), def, t('promotePh'))
    if (!target) return
    const to = target.split('/').map((x) => sanitizeName(x.trim())).filter(Boolean).join('/').replace(/\.md$/i, '') + '.md'
    const tagStr = await prompt(t('promoteTags'), '', t('promoteTagsPh'))
    const tags = (tagStr ?? '').split(/[\s,，]+/).map((x) => x.replace(/^#/, '')).filter(Boolean)
    const final = await move(path, to)
    if (!final) return
    if (tags.length) {
      const next = addTags(text, tags)
      try {
        await window.api.write(final, next)
        setTabs((ts) => ts.map((x) => (x.path === final && x.kind === 'md' ? { ...x, content: next, saved: next, version: x.version + 1 } : x)))
      } catch (e) { toast(errMsg(e), 'error') }
    }
    await openFile(final)
    toast(t('promoted', { path: final }))
  }

  async function treeContext(node: TreeNode | null, selected: string[] = []) {
    if (node && selected.length > 1) {
      const files = selected.filter((x) => isMarkdown(x) || isImage(x))
      const r = await window.api.popupMenu([
        { id: 'open', label: t('openSelected', { n: files.length }), enabled: files.length > 0 },
        { id: 'move', label: t('moveTo') },
        { id: 'copy', label: t('copyPath') },
        { type: 'separator' },
        { id: 'delete', label: t('deleteSelected', { n: selected.length }) },
      ])
      if (r === 'open') openMany(files)
      else if (r === 'move') moveManyPrompt(selected)
      else if (r === 'copy') navigator.clipboard.writeText(selected.join('\n'))
      else if (r === 'delete') removeMany(selected)
      return
    }
    const dir = node ? (node.type === 'dir' ? node.path : dirname(node.path)) : ''
    const items = [
      { id: 'note', label: t('newNote') }, { id: 'folder', label: t('newFolder') },
      ...(node ? [
        { type: 'separator' as const },
        ...(node.type === 'file' ? [{ id: 'newtab', label: t('openInNewTab') }] : []),
        { id: 'rename', label: t('rename') }, { id: 'move', label: t('moveTo') }, { id: 'copy', label: t('copyPath') },
        { id: 'reveal', label: t('revealInFolder') }, { type: 'separator' as const }, { id: 'delete', label: t('delete') },
      ] : []),
    ]
    const r = await window.api.popupMenu(items)
    if (r === 'note') createNote(dir)
    else if (r === 'folder') createFolder(dir)
    else if (!node) return
    else if (r === 'newtab') openFile(node.path, { newTab: true })
    else if (r === 'rename') rename(node)
    else if (r === 'move') moveManyPrompt([node.path])
    else if (r === 'copy') navigator.clipboard.writeText(node.path)
    else if (r === 'reveal') window.api.reveal(node.path)
    else if (r === 'delete') remove(node)
  }

  // ------------------------------------------------------------ 编辑器辅助
  async function pasteFiles(tab: Tab, list: File[]) {
    const out: string[] = []
    for (const f of list) {
      const extn = (f.name.match(/\.([a-z0-9]+)$/i)?.[1] ?? f.type.split('/')[1] ?? 'bin').toLowerCase()
      const name = f.name && !/^image\.\w+$/.test(f.name) ? sanitizeName(f.name) : `Pasted image ${formatDate(new Date(), 'YYYYMMDDHHmmss')}.${extn}`
      try {
        const rel = await window.api.writeBinary(join(settingsRef.current.attachmentFolder, name), new Uint8Array(await f.arrayBuffer()))
        const link = relative(dirname(tab.path), rel).split('/').map(encodeURIComponent).join('/')
        out.push(f.type.startsWith('image/') || isImage(rel) ? `![](${link})` : `[${basename(rel)}](${link})`)
      } catch (e) { toast(errMsg(e), 'error') }
    }
    refreshTree()
    return out.length ? out.join('\n') : null
  }

  function toggleTask(tab: Tab, line: number, checked: boolean, idx = 0) {
    const lines = tab.content.split('\n')
    if (line < 0 || line >= lines.length) return
    // idx：该行第几个位于行首/单元格开头的任务标记（表格一行里可能有多个）
    const mark = checked ? '[x]' : '[ ]'
    let n = 0, hit = false
    const next = lines[line].replace(/(^|\|)(\s*(?:(?:[-*+]|\d+[.)])\s+)?)\[[ xX]\]/g, (m, a, b) => {
      if (n++ !== idx) return m
      hit = true
      return a + b + mark
    })
    lines[line] = hit ? next : lines[line].replace(/\[( |x|X)\]/, mark)
    const text = lines.join('\n')
    setTabs((ts) => ts.map((t) => (t.id === tab.id || (t.kind === 'md' && t.path === tab.path) ? { ...t, content: text, version: t.version + 1 } : t)))
    clearTimeout(saveTimers.current.get(tab.id))
    saveTimers.current.set(tab.id, setTimeout(() => saveTab(tab.id), 300))
  }

  async function openLink(tab: Tab, target: string, o: { wiki: boolean; newTab: boolean }) {
    if (o.wiki) {
      const rel = resolveLink(target) ?? resolveLink(target + '.md')
      if (rel) return openFile(rel, { newTab: o.newTab })
      if (await confirm(t('noteNotExist'), t('createNoteConfirm', { name: target }))) {
        try {
          const created = await window.api.create(join(settingsRef.current.newNoteFolder, sanitizeName(target) + '.md'), '')
          await refreshTree()
          openFile(created, { newTab: o.newTab })
        } catch (e) { toast(errMsg(e), 'error') }
      }
      return
    }
    const rel = target.replace(/^\//, '')
    const candidate = (await window.api.exists(rel)) ? rel : (await window.api.exists(rel + '.md')) ? rel + '.md' : null
    if (candidate) openFile(candidate, { newTab: o.newTab })
    else toast(t('fileNotFound', { name: target }), 'error')
    void tab
  }

  async function showVersion(hash: string, path: string) {
    try {
      const text = await window.api.git.show(hash, path)
      const tab: Tab = { id: newId(), path, kind: 'history', content: text, saved: text, version: 0, mode: 'preview', title: `${basename(path)} @ ${hash.slice(0, 7)}`, pane: focusRef.current }
      setTabs((ts) => [...ts, tab])
      setActiveId(tab.id)
    } catch (e) { toast(errMsg(e), 'error') }
  }

  // ------------------------------------------------------------ Git
  const runGit = useCallback(async (op: 'sync' | 'pull' | 'push' | 'commit' | 'init' | 'refresh', msg?: string, quiet = false) => {
    if (gitBusyRef.current) return
    const opName = t(`gitOp_${op}`)
    gitBusyRef.current = opName
    setGitBusy(opName)
    try {
      if (op === 'sync' || op === 'commit' || op === 'push') await flushAll()
      const message = msg?.trim() || renderTemplate(settingsRef.current.gitCommitMessage, {}, formatDate)
      const g = window.api.git
      const st = op === 'refresh' ? await g.status() : op === 'init' ? await g.init() : op === 'commit' ? await g.commit(message)
        : op === 'sync' ? await g.sync(message) : op === 'pull' ? await g.pull() : await g.push()
      setGit(st)
      if (op !== 'refresh' && !quiet) toast(t('gitDone', { op: opName }))
      if (op === 'pull' || op === 'sync') refreshTree()
    } catch (e) {
      toast(t('gitFailed', { op: opName, err: errMsg(e) }), 'error')
      refreshGit()
    } finally {
      gitBusyRef.current = null
      setGitBusy(null)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshGit, refreshTree])

  useEffect(() => {
    const m = settings.gitAutoSyncMinutes
    if (!vault || !git?.isRepo || !m) return
    const t = setInterval(() => runGit('sync', undefined, true), m * 60_000)
    return () => clearInterval(t)
  }, [settings.gitAutoSyncMinutes, vault, git?.isRepo, runGit])

  // 全局快速记录（主进程快捷键触发）
  useEffect(() => {
    if (!vault) return
    return window.api.onCapture(() => newScratch())
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [vault])

  // ------------------------------------------------------------ 菜单 / 命令面板
  const curTab = () => tabsRef.current.find((x) => x.id === activeRef.current)
  // 当前焦点分组的标签（切换标签只在本组内循环）
  const focusTabs = () => tabsRef.current.filter((x) => paneOf(x) === focusRef.current)
  const actions: AppActions = {
    withEditor(fn) {
      const cur = curTab()
      const v = cur?.kind === 'md' ? editorViews[cur.id] : undefined
      if (!cur || !v) return
      // 先聚焦编辑器再执行，搜索/跳转行等面板会自行抢回焦点
      const go = () => { v.focus(); fn(v) }
      if (cur.mode === 'preview') { updateTab(cur.id, { mode: 'edit' }); setTimeout(go, 50) } else go()
    },
    setMode: (m) => { const cur = curTab(); if (cur?.kind === 'md') updateTab(cur.id, { mode: m }) },
    togglePreview: () => { const cur = curTab(); if (cur?.kind === 'md') updateTab(cur.id, { mode: cur.mode === 'preview' ? 'edit' : 'preview' }) },
    toggleSidebar: () => setSideHidden((h) => !h),
    toggleSetting: (k) => setSettings((s) => ({ ...s, [k]: !s[k] })),
    zoom: (d) => setSettings((s) => ({ ...s, fontSize: d === 0 ? DEFAULT_SETTINGS.fontSize : Math.min(40, Math.max(9, s.fontSize + d)) })),
    switcher: () => setShowSwitcher(true),
    palette: () => openPalette(),
    gotoHeading: () => openHeadings(),
    findInFiles: () => { setSide('search'); setSideHidden(false); setSearchNonce((n) => n + 1) },
    cycleTab: (d) => {
      const ts = focusTabs()
      if (!ts.length) return
      const i = ts.findIndex((x) => x.id === activeRef.current)
      setActiveId(ts[(i + d + ts.length) % ts.length].id)
    },
    newNote: () => createNote(),
    dailyNote: () => openDaily(new Date()),
    newScratch: () => newScratch(),
    save: () => { const cur = curTab(); if (cur) saveTab(cur.id) },
    closeTab: () => { const cur = curTab(); if (cur) closeTab(cur.id) },
    reopenTab: () => { const p = closedStack.current.pop(); if (p) openFile(p, { newTab: true }) },
    openFolder: async () => { const p = await window.api.pickVault(); if (p) openVault(p) },
    openFolderInNewWindow: async () => { const p = await window.api.pickVault(); if (p) window.api.newWindow(p) },
    closeVault: () => closeVault(),
    gitSync: () => runGit('sync'),
    splitEditor: () => splitTab(),
    settings: () => setShowSettings(true),
  }
  const cmdCtx = (): CmdCtx => {
    const cur = curTab()
    return { hasEditor: cur?.kind === 'md', hasTab: !!cur, hasVault: !!vault, filePath: cur?.path ?? null, mode: cur?.kind === 'md' ? cur.mode : null, sideHidden, settings: settingsRef.current, actions }
  }
  function openPalette() {
    const ctx = cmdCtx()
    const mac = navigator.platform.startsWith('Mac')
    setPalette({
      placeholder: tr('palettePlaceholder'),
      items: allCommands().filter((c) => !c.role && isEnabled(c, ctx)).map((c) => ({ id: c.id, label: paletteLabel(c), hint: c.key && !c.keyDisabled ? keyLabel(c.key, mac) : undefined })),
      onPick: (id) => runCommand(id, cmdCtx()),
    })
  }
  function openHeadings() {
    const cur = curTab()
    const v = cur?.kind === 'md' ? editorViews[cur.id] : undefined
    if (!cur || !v) return
    setPalette({
      placeholder: tr('headingPlaceholder'),
      items: listHeadings(v.state).map((h) => ({ id: String(h.line), label: h.text, hint: 'H' + h.level, indent: h.level - 1 })),
      onPick: (id) => updateTab(cur.id, (x) => ({ jump: { line: Number(id), nonce: Date.now() }, mode: x.mode === 'preview' ? 'edit' : x.mode })),
    })
  }
  // 菜单点击 → 执行命令（每次渲染更新闭包）
  const menuCmd = useRef<(id: string) => void>(() => {})
  menuCmd.current = (id) => runCommand(id, cmdCtx())
  useEffect(() => window.api.onMenuCommand((id) => menuCmd.current(id)), [])
  // 状态变化时把菜单（勾选/可用状态、语言）推给主进程
  const menuSig = [settings.language, settings.showToolbar, settings.showLineNumbers, settings.wordWrap, settings.showMenuBar,
    sideHidden, active?.id, active?.kind, active?.mode, !!vault, ready, !!editorViews[active?.id ?? ''], regVer].join('|')
  useEffect(() => {
    if (!ready) return
    const h = setTimeout(() => { window.api.setAppMenu(buildMenuTemplate(cmdCtx()), settingsRef.current.showMenuBar).catch(() => {}) }, 100)
    return () => clearTimeout(h)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [menuSig])

  // ------------------------------------------------------------ 快捷键
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !vault) return
      // 插件快捷键（编辑器内置按键已先处理；与内置命令冲突的已被禁用）
      const pc = pluginCommands().find((c) => c.key && !c.keyDisabled && matchKey(e, c.key, navigator.platform.startsWith('Mac')))
      if (pc) { e.preventDefault(); runCommand(pc.id, cmdCtx()); return }
      const mod = e.ctrlKey || e.metaKey
      if (!mod) return
      const k = e.key.toLowerCase()
      const cur = tabsRef.current.find((t) => t.id === activeRef.current)
      const run = (fn: () => void) => { e.preventDefault(); fn() }
      if (k === 's' && !e.shiftKey) run(() => cur && saveTab(cur.id))
      else if (k === 'p' && e.shiftKey) run(() => openPalette())
      else if (k === 'r' && !e.shiftKey) run(() => openHeadings())
      else if ((k === 'o' || k === 'p') && !e.shiftKey) run(() => setShowSwitcher(true))
      else if (k === 'n' && !e.shiftKey) run(() => createNote())
      else if (k === 'd' && e.shiftKey) run(() => openDaily(new Date()))
      else if (k === 'n' && e.shiftKey) run(() => newScratch())
      else if (k === 'f' && e.shiftKey) run(() => { setSide('search'); setSideHidden(false); setSearchNonce((n) => n + 1) })
      else if (k === 'g' && e.shiftKey) run(() => runGit('sync'))
      else if (k === 'e' && !e.shiftKey) run(() => cur?.kind === 'md' && updateTab(cur.id, { mode: cur.mode === 'preview' ? 'edit' : 'preview' }))
      else if (k === 'w' && !e.shiftKey) run(() => cur && closeTab(cur.id))
      else if (k === 't' && e.shiftKey) run(() => { const p = closedStack.current.pop(); if (p) openFile(p, { newTab: true }) })
      else if (k === 'tab') run(() => {
        const ts = focusTabs()
        if (!ts.length) return
        const i = ts.findIndex((t) => t.id === activeRef.current)
        setActiveId(ts[(i + (e.shiftKey ? -1 : 1) + ts.length) % ts.length].id)
      })
      else if (k === '\\' && !e.shiftKey) run(() => splitTab())
      else if (k === 'b' && !e.shiftKey) run(() => setSideHidden((h) => !h))
      else if (k === ',') run(() => setShowSettings(true))
      else if (k === '=' || k === '+') run(() => setSettings((s) => ({ ...s, fontSize: Math.min(40, s.fontSize + 1) })))
      else if (k === '-') run(() => setSettings((s) => ({ ...s, fontSize: Math.max(9, s.fontSize - 1) })))
      else if (k === '0') run(() => setSettings((s) => ({ ...s, fontSize: DEFAULT_SETTINGS.fontSize })))
      else if (/^[1-9]$/.test(k) && e.altKey === false) run(() => {
        const ts = focusTabs()
        const t = k === '9' ? ts.at(-1) : ts[Number(k) - 1]
        if (t) setActiveId(t.id)
      })
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  // 内容区 Ctrl + 滚轮缩放正文字号（随设置持久化）
  useEffect(() => {
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey) || !e.deltaY) return
      if (!(e.target instanceof Element) || !e.target.closest('.content')) return
      e.preventDefault()
      const d = e.deltaY < 0 ? 1 : -1
      setSettings((s) => ({ ...s, fontSize: Math.min(40, Math.max(9, s.fontSize + d)) }))
    }
    window.addEventListener('wheel', onWheel, { passive: false })
    return () => window.removeEventListener('wheel', onWheel)
  }, [])

  // 关闭窗口前保存
  useEffect(() => {
    const h = () => { flushAll() }
    window.addEventListener('beforeunload', h)
    return () => window.removeEventListener('beforeunload', h)
  })

  // ------------------------------------------------------------ 侧边栏拖拽调宽
  const startResize = (e: React.MouseEvent) => {
    e.preventDefault()
    const x0 = e.clientX
    const w0 = settings.sidebarWidth
    const move = (ev: MouseEvent) => setSettings((s) => ({ ...s, sidebarWidth: Math.min(600, Math.max(180, w0 + ev.clientX - x0)) }))
    const up = () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); document.body.classList.remove('resizing') }
    document.body.classList.add('resizing')
    window.addEventListener('mousemove', move)
    window.addEventListener('mouseup', up)
  }

  // ------------------------------------------------------------ 渲染
  if (!ready) return <div className="loading" />

  if (!vault) {
    return (
      <>
        <Welcome
          vaults={vaults}
          onOpen={openVault}
          onForget={async (p) => setVaults(await window.api.forgetVault(p))}
          onCloned={(v) => openVault(v.path)}
        />
        <DialogHost />
        <ToastHost />
      </>
    )
  }

  const sideButton = (v: SideView, Icon: typeof Files, title: string) => (
    <button
      className={`ribbon-btn ${side === v && !sideHidden ? 'active' : ''}`}
      title={title}
      onClick={() => {
        if (side === v) setSideHidden(!sideHidden)
        else { setSide(v); setSideHidden(false) }
        if (v === 'search') setSearchNonce((n) => n + 1)
        if (v === 'git') refreshGit()
      }}
    >
      <Icon size={19} />
      {v === 'git' && !!git?.files?.length && <span className="ribbon-badge">{git.files.length}</span>}
    </button>
  )

  // vault 切换菜单（左下角 vault 名称）
  const vaultMenu = async () => {
    const r = await window.api.popupMenu([
      ...vaults.slice(0, 15).map((v) => ({ id: 'open:' + v.path, label: v.name, checked: v.path === vault.path })),
      { type: 'separator' },
      { id: 'pick', label: t('openOtherFolder') },
      { id: 'window', label: t('openVaultInNewWindow') },
      { type: 'separator' },
      { id: 'manage', label: t('manageVaults') },
      { id: 'close', label: t('closeVault') },
    ])
    if (!r) return
    if (r.startsWith('open:')) { if (r.slice(5) !== vault.path) openVault(r.slice(5)) }
    else if (r === 'pick') { const p = await window.api.pickVault(); if (p) openVault(p) }
    else if (r === 'window') { const p = await window.api.pickVault(); if (p) window.api.newWindow(p) }
    else if (r === 'manage' || r === 'close') closeVault()
  }

  const activeMd = active?.kind === 'md' ? active : null
  const showTag = (tag: string) => { setSide('tags'); setSideHidden(false); setTagFocus({ tag, nonce: Date.now() }) }
  const words = activeMd ? wordCount(activeMd.content) : 0

  return (
    <div className="app">
      <div className="ribbon">
        {sideButton('files', Files, t('files'))}
        {sideButton('search', Search, t('search') + ' (Ctrl+Shift+F)')}
        {sideButton('calendar', CalendarDays, t('journal'))}
        {sideButton('tags', Tags, t('tags'))}
        {sideButton('inbox', Inbox, t('inbox') + ' (Ctrl+Shift+N)')}
        {sideButton('git', GitBranch, t('gitSync'))}
        <div className="spacer" />
        <button className="ribbon-btn" title={t('settings') + ' (Ctrl+,)'} onClick={() => setShowSettings(true)}><SettingsIcon size={19} /></button>
      </div>

      {!sideHidden && (
        <aside className="sidebar">
          {side === 'files' && (
            <FileTree
              tree={tree}
              activePath={active?.path ?? null}
              onOpen={(p, nt) => openFile(p, { newTab: nt })}
              onContext={treeContext}
              onMove={moveMany}
              onDelete={removeMany}
              onNewNote={(d) => createNote(d)}
              onNewFolder={createFolder}
              expanded={expanded}
              setExpanded={setExpanded}
              pagedFolder={settings.inboxFolder}
            />
          )}
          {side === 'search' && <SearchPanel focusNonce={searchNonce} onOpen={(p, line) => openFile(p, { line })} />}
          {side === 'calendar' && (
            <CalendarPanel tree={tree} dailyFolder={settings.dailyFolder} dailyFormat={settings.dailyFormat} activePath={active?.path ?? null}
              onOpenDay={openDaily} onOpen={(p) => openFile(p)} />
          )}
          {side === 'tags' && <TagPanel index={tagIndex} activePath={active?.path ?? null} focus={tagFocus} onOpen={(p, nt) => openFile(p, { newTab: nt })} />}
          {side === 'inbox' && (
            <InboxPanel folder={settings.inboxFolder} nonce={vaultNonce} activePath={active?.path ?? null}
              onOpen={(p, nt) => openFile(p, { newTab: nt })} onNew={newScratch} onPromote={promoteScratch} onDiscard={removePath} />
          )}
          {side === 'git' && (
            <GitPanel status={git} busy={gitBusy} run={(op, m) => runGit(op, m)} setStatus={setGit}
              onOpen={(p) => openFile(p)} activePath={activeMd?.path ?? null} onShowVersion={showVersion} />
          )}
          <button className="vault-switcher" title={`${vault.path}
${t('switchVault')}`} onClick={vaultMenu}>
            <span className="vault-switcher-name">{vault.name}</span>
            <ChevronsUpDown size={14} />
          </button>
          <div className="resizer" onMouseDown={startResize} />
          {/* 侧边栏右边缘中部的折叠按钮 */}
          <button className="sidebar-toggle" title={t('collapseSidebar') + ' (Ctrl+B)'} onClick={() => setSideHidden(true)}><ChevronsLeft size={16} /></button>
        </aside>
      )}

      <main className="main">
        {/* 侧边栏折叠后，在主区左边缘显示展开按钮 */}
        {sideHidden && (
          <button className="sidebar-toggle collapsed" title={t('expandSidebar') + ' (Ctrl+B)'} onClick={() => setSideHidden(false)}><ChevronsRight size={16} /></button>
        )}
        <div ref={groupsRef} className={`groups ${isSplit ? 'split' : ''}`}>
          {[0, 1].filter((p) => p === 0 || isSplit).map((p) => (
            <Fragment key={p}>
              {p === 1 && <div className="group-resizer" onMouseDown={startSplitResize} />}
              <div
                className={`group ${p === focus ? 'focused' : ''}`}
                style={isSplit ? { flex: `${p === 0 ? splitRatio : 1 - splitRatio} 1 0` } : undefined}
                onMouseDownCapture={() => { if (focusRef.current !== p) focusPaneAt(p) }}
                onFocusCapture={() => { if (focusRef.current !== p) focusPaneAt(p) }}
              >
                <TabBar
                  tabs={paneTabs[p].map((t) => ({
                    id: t.id, path: t.path, kind: t.kind, mode: t.mode, dirty: t.content !== t.saved,
                    title: t.title ?? (t.kind === 'md' ? stem(t.path) : basename(t.path)),
                  }))}
                  active={actives[p]}
                  onSelect={setActiveId}
                  onClose={closeTab}
                  onContext={tabContext}
                  onReorder={(a, b) => reorderIn(p, a, b)}
                  onMode={(mode) => { const id = actives[p]; if (id) updateTab(id, { mode }) }}
                  onNew={() => { focusPaneAt(p); newScratch() }}
                  onRename={(id) => {
                    const tab = tabsRef.current.find((x) => x.id === id)
                    if (tab && tab.kind !== 'history') rename({ name: basename(tab.path), path: tab.path, type: 'file' })
                  }}
                  gitRemote={p === (isSplit ? 1 : 0) && !!git?.isRepo && !!git.remote}
                  gitBusy={gitBusy}
                  onPull={() => runGit('pull')}
                  onPush={() => runGit('sync')}
                />
                <div className="content">
                  {paneTabs[p].map((t) => (
                    <div key={t.id + ':' + t.path} className={`pane mode-${t.mode}`} style={{ display: t.id === actives[p] ? undefined : 'none' }}>
                      {t.kind === 'image' && <div className="image-view"><img src={fileUrl(vault.path, t.path)} alt={t.path} /></div>}
                      {t.kind === 'history' && (
                        <div className="preview-scroll"><div className="history-banner">{tr('historyReadonly')}</div>
                          <Preview content={t.content} notePath={t.path} vaultRoot={vault.path} resolveLink={resolveLink}
                            onOpen={(target, o) => openLink(t, target, o)} onToggleTask={() => {}} onTag={showTag} />
                        </div>
                      )}
                      {t.kind === 'md' && (
                        <>
                          {t.mode !== 'preview' && (
                            <FormatToolbar view={editorViews[t.id] ?? null} expanded={settings.showToolbar}
                              onToggle={() => setSettings((s) => ({ ...s, showToolbar: !s.showToolbar }))} />
                          )}
                          <div className="pane-body">
                          {/* 预览模式只隐藏编辑器、不卸载，保留撤销历史 */}
                          <div className="editor-wrap" style={t.mode === 'preview' ? { display: 'none' } : undefined}>
                              <Editor
                                content={t.content}
                                version={t.version}
                                showLineNumbers={settings.showLineNumbers}
                                wordWrap={settings.wordWrap}
                                jump={t.jump}
                                getNoteNames={getNoteNames}
                                getTags={getTags}
                                onChange={(text) => onEdit(t.id, text)}
                                onPasteFiles={(fs) => pasteFiles(t, fs)}
                                onScrollLine={t.mode === 'split' ? (line) => updateTab(t.id, { syncLine: line }) : undefined}
                                onReady={(v) => setEditorViews((m) => ({ ...m, [t.id]: v }))}
                                onEscape={() => updateTab(t.id, { mode: 'preview' })}
                                onCursor={(c) => setCursors((m) => ({ ...m, [t.id]: c }))}
                              />
                          </div>
                          {t.mode !== 'edit' && (
                            <div className="preview-scroll">
                              <Preview
                                content={t.content}
                                notePath={t.path}
                                vaultRoot={vault.path}
                                resolveLink={resolveLink}
                                onOpen={(target, o) => openLink(t, target, o)}
                                onToggleTask={(line, c, idx) => toggleTask(t, line, c, idx)}
                                onTag={showTag}
                                syncLine={t.mode === 'split' ? t.syncLine : undefined}
                                onDblClick={t.mode === 'preview' ? (line) => updateTab(t.id, { mode: 'edit', ...(line != null && { jump: { line: line + 1, nonce: Date.now() } }) }) : undefined}
                              />
                            </div>
                          )}
                          </div>
                        </>
                      )}
                    </div>
                  ))}
                  {p === 0 && !tabs.length && (
                    <div className="empty-main">
                      <div className="empty-actions">
                        <button className="link-btn" onClick={() => createNote()}>{t('newNote')} <kbd>Ctrl+N</kbd></button>
                        <button className="link-btn" onClick={() => setShowSwitcher(true)}>{t('openFile')} <kbd>Ctrl+O</kbd></button>
                        <button className="link-btn" onClick={() => openDaily(new Date())}>{t('todayNote')} <kbd>Ctrl+Shift+D</kbd></button>
                        <button className="link-btn" onClick={newScratch}>{t('newScratch')} <kbd>Ctrl+Shift+N</kbd></button>
                        <button className="link-btn" onClick={() => { setSide('search'); setSideHidden(false); setSearchNonce((n) => n + 1) }}>{t('search')} <kbd>Ctrl+Shift+F</kbd></button>
                      </div>
                    </div>
                  )}
                </div>
              </div>
            </Fragment>
          ))}
        </div>
        <footer className="statusbar">
          <button className="status-item" onClick={() => setSideHidden((h) => !h)} title={t('toggleSidebar') + ' (Ctrl+B)'}><PanelLeft size={13} /></button>
          {active && <span className="status-item path">{active.path}</span>}
          <div className="spacer" />
          {activeMd && activeMd.mode !== 'preview' && cursors[activeMd.id] && (() => {
            const c = cursors[activeMd.id]
            return (
              <span className="status-item">
                {t('cursorPos', { line: c.line, col: c.col })}
                {c.ranges > 1 ? ' · ' + t('selRanges', { n: c.ranges }) : ''}
                {c.selChars > 0 ? ' · ' + t('selChars', { n: c.selChars }) : ''}
              </span>
            )
          })()}
          {activeMd && <span className="status-item">{activeMd.content !== activeMd.saved ? t('unsaved') : t('saved')}</span>}
          {activeMd && <span className="status-item">{t('wordStats', { words, chars: activeMd.content.length })}</span>}
          {git?.isRepo && (
            <button className="status-item git" title={t('clickToSync')} onClick={() => runGit('sync')}>
              <GitBranch size={13} /> {git.branch}
              {!!git.files?.length && <span> · {t('changesCount', { n: git.files.length })}</span>}
              {!!git.ahead && <span> ↑{git.ahead}</span>}
              {!!git.behind && <span> ↓{git.behind}</span>}
              <ArrowUpDown size={13} className={gitBusy ? 'spin' : ''} />
            </button>
          )}
        </footer>
      </main>

      {showSwitcher && (
        <QuickSwitcher
          files={files.filter((f) => isMarkdown(f.path) || isImage(f.path))}
          onPick={(p, nt) => openFile(p, { newTab: nt })}
          onCreate={(name) => createNote(undefined, name)}
          onClose={() => setShowSwitcher(false)}
        />
      )}
      {palette && <CommandPalette {...palette} onClose={() => setPalette(null)} />}
      {showSettings && <SettingsModal settings={settings} onChange={setSettings} onClose={() => setShowSettings(false)} plugins={pluginList} onReloadPlugins={reloadPlugins} />}
      <DialogHost />
      <ToastHost />
    </div>
  )
}
