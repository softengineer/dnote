import MarkdownItCtor from 'markdown-it'
import type { MarkdownIt, StateInline } from 'markdown-it'
import hljs from 'highlight.js/lib/common'
import DOMPurify from 'dompurify'
import { TAG_BODY, TAG_PREFIX, cleanTag, frontmatterTags, isValidTag } from './tags'

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

/** [[target#heading|alias]] 与 ![[image.png]] */
function wikilinks(md: MarkdownIt) {
  md.inline.ruler.before('link', 'wikilink', (state: StateInline, silent: boolean) => {
    const src = state.src
    let pos = state.pos
    const embed = src.charCodeAt(pos) === 0x21 /* ! */
    if (embed) pos++
    if (src.slice(pos, pos + 2) !== '[[') return false
    const end = src.indexOf(']]', pos + 2)
    if (end < 0) return false
    const inner = src.slice(pos + 2, end)
    if (!inner || inner.includes('\n')) return false
    if (!silent) {
      const [target, alias] = inner.split('|')
      const tok = state.push(embed ? 'wikiembed' : 'wikilink', '', 0)
      tok.meta = { target: target.trim(), alias: alias?.trim() }
    }
    state.pos = end + 2
    return true
  })
  md.renderer.rules.wikilink = (tokens, idx) => {
    const { target, alias } = tokens[idx].meta as { target: string; alias?: string }
    return `<a class="wikilink" data-wikilink="${escapeHtml(target)}" href="#">${escapeHtml(alias || target)}</a>`
  }
  md.renderer.rules.wikiembed = (tokens, idx) => {
    const { target, alias } = tokens[idx].meta as { target: string; alias?: string }
    if (/\.(png|jpe?g|gif|svg|webp|bmp|avif)$/i.test(target)) {
      const width = alias && /^\d+$/.test(alias) ? ` width="${alias}"` : ''
      return `<img data-wikiembed="${escapeHtml(target)}" alt="${escapeHtml(target)}"${width}>`
    }
    return `<a class="wikilink embed" data-wikilink="${escapeHtml(target)}" href="#">${escapeHtml(alias || target)}</a>`
  }
}

/** - [ ] 任务列表；表格单元格里的 [x] / - [x] 也渲染为复选框 */
function taskLists(md: MarkdownIt) {
  const checkbox = (state: any, line: number | string, idx: number, checked: boolean) => {
    const cb = new state.Token('html_inline', '', 0)
    cb.content = `<input type="checkbox" class="task" data-line="${line}" data-idx="${idx}"${checked ? ' checked' : ''}> `
    return cb
  }
  md.core.ruler.after('inline', 'tasklist', (state) => {
    const toks = state.tokens
    let rowLine: number | undefined
    const perLine = new Map<number, number>() // 同一行里第几个复选框（表格一行可有多个）
    for (let i = 2; i < toks.length; i++) {
      const t = toks[i]
      if (t.type === 'tr_open') rowLine = t.map?.[0]
      if (t.type !== 'inline' || !t.children?.length) continue
      const parent = toks[i - 1].type
      if (parent === 'paragraph_open' && toks[i - 2].type === 'list_item_open') {
        const m = t.content.match(/^\[([ xX])\]\s/)
        if (!m) continue
        const first = t.children[0]
        first.content = first.content.replace(/^\[([ xX])\]\s/, '')
        t.children.unshift(checkbox(state, t.map?.[0] ?? '', 0, m[1] !== ' '))
        toks[i - 2].attrJoin('class', 'task-item')
      } else if ((parent === 'td_open' || parent === 'th_open') && rowLine != null) {
        const first = t.children[0]
        if (first.type !== 'text') continue
        const m = first.content.match(/^(?:[-*+]\s+)?\[([ xX])\](?:\s+|$)/)
        if (!m) continue
        first.content = first.content.slice(m[0].length)
        const idx = perLine.get(rowLine) ?? 0
        perLine.set(rowLine, idx + 1)
        t.children.unshift(checkbox(state, rowLine, idx, m[1] !== ' '))
        toks[i - 1].attrJoin('class', 'task-cell')
      }
    }
  })
}

/** 给块级元素加 data-line，用于分屏滚动同步 */
function sourceLines(md: MarkdownIt) {
  md.core.ruler.push('source_lines', (state) => {
    for (const t of state.tokens) if (t.map && t.nesting === 1) t.attrSet('data-line', String(t.map[0]))
  })
}

