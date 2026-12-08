// 命令注册表：应用菜单、命令面板、编辑器快捷键共用同一份定义
import type { EditorView, KeyBinding } from '@codemirror/view'
import {
  undo, redo, undoSelection, indentMore, indentLess, moveLineUp, moveLineDown, copyLineDown, deleteLine,
  toggleComment, insertBlankLine, transposeChars, selectLine, selectParentSyntax, cursorMatchingBracket,
  simplifySelection, addCursorAbove, addCursorBelow,
} from '@codemirror/commands'
import { openSearchPanel, findNext, findPrevious, replaceNext, replaceAll, selectNextOccurrence, selectSelectionMatches, gotoLine } from '@codemirror/search'
import { foldCode, unfoldCode, foldAll, unfoldAll } from '@codemirror/language'
import type { Settings, ViewMode } from '../types'
import { t, type I18nKey } from './i18n'
import {
  joinLines, insertLineBefore, splitSelectionIntoLines, expandToParagraph, convertCase, sortLines, sortLinesCaseSensitive,
  reverseLines, uniqueLines, trimTrailingWhitespace, openReplace, useSelectionForFind,
} from './editorCommands'

type CmCmd = (view: EditorView) => boolean
type ToggleKey = 'showToolbar' | 'showLineNumbers' | 'wordWrap' | 'showMenuBar'

export interface AppActions {
  /** 在当前 Markdown 编辑器上执行（预览模式会先切到编辑模式） */
  withEditor(fn: (v: EditorView) => void): void
  setMode(m: ViewMode): void
  togglePreview(): void
  toggleSidebar(): void
  toggleSetting(k: ToggleKey): void
  zoom(d: 1 | -1 | 0): void
  switcher(): void
  palette(): void
  gotoHeading(): void
  findInFiles(): void
  cycleTab(d: 1 | -1): void
  newNote(): void
  dailyNote(): void
  newScratch(): void
  save(): void
  closeTab(): void
  reopenTab(): void
  openFolder(): void
  openFolderInNewWindow(): void
  closeVault(): void
  gitSync(): void
  splitEditor(): void
  settings(): void
}

export interface CmdCtx {
  hasEditor: boolean // 当前标签是可编辑的 Markdown
  hasTab: boolean
  hasVault: boolean
  filePath: string | null // 当前标签的 vault 相对路径
  mode: ViewMode | null
  sideHidden: boolean
  settings: Settings
  actions: AppActions
}

type Label = I18nKey | (() => string) // 内置命令用 i18n key；插件命令用函数（随语言取 manifest 里的标题）

export interface Command {
  id: string
  label: Label
  /** CodeMirror 格式快捷键（如 'Mod-Shift-l'），菜单里显示 */
  key?: string
  /** 编辑器命令：为 true 时把 key 加入编辑器 keymap（已有 keymap 处理的设为 false） */
  bind?: boolean
  cm?: CmCmd
  role?: string // Electron 原生 role（cut/copy/paste…）
  run?: (ctx: CmdCtx) => void
  checked?: (ctx: CmdCtx) => boolean
  radio?: boolean
  enabled?: (ctx: CmdCtx) => boolean
  /** 插件命令：快捷键与内置命令冲突，已忽略 */
  keyDisabled?: boolean
}

const ed = (id: string, label: I18nKey, cm: CmCmd, key?: string, bind = true): Command => ({ id, label, cm, key, bind })
const app = (id: string, label: I18nKey, run: (c: CmdCtx) => void, key?: string, extra: Partial<Command> = {}): Command =>
  ({ id, label, run, key, enabled: (c) => c.hasVault, ...extra })
const role = (id: string, label: I18nKey, r: string): Command => ({ id, label, role: r })
const toggle = (id: string, label: I18nKey, k: ToggleKey): Command =>
  app(id, label, (c) => c.actions.toggleSetting(k), undefined, { checked: (c) => c.settings[k] !== false, enabled: () => true })
const mode = (m: ViewMode, label: I18nKey): Command =>
  app('view.mode.' + m, label, (c) => c.actions.setMode(m), undefined, { radio: true, checked: (c) => c.mode === m, enabled: (c) => c.hasEditor || c.mode != null })

