// 标签解析：frontmatter 的 tags/tag 字段 + 正文 #标签（跳过代码块与行内代码）。
// 规则需与 electron/main.cjs（extractTags）和 cli/main.go 保持一致。

/** # 前允许出现的字符（行首、空白、常见标点）；排除 ( [ / & 等，避免把 [x](#anchor)、URL 片段、&#123; 当成标签 */
export const TAG_PREFIX = /[\s,.;:!?，。、；：！？（【「『"'*>]/
/** 标签本体：字母（含中文）、数字、_ - /；/ 表示层级，如 #工作/会议 */
export const TAG_BODY = /^[\p{L}\p{N}_/-]+/u

export function cleanTag(s: string) {
  return s.trim().replace(/^["']|["']$/g, '').replace(/^#/, '').replace(/^\/+|\/+$/g, '')
}
/** 纯数字（如 #123）不算标签 */
export const isValidTag = (t: string) => !!t && !/^[\d/]+$/.test(t)

const FM_RE = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/

export function frontmatterTags(fm: string): string[] {
  const out: string[] = []
  const lines = fm.split(/\r?\n/)
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^tags?\s*:\s*(.*)$/i)
    if (!m) continue
    const v = m[1].trim()
    if (v) out.push(...v.replace(/^\[|\]$/g, '').split(/[,，\s]+/))
    else while (i + 1 < lines.length && /^\s*-\s+/.test(lines[i + 1])) out.push(lines[++i].replace(/^\s*-\s+/, ''))
  }
  return out.map(cleanTag).filter(isValidTag)
}

export function extractTags(text: string): string[] {
  const m = text.match(FM_RE)
  const out = m ? frontmatterTags(m[1]) : []
  let fence = ''
  for (const line of (m ? text.slice(m[0].length) : text).split(/\r?\n/)) {
    const f = line.match(/^\s*(`{3,}|~{3,})/)
    if (f) { if (!fence) fence = f[1][0]; else if (f[1][0] === fence) fence = ''; continue }
    if (fence) continue
    const s = line.replace(/`[^`]*`/g, ' ')
    for (let i = s.indexOf('#'); i >= 0; i = s.indexOf('#', i + 1)) {
      if (i > 0 && !TAG_PREFIX.test(s[i - 1])) continue
      const b = s.slice(i + 1).match(TAG_BODY)
      const t = b && cleanTag(b[0])
      if (t && isValidTag(t)) out.push(t)
    }
  }
  return [...new Set(out)]
}

/** 往笔记的 frontmatter 里追加标签（没有 frontmatter 则新建） */
export function addTags(text: string, tags: string[]) {
  const m = text.match(FM_RE)
  if (!m) return tags.length ? `---\ntags: [${tags.join(', ')}]\n---\n` + text : text
  const existing = frontmatterTags(m[1])
  const add = tags.filter((t) => !existing.includes(t))
  if (!add.length) return text
  const lines = m[1].split(/\r?\n/)
  const i = lines.findIndex((l) => /^tags?\s*:/i.test(l))
  if (i < 0) lines.push(`tags: [${add.join(', ')}]`)
  else if (/^tags?\s*:\s*$/i.test(lines[i])) {
    let j = i + 1
    while (j < lines.length && /^\s*-\s+/.test(lines[j])) j++
    lines.splice(j, 0, ...add.map((t) => `  - ${t}`))
  } else lines[i] = `tags: [${[...existing, ...add].join(', ')}]`
  return `---\n${lines.join('\n')}\n---\n` + text.slice(m[0].length)
}
