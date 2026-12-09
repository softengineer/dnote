import { useEffect, useRef } from 'react'
import { EditorState, Compartment, EditorSelection, Transaction } from '@codemirror/state'
import { EditorView, keymap, drawSelection, highlightActiveLine, lineNumbers, dropCursor, placeholder, rectangularSelection, crosshairCursor } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { markdown, markdownLanguage } from '@codemirror/lang-markdown'
import { languages } from '@codemirror/language-data'
import { syntaxHighlighting, HighlightStyle, indentOnInput, bracketMatching, codeFolding, foldGutter } from '@codemirror/language'
import { searchKeymap, highlightSelectionMatches, search } from '@codemirror/search'
import { TAG_PREFIX } from '../lib/tags'
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap, type CompletionContext } from '@codemirror/autocomplete'
import { tags as t } from '@lezer/highlight'
import { t as tr } from '../lib/i18n'
import { editorKeymap } from '../lib/commands'

const mdHighlight = HighlightStyle.define([
  { tag: t.heading1, fontSize: '1.6em', fontWeight: '700', color: 'var(--md-heading)' },
  { tag: t.heading2, fontSize: '1.4em', fontWeight: '700', color: 'var(--md-heading)' },
  { tag: t.heading3, fontSize: '1.2em', fontWeight: '600', color: 'var(--md-heading)' },
  { tag: [t.heading4, t.heading5, t.heading6], fontWeight: '600', color: 'var(--md-heading)' },
  { tag: t.strong, fontWeight: '700' },
  { tag: t.emphasis, fontStyle: 'italic' },
  { tag: t.strikethrough, textDecoration: 'line-through' },
  { tag: [t.link, t.url], color: 'var(--accent)' },
  { tag: t.monospace, fontFamily: 'var(--font-mono)', color: 'var(--md-code)' },
  { tag: t.quote, color: 'var(--text-muted)', fontStyle: 'italic' },
  { tag: [t.processingInstruction, t.meta, t.contentSeparator], color: 'var(--text-faint)' },
  { tag: t.list, color: 'var(--accent)' },
  { tag: t.keyword, color: 'var(--syn-keyword)' },
  { tag: [t.string, t.special(t.string)], color: 'var(--syn-string)' },
  { tag: [t.number, t.bool, t.null], color: 'var(--syn-number)' },
  { tag: t.comment, color: 'var(--text-faint)', fontStyle: 'italic' },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: 'var(--syn-func)' },
  { tag: [t.typeName, t.className], color: 'var(--syn-type)' },
  { tag: [t.propertyName, t.attributeName], color: 'var(--syn-prop)' },
])

const baseTheme = EditorView.theme({
  '&': { height: '100%', color: 'var(--text)', backgroundColor: 'transparent', fontSize: 'var(--text-size)' },
  '.cm-scroller': { fontFamily: 'var(--font-text)', lineHeight: 'var(--line-height)', overflow: 'auto' },
  '.cm-content': { maxWidth: 'var(--readable-width)', margin: '0', padding: '24px 32px 40vh', caretColor: 'var(--accent)' },
  '.cm-cursor': { borderLeftColor: 'var(--accent)', borderLeftWidth: '2px' },
  '&.cm-focused': { outline: 'none' },
  '.cm-activeLine': { backgroundColor: 'var(--active-line)' },
  '.cm-selectionBackground, &.cm-focused .cm-selectionBackground, ::selection': { backgroundColor: 'var(--selection) !important' },
  '.cm-gutters': { backgroundColor: 'transparent', border: 'none', color: 'var(--text-faint)', fontFamily: 'var(--font-mono)' },
  '.cm-panels': { backgroundColor: 'var(--bg-secondary)', color: 'var(--text)', borderColor: 'var(--border)' },
  // 搜索/替换面板：默认浏览器白底 + 继承的浅色文字会看不清，统一用主题色
  '.cm-panels .cm-textfield': {
    backgroundColor: 'var(--bg)', color: 'var(--text)', border: '1px solid var(--border)', borderRadius: '3px',
  },
  '.cm-panels .cm-textfield:focus': { outline: 'none', borderColor: 'var(--accent)' },
  '.cm-panels .cm-textfield::placeholder': { color: 'var(--text-faint)' },
  '.cm-panels .cm-button': {
    backgroundImage: 'none', backgroundColor: 'var(--bg-tertiary)', color: 'var(--text)',
    border: '1px solid var(--border)', borderRadius: '3px',
  },
  '.cm-panels .cm-button:hover': { backgroundColor: 'var(--bg-hover)' },
  '.cm-panels .cm-button:active': { backgroundImage: 'none', backgroundColor: 'var(--bg-hover)' },
  '.cm-panel.cm-search [name=close]': { color: 'var(--text-muted)' },
  '.cm-searchMatch': { backgroundColor: 'var(--search-hit)' },
  '.cm-foldPlaceholder': { backgroundColor: 'var(--bg-secondary)', border: '1px solid var(--border)', color: 'var(--text-muted)' },
  '.cm-tooltip': { backgroundColor: 'var(--bg-secondary)', border: '1px solid var(--border)', color: 'var(--text)' },
  '.cm-tooltip-autocomplete ul li[aria-selected]': { backgroundColor: 'var(--accent)', color: 'var(--on-accent)' },
})