export const COMMANDS: Command[] = [
  // ---- File
  app('file.newNote', 'newNote', (c) => c.actions.newNote(), 'Mod-n'),
  app('file.daily', 'todayNote', (c) => c.actions.dailyNote(), 'Mod-Shift-d'),
  app('file.scratch', 'key_scratch', (c) => c.actions.newScratch(), 'Mod-Shift-n'),
  app('file.save', 'key_save', (c) => c.actions.save(), 'Mod-s', { enabled: (c) => c.hasEditor }),
  app('file.closeTab', 'key_closeTab', (c) => c.actions.closeTab(), 'Mod-w', { enabled: (c) => c.hasTab }),
  app('file.reopenTab', 'key_reopenTab', (c) => c.actions.reopenTab(), 'Mod-Shift-t'),
  app('file.openFolder', 'openOtherFolder', (c) => c.actions.openFolder(), undefined, { enabled: () => true }),
  app('file.openFolderWindow', 'openVaultInNewWindow', (c) => c.actions.openFolderInNewWindow(), undefined, { enabled: () => true }),
  app('file.closeVault', 'closeVault', (c) => c.actions.closeVault()),
  app('file.gitSync', 'gitSync', (c) => c.actions.gitSync(), 'Mod-Shift-g'),
  app('file.settings', 'settings', (c) => c.actions.settings(), 'Mod-,'),
  role('file.closeWindow', 'cmd_closeWindow', 'close'),
  role('file.exit', 'cmd_exit', 'quit'),
  // ---- Edit
  ed('edit.undo', 'cmd_undo', undo, 'Mod-z', false),
  ed('edit.redo', 'cmd_redo', redo, 'Mod-Shift-z', false),
  role('edit.cut', 'cmd_cut', 'cut'),
  role('edit.copy', 'cmd_copy', 'copy'),
  role('edit.paste', 'cmd_paste', 'paste'),
  role('edit.selectAll', 'cmd_selectAll', 'selectAll'),
  ed('edit.indent', 'cmd_indent', indentMore, 'Mod-]', false),
  ed('edit.unindent', 'cmd_unindent', indentLess, 'Mod-[', false),
  ed('edit.moveLineUp', 'cmd_moveLineUp', moveLineUp, 'Mod-Shift-ArrowUp'),
  ed('edit.moveLineDown', 'cmd_moveLineDown', moveLineDown, 'Mod-Shift-ArrowDown'),
  ed('edit.duplicateLine', 'cmd_duplicateLine', copyLineDown, 'Shift-Alt-ArrowDown', false),
  ed('edit.deleteLine', 'cmd_deleteLine', deleteLine, 'Mod-Shift-k', false),
  ed('edit.joinLines', 'cmd_joinLines', joinLines, 'Mod-j'),
  ed('edit.insertLineAfter', 'cmd_insertLineAfter', insertBlankLine, 'Mod-Enter', false),
  ed('edit.insertLineBefore', 'cmd_insertLineBefore', insertLineBefore, 'Mod-Shift-Enter'),
  ed('edit.transpose', 'cmd_transpose', transposeChars, 'Mod-t'),
  ed('edit.toggleComment', 'cmd_toggleComment', toggleComment, 'Mod-/', false),
  ed('edit.upper', 'cmd_upper', convertCase('upper')),
  ed('edit.lower', 'cmd_lower', convertCase('lower')),
  ed('edit.titleCase', 'cmd_titleCase', convertCase('title')),
  ed('edit.swapCase', 'cmd_swapCase', convertCase('swap')),
  ed('edit.sortLines', 'cmd_sortLines', sortLines, 'F9'),
  ed('edit.sortLinesCase', 'cmd_sortLinesCase', sortLinesCaseSensitive, 'Mod-F9'),
  ed('edit.reverseLines', 'cmd_reverseLines', reverseLines),
  ed('edit.uniqueLines', 'cmd_uniqueLines', uniqueLines),
  ed('edit.trimTrailing', 'cmd_trimTrailing', trimTrailingWhitespace),
  // ---- Selection
  ed('sel.splitLines', 'cmd_splitLines', splitSelectionIntoLines, 'Mod-Shift-l'),
  ed('sel.addAbove', 'cmd_addCursorAbove', addCursorAbove, 'Mod-Alt-ArrowUp'),
  ed('sel.addBelow', 'cmd_addCursorBelow', addCursorBelow, 'Mod-Alt-ArrowDown'),
  ed('sel.single', 'cmd_singleSelection', simplifySelection, 'Escape', false),
  ed('sel.line', 'cmd_selectLine', selectLine, 'Mod-l', false),
  ed('sel.word', 'cmd_selectWord', selectNextOccurrence, 'Mod-d', false),
  ed('sel.paragraph', 'cmd_selectParagraph', expandToParagraph),
  ed('sel.scope', 'cmd_selectScope', selectParentSyntax, 'Mod-Shift-Space'),
  ed('sel.allOccurrences', 'cmd_selectAllOccurrences', selectSelectionMatches, 'Alt-F3'),
  ed('sel.softUndo', 'cmd_softUndo', undoSelection, 'Mod-u', false),
  // ---- Find
  ed('find.find', 'cmd_find', openSearchPanel, 'Mod-f', false),
  ed('find.next', 'cmd_findNext', findNext, 'F3', false),
  ed('find.prev', 'cmd_findPrev', findPrevious, 'Shift-F3', false),
  ed('find.replace', 'cmd_replace', openReplace, 'Mod-h'),
  ed('find.replaceNext', 'cmd_replaceNext', replaceNext),
  ed('find.replaceAll', 'cmd_replaceAll', replaceAll),
  ed('find.useSelection', 'cmd_useSelectionForFind', useSelectionForFind), // Ctrl+E 已用于切换预览
  app('find.inFiles', 'cmd_findInFiles', (c) => c.actions.findInFiles(), 'Mod-Shift-f'),
  // ---- View
  app('view.sidebar', 'cmd_toggleSidebar', (c) => c.actions.toggleSidebar(), 'Mod-b', { checked: (c) => !c.sideHidden }),
  toggle('view.toolbar', 'cmd_toggleToolbar', 'showToolbar'),
  mode('edit', 'cmd_modeEdit'),
  mode('split', 'cmd_modeSplit'),
  mode('preview', 'cmd_modePreview'),
  app('view.togglePreview', 'cmd_togglePreview', (c) => c.actions.togglePreview(), 'Mod-e', { enabled: (c) => c.hasEditor }),
  toggle('view.lineNumbers', 'cmd_lineNumbers', 'showLineNumbers'),
  toggle('view.wordWrap', 'cmd_wordWrap', 'wordWrap'),
  toggle('view.menuBar', 'cmd_menuBar', 'showMenuBar'),
  ed('view.fold', 'cmd_fold', foldCode, 'Mod-Shift-[', false),
  ed('view.unfold', 'cmd_unfold', unfoldCode, 'Mod-Shift-]', false),
  ed('view.foldAll', 'cmd_foldAll', foldAll),
  ed('view.unfoldAll', 'cmd_unfoldAll', unfoldAll),
  app('view.zoomIn', 'cmd_zoomIn', (c) => c.actions.zoom(1), 'Mod-='),
  app('view.zoomOut', 'cmd_zoomOut', (c) => c.actions.zoom(-1), 'Mod--'),
  app('view.zoomReset', 'cmd_zoomReset', (c) => c.actions.zoom(0), 'Mod-0'),
  // 快捷键 Ctrl+\ 在 App 的 keydown 中处理（不设 key，避免菜单加速键兼容问题）
  app('view.splitEditor', 'cmd_splitEditor', (c) => c.actions.splitEditor(), undefined, { enabled: (c) => c.hasTab }),
  role('view.fullscreen', 'cmd_fullscreen', 'togglefullscreen'),
  // ---- Goto
  app('goto.anything', 'cmd_gotoAnything', (c) => c.actions.switcher(), 'Mod-p'),
  app('goto.heading', 'cmd_gotoHeading', (c) => c.actions.gotoHeading(), 'Mod-r', { enabled: (c) => c.hasEditor }),
  ed('goto.line', 'cmd_gotoLine', gotoLine, 'Mod-g'),
  ed('goto.bracket', 'cmd_matchingBracket', cursorMatchingBracket, 'Mod-m'),
  app('goto.nextTab', 'cmd_nextTab', (c) => c.actions.cycleTab(1), 'Mod-Tab'),
  app('goto.prevTab', 'cmd_prevTab', (c) => c.actions.cycleTab(-1), 'Mod-Shift-Tab'),
  app('goto.palette', 'cmd_commandPalette', (c) => c.actions.palette(), 'Mod-Shift-p'),
]
export const labelOf = (l: Label) => (typeof l === 'function' ? l() : t(l))