/** 标题加 id，方便 [[note#heading]] 跳转 */
function headingIds(md: MarkdownIt) {
  md.core.ruler.push('heading_ids', (state) => {
    const toks = state.tokens
    for (let i = 0; i < toks.length; i++) {
      if (toks[i].type === 'heading_open') toks[i].attrSet('id', slug(toks[i + 1]?.content ?? ''))
    }
  })
}
/** ==高亮== -> <mark> */
function highlightMark(md: MarkdownIt) {
  md.inline.ruler.before('emphasis', 'mark', (state: StateInline, silent: boolean) => {
    const start = state.pos
    if (state.src.slice(start, start + 2) !== '==') return false
    const end = state.src.indexOf('==', start + 2)
    if (end < 0 || end > state.posMax - 2 || end === start + 2) return false
    if (!silent) {
      const max = state.posMax
      state.push('mark_open', 'mark', 1)
      state.pos = start + 2
      state.posMax = end
      state.md.inline.tokenize(state)
      state.posMax = max
      state.push('mark_close', 'mark', -1)
    }
    state.pos = end + 2
    return true
  })
}

/** #标签 -> <a class="tag" data-tag> */
function hashtags(md: MarkdownIt) {
  md.inline.ruler.before('emphasis', 'hashtag', (state: StateInline, silent: boolean) => {
    const pos = state.pos
    if (state.src.charCodeAt(pos) !== 0x23 /* # */) return false
    if (pos > 0 && !TAG_PREFIX.test(state.src[pos - 1])) return false
    const m = state.src.slice(pos + 1, state.posMax).match(TAG_BODY)
    const tag = m && cleanTag(m[0])
    if (!m || !tag || !isValidTag(tag)) return false
    if (!silent) state.push('hashtag', '', 0).meta = { tag }
    state.pos = pos + 1 + m[0].length
    return true
  })
  md.renderer.rules.hashtag = (tokens, idx) => tagChip((tokens[idx].meta as { tag: string }).tag)
}
const tagChip = (tag: string) => `<a class="tag" data-tag="${escapeHtml(tag)}" href="#">#${escapeHtml(tag)}</a>`

export const slug = (s: string) => s.trim().toLowerCase().replace(/[\s]+/g, '-').replace(/[^\p{L}\p{N}_-]/gu, '')

const md: MarkdownIt = new MarkdownItCtor({
  html: true,
  linkify: true,
  breaks: true,
  typographer: false,
  highlight(code, lang) {
    if (lang && hljs.getLanguage(lang)) {
      try { return `<pre class="hljs"><code class="language-${lang}">${hljs.highlight(code, { language: lang, ignoreIllegals: true }).value}</code></pre>` } catch {}
    }
    return `<pre class="hljs"><code>${escapeHtml(code)}</code></pre>`
  },
})
md.use(wikilinks).use(hashtags).use(highlightMark).use(taskLists).use(sourceLines).use(headingIds)

/** 去掉 YAML frontmatter，渲染成 <pre class="frontmatter"> */
function splitFrontmatter(src: string) {
  const m = src.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/)
  if (!m) return { fm: '', body: src, offset: 0 }
  return { fm: m[1], body: src.slice(m[0].length), offset: m[0].split('\n').length - 1 }
}

export function renderMarkdown(src: string) {
  const { fm, body, offset } = splitFrontmatter(src)
  const env = {}
  const tokens = md.parse(body, env)
  if (offset) for (const t of tokens) if (t.map) { t.map[0] += offset; t.map[1] += offset; if (t.attrGet('data-line') != null) t.attrSet('data-line', String(t.map[0])) }
  let html = md.renderer.render(tokens, md.options, env)
  if (fm) {
    const tags = frontmatterTags(fm)
    html = (tags.length ? `<div class="note-tags">${tags.map(tagChip).join('')}</div>` : '') + `<pre class="frontmatter">${escapeHtml(fm)}</pre>` + html
  }
  return DOMPurify.sanitize(html, { ADD_ATTR: ['data-wikilink', 'data-wikiembed', 'data-tag', 'data-line', 'target'], ADD_URI_SAFE_ATTR: ['src'], ALLOWED_URI_REGEXP: /^(?:(?:https?|mailto|dnote|data):|[^a-z]|[a-z+.-]+(?:[^a-z+.\-:]|$))/i })
}

/** 统计字数：中日韩字符按字计，其余按词计 */
export function wordCount(text: string) {
  const cjk = (text.match(/[぀-ヿ㐀-鿿豈-﫿가-힯]/g) ?? []).length
  const words = (text.replace(/[぀-ヿ㐀-鿿豈-﫿가-힯]/g, ' ').match(/[\p{L}\p{N}_'-]+/gu) ?? []).length
  return cjk + words
}