export interface EditorProps {
  content: string
  version: number // 外部（磁盘）变更时递增，触发替换文档
  showLineNumbers: boolean
  wordWrap: boolean
  jump?: { line: number; nonce: number }
  getNoteNames: () => string[]
  getTags?: () => string[]
  onChange: (text: string) => void
  onPasteFiles: (files: File[]) => Promise<string | null>
  onScrollLine?: (line: number) => void
  onReady?: (view: EditorView) => void
  onEscape?: () => void // Esc（未被搜索/补全等消费时）
  onCursor?: (c: CursorInfo) => void // 光标/选区变化
}

// 状态栏用的光标信息：行列均从 1 开始，col 按字符计
export interface CursorInfo { line: number; col: number; selChars: number; ranges: number }

function cursorInfo(state: EditorState): CursorInfo {
  const sel = state.selection
  const head = sel.main.head
  const line = state.doc.lineAt(head)
  const selChars = sel.ranges.reduce((n, r) => n + (r.to - r.from), 0)
  return { line: line.number, col: head - line.from + 1, selChars, ranges: sel.ranges.length }
}

export default function Editor(props: EditorProps) {
  const host = useRef<HTMLDivElement>(null)
  const viewRef = useRef<EditorView | null>(null)
  const propsRef = useRef(props)
  propsRef.current = props
  const gutter = useRef(new Compartment())
  const wrapping = useRef(new Compartment())
  // 行号开启时同时显示折叠箭头
  const gutters = (on: boolean) => (on ? [lineNumbers(), foldGutter()] : [])

  useEffect(() => {
    const wikiComplete = (ctx: CompletionContext) => {
      const m = ctx.matchBefore(/\[\[[^\]\n]*/)
      if (!m) return null
      return {
        from: m.from + 2,
        options: propsRef.current.getNoteNames().map((n) => ({ label: n, apply: n + ']]', type: 'text' })),
        validFor: /^[^\]\n]*$/,
      }
    }
    // #标签 补全：# 后至少输入一个字符才弹出，避免干扰行首标题
    const tagComplete = (ctx: CompletionContext) => {
      const m = ctx.matchBefore(/#[\p{L}\p{N}_/-]*/u)
      if (!m || (m.to - m.from < 2 && !ctx.explicit)) return null
      if (m.from > 0 && !TAG_PREFIX.test(ctx.state.sliceDoc(m.from - 1, m.from))) return null
      const tags = propsRef.current.getTags?.() ?? []
      if (!tags.length) return null
      return { from: m.from + 1, options: tags.map((t) => ({ label: t, type: 'keyword' })), validFor: /^[\p{L}\p{N}_/-]*$/u }
    }
    const pasteHandler = EditorView.domEventHandlers({
      paste(ev, view) {
        const files = [...(ev.clipboardData?.files ?? [])]
        if (!files.length) return false
        ev.preventDefault()
        propsRef.current.onPasteFiles(files).then((ins) => ins && view.dispatch(view.state.replaceSelection(ins)))
        return true
      },
      drop(ev, view) {
        const files = [...(ev.dataTransfer?.files ?? [])]
        if (!files.length) return false
        ev.preventDefault()
        const pos = view.posAtCoords({ x: ev.clientX, y: ev.clientY }) ?? view.state.selection.main.head
        propsRef.current.onPasteFiles(files).then((ins) => ins && view.dispatch({ changes: { from: pos, insert: ins } }))
        return true
      },
      scroll(_ev, view) {
        const cb = propsRef.current.onScrollLine
        if (!cb) return
        const top = view.lineBlockAtHeight(view.scrollDOM.scrollTop)
        cb(view.state.doc.lineAt(top.from).number - 1)
      },
    })

    const state = EditorState.create({
      doc: props.content,
      extensions: [
        gutter.current.of(gutters(props.showLineNumbers)),
        EditorState.allowMultipleSelections.of(true),
        codeFolding(),
        history(),
        drawSelection(),
        dropCursor(),
        // 列选择：Alt+左键拖动（CM 默认），或 Shift+右键拖动（Sublime 风格，Linux 上 Alt+拖动常被窗口管理器占用）
        rectangularSelection({ eventFilter: (e) => (e.altKey && e.button === 0) || (e.shiftKey && e.button === 2) }),
        EditorView.domEventHandlers({ contextmenu: (e) => { if (!e.shiftKey) return false; e.preventDefault(); return true } }),
        crosshairCursor(),
        indentOnInput(),
        bracketMatching(),
        closeBrackets(),
        highlightActiveLine(),
        highlightSelectionMatches(),
        search({ top: true }),
        autocompletion({ override: [wikiComplete, tagComplete], icons: false }),
        markdown({ base: markdownLanguage, codeLanguages: languages, addKeymap: true }),
        syntaxHighlighting(mdHighlight),
        wrapping.current.of(props.wordWrap ? EditorView.lineWrapping : []),
        placeholder(tr('editorPlaceholder')),
        // 自定义/格式快捷键放在 defaultKeymap 之前，避免 Mod-i 等被默认命令抢走
        keymap.of([...closeBracketsKeymap, ...formatKeymap, ...editorKeymap(), ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...completionKeymap, indentWithTab,
          { key: 'Escape', run: () => { const f = propsRef.current.onEscape; f?.(); return !!f } }]),
        baseTheme,
        pasteHandler,
        EditorView.updateListener.of((u) => {
          // 来自另一侧分屏的同步更新不再回传
          if (u.docChanged && !u.transactions.some((tr) => tr.annotation(Transaction.remote))) propsRef.current.onChange(u.state.doc.toString())
          if (u.docChanged || u.selectionSet) propsRef.current.onCursor?.(cursorInfo(u.state))
        }),
      ],
    })
    const view = new EditorView({ state, parent: host.current! })
    viewRef.current = view
    props.onReady?.(view)
    props.onCursor?.(cursorInfo(view.state))
    return () => view.destroy()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // 磁盘内容变化
  useEffect(() => {
    const view = viewRef.current
    if (!view || props.version === 0) return
    const cur = view.state.doc.toString()
    if (cur !== props.content) view.dispatch({ changes: { from: 0, to: cur.length, insert: props.content } })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.version])

  // 同一文件在另一侧分屏被编辑：按最小差异同步，保留本编辑器的光标，且不进入本编辑器的撤销历史
  useEffect(() => {
    const view = viewRef.current
    if (!view) return
    const cur = view.state.doc.toString()
    const next = props.content
    if (cur === next) return
    const max = Math.min(cur.length, next.length)
    let a = 0
    while (a < max && cur.charCodeAt(a) === next.charCodeAt(a)) a++
    let b = 0
    while (b < max - a && cur.charCodeAt(cur.length - 1 - b) === next.charCodeAt(next.length - 1 - b)) b++
    view.dispatch({
      changes: { from: a, to: cur.length - b, insert: next.slice(a, next.length - b) },
      annotations: [Transaction.addToHistory.of(false), Transaction.remote.of(true)],
    })
  }, [props.content])

  useEffect(() => {
    viewRef.current?.dispatch({ effects: gutter.current.reconfigure(gutters(props.showLineNumbers)) })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.showLineNumbers])

  useEffect(() => {
    viewRef.current?.dispatch({ effects: wrapping.current.reconfigure(props.wordWrap ? EditorView.lineWrapping : []) })
  }, [props.wordWrap])

  useEffect(() => {
    const view = viewRef.current
    if (!view || !props.jump) return
    const line = view.state.doc.line(Math.min(Math.max(1, props.jump.line), view.state.doc.lines))
    view.dispatch({ selection: EditorSelection.cursor(line.from), effects: EditorView.scrollIntoView(line.from, { y: 'center' }) })
    view.focus()
  }, [props.jump])

  return <div className="editor" ref={host} />
}

// ---- 格式化快捷键：Ctrl+Shift+B 加粗（Ctrl+B 用于切换侧边栏） / Ctrl+I 斜体 / Ctrl+K 链接 / Ctrl+Shift+X 删除线
export function wrap(mark: string, after = mark) {
  return (view: EditorView) => {
    view.dispatch(view.state.changeByRange((range) => {
      const text = view.state.sliceDoc(range.from, range.to)
      if (text.startsWith(mark) && text.endsWith(after) && text.length >= mark.length + after.length) {
        const inner = text.slice(mark.length, text.length - after.length)
        return { changes: { from: range.from, to: range.to, insert: inner }, range: EditorSelection.range(range.from, range.from + inner.length) }
      }
      return {
        changes: [{ from: range.from, insert: mark }, { from: range.to, insert: after }],
        range: EditorSelection.range(range.from + mark.length, range.to + mark.length),
      }
    }))
    return true
  }
}
const formatKeymap = [
  { key: 'Mod-Shift-b', run: wrap('**') },
  { key: 'Mod-i', run: wrap('*') },
  { key: 'Mod-Shift-x', run: wrap('~~') },
  { key: 'Mod-`', run: wrap('`') },
  { key: 'Mod-k', run: wrap('[', '](url)') },
]
