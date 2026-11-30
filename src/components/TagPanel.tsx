import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronRight, ChevronsDownUp, FileText, Hash } from 'lucide-react'
import type { TagIndex } from '../types'
import { t } from '../lib/i18n'

interface Props {
  index: TagIndex
  activePath: string | null
  focus: { tag: string; nonce: number } | null // 从预览点击标签时定位
  onOpen: (path: string, newTab: boolean) => void
}

interface TagNode { name: string; full: string; children: TagNode[]; files: string[]; count: number }

const stemOf = (p: string) => p.split('/').pop()!.replace(/\.(md|markdown)$/i, '')
const cmp = (a: string, b: string) => a.localeCompare(b, 'zh-CN', { numeric: true })

/** 按 / 拆成层级树；count 为该标签及子标签下的文章数（去重） */
function buildTree(index: TagIndex): TagNode[] {
  const root: TagNode = { name: '', full: '', children: [], files: [], count: 0 }
  for (const [tag, files] of Object.entries(index)) {
    let node = root
    const parts = tag.split('/').filter(Boolean)
    parts.forEach((part, i) => {
      const full = parts.slice(0, i + 1).join('/')
      let child = node.children.find((c) => c.full.toLowerCase() === full.toLowerCase())
      if (!child) node.children.push((child = { name: part, full, children: [], files: [], count: 0 }))
      node = child
    })
    node.files.push(...files.filter((f) => !node.files.includes(f)))
  }
  const finish = (n: TagNode): Set<string> => {
    const all = new Set(n.files)
    for (const c of n.children) finish(c).forEach((f) => all.add(f))
    n.count = all.size
    n.children.sort((a, b) => cmp(a.name, b.name))
    n.files.sort((a, b) => cmp(stemOf(a), stemOf(b)))
    return all
  }
  finish(root)
  return root.children
}

export default function TagPanel({ index, activePath, focus, onOpen }: Props) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [filter, setFilter] = useState('')
  const [selected, setSelected] = useState<string | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const tree = useMemo(() => buildTree(index), [index])

  // 定位到指定标签：展开其所有上级并滚动到可见
  useEffect(() => {
    if (!focus) return
    const parts = focus.tag.split('/').filter(Boolean)
    const real = Object.keys(index).find((k) => k.toLowerCase() === focus.tag.toLowerCase()) ?? focus.tag
    setFilter('')
    setSelected(real)
    setExpanded((s) => { const n = new Set(s); parts.forEach((_, i) => n.add(real.split('/').slice(0, i + 1).join('/'))); return n })
    setTimeout(() => listRef.current?.querySelector('.tag-row.selected')?.scrollIntoView({ block: 'nearest' }), 0)
  }, [focus, index])

  const toggle = (full: string) => {
    setSelected(full)
    setExpanded((s) => { const n = new Set(s); if (n.has(full)) n.delete(full); else n.add(full); return n })
  }

  const q = filter.trim().toLowerCase()
  const flat = useMemo(() => {
    if (!q) return null
    const out: TagNode[] = []
    const walk = (ns: TagNode[]) => ns.forEach((n) => { if (n.full.toLowerCase().includes(q)) out.push(n); walk(n.children) })
    walk(tree)
    return out
  }, [tree, q])

  const renderNode = (n: TagNode, depth: number, label = n.name) => {
    const open = expanded.has(n.full)
    return (
      <div key={n.full}>
        <div className={`tree-item tag-row ${selected === n.full ? 'selected' : ''}`} style={{ paddingLeft: 6 + depth * 14 }} onClick={() => toggle(n.full)}>
          <ChevronRight size={14} className={`chev ${open ? 'open' : ''}`} />
          <Hash size={14} />
          <span className="name">{label}</span>
          <span className="tag-count">{n.count}</span>
        </div>
        {open && (
          <>
            {!flat && n.children.map((c) => renderNode(c, depth + 1))}
            {n.files.map((f) => (
              <div key={f} className={`tree-item ${activePath === f ? 'active' : ''}`} style={{ paddingLeft: 6 + (depth + 1) * 14 + 14 }}
                title={f} onClick={(e) => onOpen(f, e.ctrlKey || e.metaKey)} onAuxClick={(e) => e.button === 1 && onOpen(f, true)}>
                <FileText size={14} />
                <span className="name">{stemOf(f)}</span>
              </div>
            ))}
          </>
        )}
      </div>
    )
  }

  return (
    <div className="panel">
      <div className="panel-header">
        <span>{t('tags')}</span>
        <div className="panel-actions">
          <button className="icon-btn" title={t('collapseAll')} onClick={() => setExpanded(new Set())}><ChevronsDownUp size={15} /></button>
        </div>
      </div>
      <div className="search-box">
        <input className="input" placeholder={t('filterTags')} value={filter} onChange={(e) => setFilter(e.target.value)} />
      </div>
      <div className="tree" ref={listRef}>
        {(flat ?? tree).map((n) => renderNode(n, 0, flat ? n.full : n.name))}
        {!tree.length && <div className="empty">{t('noTags')}</div>}
      </div>
    </div>
  )
}