// ---- 菜单结构
type Entry = string | '-' | { sub: Label; items: Entry[] }
export type MenuId = 'file' | 'edit' | 'selection' | 'find' | 'view' | 'goto' | 'tools'
export const MENUS: { id: MenuId; label: I18nKey; items: Entry[] }[] = [
  { id: 'file', label: 'menu_file', items: [
    'file.newNote', 'file.daily', 'file.scratch', '-', 'file.save', '-', 'file.openFolder', 'file.openFolderWindow', 'file.closeVault', '-',
    'file.gitSync', '-', 'file.settings', '-', 'file.closeTab', 'file.reopenTab', 'file.closeWindow', '-', 'file.exit',
  ] },
  { id: 'edit', label: 'menu_edit', items: [
    'edit.undo', 'edit.redo', 'sel.softUndo', '-', 'edit.cut', 'edit.copy', 'edit.paste', '-',
    { sub: 'menu_line', items: ['edit.indent', 'edit.unindent', '-', 'edit.moveLineUp', 'edit.moveLineDown', 'edit.duplicateLine', 'edit.deleteLine', 'edit.joinLines'] },
    { sub: 'menu_text', items: ['edit.insertLineAfter', 'edit.insertLineBefore', '-', 'edit.transpose', 'edit.trimTrailing'] },
    'edit.toggleComment', '-',
    { sub: 'menu_case', items: ['edit.upper', 'edit.lower', 'edit.titleCase', 'edit.swapCase'] },
    { sub: 'menu_permute', items: ['edit.sortLines', 'edit.sortLinesCase', 'edit.reverseLines', 'edit.uniqueLines'] },
  ] },
  { id: 'selection', label: 'menu_selection', items: [
    'sel.splitLines', 'sel.addAbove', 'sel.addBelow', '-', 'sel.single', 'edit.selectAll', '-',
    'sel.line', 'sel.word', 'sel.paragraph', 'sel.scope', '-', 'sel.allOccurrences',
  ] },
  { id: 'find', label: 'menu_find', items: [
    'find.find', 'find.next', 'find.prev', '-', 'find.replace', 'find.replaceNext', 'find.replaceAll', '-',
    'find.useSelection', '-', 'find.inFiles',
  ] },
  { id: 'view', label: 'menu_view', items: [
    'view.sidebar', 'view.toolbar', 'view.menuBar', '-',
    { sub: 'menu_mode', items: ['view.mode.edit', 'view.mode.split', 'view.mode.preview'] }, 'view.togglePreview', '-',
    'view.splitEditor', '-', 'view.lineNumbers', 'view.wordWrap', '-',
    { sub: 'menu_fold', items: ['view.fold', 'view.unfold', '-', 'view.foldAll', 'view.unfoldAll'] }, '-',
    'view.zoomIn', 'view.zoomOut', 'view.zoomReset', '-', 'view.fullscreen',
  ] },
  { id: 'goto', label: 'menu_goto', items: [
    'goto.anything', 'goto.heading', 'goto.line', '-', 'goto.bracket', '-', 'goto.nextTab', 'goto.prevTab', '-', 'goto.palette',
  ] },
  // 工具菜单只放插件命令，没有插件时不显示
  { id: 'tools', label: 'menu_tools', items: [] },
]

