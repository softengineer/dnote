// Sublime 风格的编辑器命令（纯 CodeMirror 操作，不依赖 React）
import { EditorSelection, type ChangeSpec, type EditorState, type SelectionRange } from '@codemirror/state'
import type { EditorView } from '@codemirror/view'
import { ensureSyntaxTree, syntaxTree } from '@codemirror/language'
import { openSearchPanel, setSearchQuery, SearchQuery, getSearchQuery } from '@codemirror/search'

type Cmd = (view: EditorView) => boolean

/** 选区覆盖的行号范围 [a, b] */
function lineSpan(state: EditorState, r: SelectionRange) {
  const a = state.doc.lineAt(r.from).number
  let b = state.doc.lineAt(r.to).number
  // 选区恰好结束在下一行行首时不算这一行
  if (b > a && r.to === state.doc.line(b).from) b--
  return [a, b] as const
}

/** 合并行：把选中的各行（或当前行与下一行）连成一行，中间留一个空格 */
export const joinLines: Cmd = (view) => {
  const { state } = view
  const done = new Set<number>()
  const changes: ChangeSpec[] = []
  for (const r of state.selection.ranges) {
    const [a, b0] = lineSpan(state, r)
    const b = a === b0 ? Math.min(a + 1, state.doc.lines) : b0
    for (let n = a; n < b; n++) {
      if (done.has(n)) continue
      done.add(n)
      const cur = state.doc.line(n), next = state.doc.line(n + 1)
      const lead = /^\s*/.exec(next.text)![0].length
      const trail = cur.text.length - cur.text.trimEnd().length
      const sep = cur.text.trim() && next.text.trim() ? ' ' : ''
      changes.push({ from: cur.to - trail, to: next.from + lead, insert: sep })
    }
  }
  if (!changes.length) return false
  view.dispatch(state.update({ changes, scrollIntoView: true, userEvent: 'input' }))
  return true
}

/** 在当前行上方插入一行（保持缩进） */
export const insertLineBefore: Cmd = (view) => {
  const { state } = view
  view.dispatch(state.update(state.changeByRange((r) => {
    const line = state.doc.lineAt(r.from)
    const indent = /^\s*/.exec(line.text)![0]
    return { changes: { from: line.from, insert: indent + state.lineBreak }, range: EditorSelection.cursor(line.from + indent.length) }
  }), { scrollIntoView: true, userEvent: 'input' }))
  return true
}

/** 把每个选区按行拆成多个光标/选区 */
export const splitSelectionIntoLines: Cmd = (view) => {
  const { state } = view
  const ranges: SelectionRange[] = []
  for (const r of state.selection.ranges) {
    if (r.empty) { ranges.push(r); continue }
    const [a, b] = lineSpan(state, r)
    for (let n = a; n <= b; n++) {
      const line = state.doc.line(n)
      ranges.push(EditorSelection.range(Math.max(line.from, r.from), Math.min(line.to, r.to)))
    }
  }
  if (ranges.length === state.selection.ranges.length) return false
  view.dispatch({ selection: EditorSelection.create(ranges, ranges.length - 1) })
  return true
}

/** 扩展到单词 */
export const expandToWord: Cmd = (view) => {
  const { state } = view
  const sel = EditorSelection.create(state.selection.ranges.map((r) => {
    const w = state.wordAt(r.head)
    return w ? EditorSelection.range(Math.min(w.from, r.from), Math.max(w.to, r.to)) : r
  }), state.selection.mainIndex)
  view.dispatch({ selection: sel })
  return true
}

/** 扩展到段落（以空行分隔） */
export const expandToParagraph: Cmd = (view) => {
  const { state } = view
  const blank = (n: number) => !state.doc.line(n).text.trim()
  const sel = EditorSelection.create(state.selection.ranges.map((r) => {
    let [a, b] = lineSpan(state, r)
    while (a > 1 && !blank(a - 1)) a--
    while (b < state.doc.lines && !blank(b + 1)) b++
    return EditorSelection.range(state.doc.line(a).from, state.doc.line(b).to)
  }), state.selection.mainIndex)
  view.dispatch({ selection: sel, scrollIntoView: true })
  return true
}

