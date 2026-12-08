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
}

export interface CmdCtx {
  hasEditor: boolean // 当前标签是可编辑的 Markdown
  hasVault: boolean
  mode: ViewMode | null
  sideHidden: boolean
  settings: Settings
  actions: AppActions
}

export interface Command {
  id: string
  label: I18nKey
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
const byId = new Map(COMMANDS.map((c) => [c.id, c]))
export const getCommand = (id: string) => byId.get(id)

// ---- 菜单结构
type Entry = string | '-' | { sub: I18nKey; items: Entry[] }
export const MENUS: { label: I18nKey; items: Entry[] }[] = [
  { label: 'menu_edit', items: [
    'edit.undo', 'edit.redo', 'sel.softUndo', '-', 'edit.cut', 'edit.copy', 'edit.paste', '-',
    { sub: 'menu_line', items: ['edit.indent', 'edit.unindent', '-', 'edit.moveLineUp', 'edit.moveLineDown', 'edit.duplicateLine', 'edit.deleteLine', 'edit.joinLines'] },
    { sub: 'menu_text', items: ['edit.insertLineAfter', 'edit.insertLineBefore', '-', 'edit.transpose', 'edit.trimTrailing'] },
    'edit.toggleComment', '-',
    { sub: 'menu_case', items: ['edit.upper', 'edit.lower', 'edit.titleCase', 'edit.swapCase'] },
    { sub: 'menu_permute', items: ['edit.sortLines', 'edit.sortLinesCase', 'edit.reverseLines', 'edit.uniqueLines'] },
  ] },
  { label: 'menu_selection', items: [
    'sel.splitLines', 'sel.addAbove', 'sel.addBelow', '-', 'sel.single', 'edit.selectAll', '-',
    'sel.line', 'sel.word', 'sel.paragraph', 'sel.scope', '-', 'sel.allOccurrences',
  ] },
  { label: 'menu_find', items: [
    'find.find', 'find.next', 'find.prev', '-', 'find.replace', 'find.replaceNext', 'find.replaceAll', '-',
    'find.useSelection', '-', 'find.inFiles',
  ] },
  { label: 'menu_view', items: [
    'view.sidebar', 'view.toolbar', 'view.menuBar', '-',
    { sub: 'menu_mode', items: ['view.mode.edit', 'view.mode.split', 'view.mode.preview'] }, 'view.togglePreview', '-',
    'view.lineNumbers', 'view.wordWrap', '-',
    { sub: 'menu_fold', items: ['view.fold', 'view.unfold', '-', 'view.foldAll', 'view.unfoldAll'] }, '-',
    'view.zoomIn', 'view.zoomOut', 'view.zoomReset', '-', 'view.fullscreen',
  ] },
  { label: 'menu_goto', items: [
    'goto.anything', 'goto.heading', 'goto.line', '-', 'goto.bracket', '-', 'goto.nextTab', 'goto.prevTab', '-', 'goto.palette',
  ] },
]

/** 命令所在的顶层菜单，用于命令面板显示“视图: 编辑”这样的标签 */
const menuOf = new Map<string, I18nKey>()
const walk = (items: Entry[], top: I18nKey) => items.forEach((e) => {
  if (typeof e === 'string') menuOf.set(e, top)
  else walk(e.items, top)
})
MENUS.forEach((m) => walk(m.items, m.label))
export const paletteLabel = (c: Command) => (menuOf.has(c.id) ? t(menuOf.get(c.id)!) + ': ' : '') + t(c.label)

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
    if (typeof e !== 'string') return { label: t(e.sub), submenu: e.items.map(conv) }
    const c = byId.get(e)!
    if (c.role) return { role: c.role, label: t(c.label) }
    return {
      id: c.id, label: t(c.label), enabled: isEnabled(c, ctx),
      ...(c.key && { accelerator: toAccelerator(c.key) }),
      ...(c.checked && { type: c.radio ? 'radio' : 'checkbox', checked: c.checked(ctx) }),
    }
  }
  return MENUS.map((m) => ({ label: t(m.label), submenu: m.items.map(conv) }))
}