// ---- 动态注册表：内置命令 + 插件命令（插件启用/禁用/重载时整体替换）
export interface MenuContrib { menu: MenuId; submenu?: () => string; items: string[] }
let pluginCmds: Command[] = []
let contribs: MenuContrib[] = []
let byId = new Map<string, Command>()
/** 命令所在的顶层菜单，用于命令面板显示“视图: 编辑”这样的标签 */
let menuOf = new Map<string, I18nKey>()
let version = 0

/** 某个顶层菜单的最终条目：内置条目 + 插件贡献（各自以分隔线隔开） */
function menuItems(m: (typeof MENUS)[number]): Entry[] {
  const out: Entry[] = [...m.items]
  for (const c of contribs.filter((x) => x.menu === m.id)) {
    if (out.length) out.push('-')
    if (c.submenu) out.push({ sub: c.submenu, items: c.items })
    else out.push(...c.items)
  }
  return out
}

function rebuild() {
  byId = new Map([...COMMANDS, ...pluginCmds].map((c) => [c.id, c]))
  menuOf = new Map()
  const walk = (items: Entry[], top: I18nKey) => items.forEach((e) => {
    if (typeof e === 'string') { if (e !== '-') menuOf.set(e, top) }
    else walk(e.items, top)
  })
  MENUS.forEach((m) => walk(menuItems(m), m.label))
  version++
}
rebuild()

export function setPluginCommands(cmds: Command[], menus: MenuContrib[]) {
  pluginCmds = cmds
  contribs = menus
  rebuild()
}
export const getCommand = (id: string) => byId.get(id)
export const allCommands = () => [...COMMANDS, ...pluginCmds]
export const pluginCommands = () => pluginCmds
/** 注册表版本号：变化时需要重建原生菜单 */
export const registryVersion = () => version
export const paletteLabel = (c: Command) => (menuOf.has(c.id) ? t(menuOf.get(c.id)!) + ': ' : '') + labelOf(c.label)