/** 大小写转换；空选区作用于光标所在单词 */
export type CaseKind = 'upper' | 'lower' | 'title' | 'swap'
const caseFns: Record<CaseKind, (s: string) => string> = {
  upper: (s) => s.toUpperCase(),
  lower: (s) => s.toLowerCase(),
  title: (s) => s.toLowerCase().replace(/(^|[^\p{L}\p{N}'])(\p{L})/gu, (_m, p: string, c: string) => p + c.toUpperCase()),
  swap: (s) => [...s].map((c) => (c === c.toUpperCase() ? c.toLowerCase() : c.toUpperCase())).join(''),
}
export const convertCase = (kind: CaseKind): Cmd => (view) => {
  const { state } = view
  view.dispatch(state.update(state.changeByRange((r) => {
    const w = r.empty ? state.wordAt(r.head) : r
    if (!w) return { range: r }
    const insert = caseFns[kind](state.sliceDoc(w.from, w.to))
    return { changes: { from: w.from, to: w.to, insert }, range: r.empty ? r : EditorSelection.range(w.from, w.from + insert.length) }
  }), { userEvent: 'input' }))
  return true
}

/** 行排列（排序/反转/去重）：作用于选中的行；没有选中内容时作用于整篇 */
function permuteLines(fn: (lines: string[]) => string[]): Cmd {
  return (view) => {
    const { state } = view
    const ranges = state.selection.ranges.filter((r) => !r.empty)
    const blocks = ranges.length
      ? ranges.map((r) => lineSpan(state, r))
      : [[1, state.doc.lines] as const]
    const changes: ChangeSpec[] = []
    for (const [a, b] of blocks) {
      if (b <= a) continue
      const from = state.doc.line(a).from, to = state.doc.line(b).to
      const lines = state.sliceDoc(from, to).split(state.lineBreak)
      const out = fn(lines).join(state.lineBreak)
      if (out !== state.sliceDoc(from, to)) changes.push({ from, to, insert: out })
    }
    if (!changes.length) return false
    view.dispatch(state.update({ changes, userEvent: 'input' }))
    return true
  }
}
const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
export const sortLines = permuteLines((l) => [...l].sort((a, b) => collator.compare(a, b)))
export const sortLinesCaseSensitive = permuteLines((l) => [...l].sort())
export const reverseLines = permuteLines((l) => [...l].reverse())
export const uniqueLines = permuteLines((l) => [...new Set(l)])

/** 删除行尾空白（注意：会去掉 Markdown 两个空格的硬换行） */
export const trimTrailingWhitespace: Cmd = (view) => {
  const { state } = view
  const changes: ChangeSpec[] = []
  for (let n = 1; n <= state.doc.lines; n++) {
    const line = state.doc.line(n)
    const m = /[ \t]+$/.exec(line.text)
    if (m) changes.push({ from: line.from + m.index, to: line.to })
  }
  if (!changes.length) return false
  view.dispatch(state.update({ changes, userEvent: 'input' }))
  return true
}

/** 打开搜索面板并聚焦“替换”输入框 */
export const openReplace: Cmd = (view) => {
  openSearchPanel(view)
  requestAnimationFrame(() => {
    const el = view.dom.querySelector<HTMLInputElement>('.cm-search input[name=replace]')
    el?.focus(); el?.select()
  })
  return true
}

/** 把当前选中文字（或光标处单词）设为搜索词 */
export const useSelectionForFind: Cmd = (view) => {
  const { state } = view
  const r = state.selection.main
  const w = r.empty ? state.wordAt(r.head) : r
  if (!w) return false
  const q = getSearchQuery(state)
  view.dispatch({ effects: setSearchQuery.of(new SearchQuery({ search: state.sliceDoc(w.from, w.to), caseSensitive: q.caseSensitive, regexp: false, wholeWord: q.wholeWord })) })
  return true
}

/** 当前文档的标题列表（用于“跳转到标题”） */
export function listHeadings(state: EditorState) {
  const tree = ensureSyntaxTree(state, state.doc.length, 500) ?? syntaxTree(state)
  const out: { level: number; text: string; line: number }[] = []
  tree.iterate({
    enter(node) {
      const m = /^(ATX|Setext)Heading(\d)$/.exec(node.name)
      if (!m) return
      const line = state.doc.lineAt(node.from)
      const text = m[1] === 'ATX' ? line.text.replace(/^\s*#{1,6}\s*/, '').replace(/\s+#+\s*$/, '') : line.text.trim()
      out.push({ level: Number(m[2]), text, line: line.number })
      return false
    },
  })
  return out
}