/** 内置命令已占用的快捷键（规范化后），插件快捷键与之冲突时被忽略 */
const normKey = (key: string) => key.split('-').map((x, i, a) => (i === a.length - 1 ? x.toLowerCase() : x === 'Cmd' ? 'Meta' : x)).sort().join('-')
const builtinKeys = new Set(COMMANDS.filter((c) => c.key).map((c) => normKey(c.key!)))
export const isBuiltinKey = (key: string) => builtinKeys.has(normKey(key))

/** CodeMirror 格式快捷键（'Mod-Alt-j'）是否匹配键盘事件 */
export function matchKey(e: KeyboardEvent, key: string, mac: boolean) {
  const parts = key.split('-')
  let name = parts.pop()!
  if (name === '' && key.endsWith('-')) name = '-' // 'Mod--'
  const want = { ctrl: false, meta: false, alt: false, shift: false }
  for (const p of parts) {
    if (p === 'Mod') want[mac ? 'meta' : 'ctrl'] = true
    else if (p === 'Ctrl') want.ctrl = true
    else if (p === 'Meta' || p === 'Cmd') want.meta = true
    else if (p === 'Alt') want.alt = true
    else if (p === 'Shift') want.shift = true
  }
  if (e.ctrlKey !== want.ctrl || e.metaKey !== want.meta || e.altKey !== want.alt || e.shiftKey !== want.shift) return false
  // 字母/数字按物理键比较（Alt/Shift 会改变 e.key）
  if (/^[a-z]$/i.test(name)) return e.code === 'Key' + name.toUpperCase()
  if (/^[0-9]$/.test(name)) return e.code === 'Digit' + name
  return e.key.toLowerCase() === name.toLowerCase()
}

/** 'Mod-Shift-l' → 'CmdOrCtrl+Shift+L'（Electron accelerator，仅用于显示） */
export function toAccelerator(key: string) {
  const m = /^((?:(?:Mod|Ctrl|Alt|Shift|Meta|Cmd)-)*)(.+)$/.exec(key)!
  const mods = m[1].split('-').filter(Boolean).map((x) => (x === 'Mod' ? 'CmdOrCtrl' : x === 'Meta' ? 'Cmd' : x))
  const names: Record<string, string> = { ArrowUp: 'Up', ArrowDown: 'Down', ArrowLeft: 'Left', ArrowRight: 'Right', Escape: 'Esc', '+': 'Plus' }
  const k = names[m[2]] ?? (m[2].length === 1 ? m[2].toUpperCase() : m[2])
  return [...mods, k].join('+')
}

/** 人类可读的快捷键（命令面板提示用） */
export function keyLabel(key: string, mac: boolean) {
  return toAccelerator(key).replace('CmdOrCtrl', mac ? '⌘' : 'Ctrl').replace('Cmd', '⌘')
}

/** 编辑器 keymap：只包含 bind 的编辑器命令 */
export function editorKeymap(): KeyBinding[] {
  return COMMANDS.filter((c) => c.cm && c.key && c.bind).map((c) => ({ key: c.key, run: c.cm!, preventDefault: true }))
}

export function isEnabled(c: Command, ctx: CmdCtx) {
  if (c.role) return true
  if (c.enabled) return c.enabled(ctx)
  return c.cm ? ctx.hasEditor : true
}

export function runCommand(id: string, ctx: CmdCtx) {
  const c = byId.get(id)
  if (!c || !isEnabled(c, ctx)) return
  if (c.cm) ctx.actions.withEditor((v) => c.cm!(v))
  else c.run?.(ctx)
}

// ---- 序列化给主进程的菜单模板
export interface MenuTpl {
  id?: string; label?: string; accelerator?: string; enabled?: boolean; checked?: boolean
  type?: 'separator' | 'checkbox' | 'radio'; role?: string; submenu?: MenuTpl[]
}
export function buildMenuTemplate(ctx: CmdCtx): MenuTpl[] {
  const conv = (e: Entry): MenuTpl => {
    if (e === '-') return { type: 'separator' }
    if (typeof e !== 'string') return { label: labelOf(e.sub), submenu: e.items.map(conv) }
    const c = byId.get(e)!
    if (c.role) return { role: c.role, label: labelOf(c.label) }
    return {
      id: c.id, label: labelOf(c.label), enabled: isEnabled(c, ctx),
      ...(c.key && !c.keyDisabled && { accelerator: toAccelerator(c.key) }),
      ...(c.checked && { type: c.radio ? 'radio' : 'checkbox', checked: c.checked(ctx) }),
    }
  }
  return MENUS.map((m) => ({ label: t(m.label), items: menuItems(m) }))
    .filter((m) => m.items.length)
    .map((m) => ({ label: m.label, submenu: m.items.map(conv) }))
}
