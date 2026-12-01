import { useEffect, useRef, useState } from 'react'
import { ChevronRight, FileText, Folder, FolderOpen, Image as ImageIcon, File, FilePlus, FolderPlus, ChevronsDownUp } from 'lucide-react'
import type { TreeNode } from '../types'
import { isImage, isMarkdown } from '../lib/paths'
import { t } from '../lib/i18n'

interface Props {
  tree: TreeNode[]
  activePath: string | null
  onOpen: (path: string, newTab: boolean) => void
  onContext: (node: TreeNode | null, selected: string[]) => void
  onMove: (from: string[], toDir: string) => void
  onDelete: (paths: string[]) => void
  onNewNote: (dir: string) => void
  onNewFolder: (dir: string) => void
  expanded: Set<string>
  setExpanded: (s: Set<string>) => void
  pagedFolder?: string // 该目录下的文件分页显示（草稿目录），每次显示 PAGE 个
}

const PAGE = 10

export default function FileTree(p: Props) {
  const [dropTarget, setDropTarget] = useState<string | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const revealed = useRef<string | null>(null)
  const [limits, setLimits] = useState<Record<string, number>>({})
  const paged = (p.pagedFolder ?? '').replace(/^\/+|\/+$/g, '')
  // 多选：Ctrl/Cmd 点击切换，Shift 点击按可见顺序连选
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const anchor = useRef<string | null>(null)
  const visible: string[] = [] // 本次渲染的可见条目顺序，供 Shift 连选

  // 树变化后去掉已不存在的选中项
  useEffect(() => {
    setSelected((sel) => {
      if (!sel.size) return sel
      const all = new Set<string>()
      const walk = (ns: TreeNode[]) => ns.forEach((n) => { all.add(n.path); if (n.children) walk(n.children) })
      walk(p.tree)
      const next = new Set([...sel].filter((x) => all.has(x)))
      return next.size === sel.size ? sel : next
    })
  }, [p.tree])

  /** 处理点击选择；返回 true 表示是多选操作（不再执行打开/展开） */
  const select = (e: React.MouseEvent, path: string) => {
    if (e.shiftKey && anchor.current && visible.includes(anchor.current)) {
      const [a, b] = [visible.indexOf(anchor.current), visible.indexOf(path)].sort((x, y) => x - y)
      setSelected(new Set(visible.slice(a, b + 1)))
      return true
    }
    if (e.ctrlKey || e.metaKey) {
      const next = new Set(selected)
      if (next.has(path)) next.delete(path)
      else next.add(path)
      setSelected(next)
      anchor.current = path
      return true
    }
    setSelected(new Set([path]))
    anchor.current = path
    return false
  }

  // 拖动的条目在选中集合内时拖动整个选区
  const dragStart = (e: React.DragEvent, path: string) => {
    const list = selected.has(path) ? [...selected] : [path]
    e.dataTransfer.setData('text/dnote-path', JSON.stringify(list))
  }

  const context = (e: React.MouseEvent, n: TreeNode) => {
    e.preventDefault(); e.stopPropagation()
    let list = [...selected]
    if (!selected.has(n.path)) { list = [n.path]; setSelected(new Set(list)); anchor.current = n.path }
    p.onContext(n, list)
  }

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') setSelected(new Set())
    else if (e.key === 'Delete' && selected.size) { e.preventDefault(); p.onDelete([...selected]) }
    else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') { e.preventDefault(); setSelected(new Set(visible)) }
  }

  // 当前文件变化时滚动到可见位置；每个文件只滚动一次，避免用户手动展开其他目录时被拉回
  useEffect(() => {
    if (!p.activePath || revealed.current === p.activePath) return
    const el = rootRef.current?.querySelector<HTMLElement>('.tree-item.file.active')
    if (!el) return // 目录可能尚未展开 / 树尚未加载，等下次渲染
    el.scrollIntoView({ block: 'nearest' })
    revealed.current = p.activePath
  }, [p.activePath, p.expanded, p.tree])

  const toggle = (path: string) => {
    const s = new Set(p.expanded)
    if (s.has(path)) s.delete(path)
    else s.add(path)
    p.setExpanded(s)
  }

  const dropProps = (dir: string) => ({
    onDragOver: (e: React.DragEvent) => { if (e.dataTransfer.types.includes('text/dnote-path')) { e.preventDefault(); e.stopPropagation(); setDropTarget(dir) } },
    onDragLeave: () => setDropTarget((d) => (d === dir ? null : d)),
    onDrop: (e: React.DragEvent) => {
      e.preventDefault(); e.stopPropagation(); setDropTarget(null)
      const raw = e.dataTransfer.getData('text/dnote-path')
      if (!raw) return
      let from: string[]
      try { from = JSON.parse(raw) } catch { from = [raw] }
      if (from.length) p.onMove(from, dir)
    },
  })

  const render = (nodes: TreeNode[], depth: number): React.ReactNode =>
    nodes.map((n) => {
      const pad = { paddingLeft: 8 + depth * 14 }
      visible.push(n.path)
      const sel = selected.has(n.path) ? 'selected' : ''
      if (n.type === 'dir') {
        const open = p.expanded.has(n.path)
        return (
          <div key={n.path}>
            <div
              className={`tree-item dir ${sel} ${dropTarget === n.path ? 'drop' : ''}`}
              style={pad}
              draggable
              onDragStart={(e) => dragStart(e, n.path)}
              onClick={(e) => { if (!select(e, n.path)) toggle(n.path) }}
              onContextMenu={(e) => context(e, n)}
              {...dropProps(n.path)}
            >
              <ChevronRight size={14} className={`chev ${open ? 'open' : ''}`} />
              {open ? <FolderOpen size={15} /> : <Folder size={15} />}
              <span className="name">{n.name}</span>
            </div>
            {open && n.children && renderChildren(n.path, n.children, depth + 1)}
          </div>
        )
      }
      const Icon = isMarkdown(n.path) ? FileText : isImage(n.path) ? ImageIcon : File
      return (
        <div
          key={n.path}
          className={`tree-item file ${sel} ${p.activePath === n.path ? 'active' : ''}`}
          style={pad}
          title={n.path}
          draggable
          onDragStart={(e) => dragStart(e, n.path)}
          onClick={(e) => { if (!select(e, n.path)) p.onOpen(n.path, false) }}
          onAuxClick={(e) => e.button === 1 && p.onOpen(n.path, true)}
          onContextMenu={(e) => context(e, n)}
        >
          <span className="chev-space" />
          <Icon size={15} />
          <span className="name">{isMarkdown(n.name) ? n.name.replace(/\.(md|markdown)$/i, '') : n.name}</span>
        </div>
      )
    })

  // 草稿目录：子目录全部显示，文件只显示前 limit 个，点击“更多”再加载 PAGE 个
  const renderChildren = (dir: string, nodes: TreeNode[], depth: number): React.ReactNode => {
    if (!paged || dir !== paged) return render(nodes, depth)
    const dirs = nodes.filter((n) => n.type === 'dir')
    const files = nodes.filter((n) => n.type === 'file')
    const limit = limits[dir] ?? PAGE
    const rest = files.length - limit
    return (<>
      {render(dirs, depth)}
      {render(files.slice(0, limit), depth)}
      {rest > 0 && (
        <div className="tree-item tree-more" style={{ paddingLeft: 8 + depth * 14 }}
          onClick={() => setLimits((l) => ({ ...l, [dir]: limit + PAGE }))}>
          <span className="chev-space" />
          <span className="name">{t('showMore', { n: rest })}</span>
        </div>
      )}
    </>)
  }

  return (
    <div className="panel" ref={rootRef}>
      <div className="panel-header">
        <span>{t('files')}</span>
        <div className="panel-actions">
          <button className="icon-btn" title={t('newNote')} onClick={() => p.onNewNote('')}><FilePlus size={15} /></button>
          <button className="icon-btn" title={t('newFolder')} onClick={() => p.onNewFolder('')}><FolderPlus size={15} /></button>
          <button className="icon-btn" title={t('collapseAll')} onClick={() => p.setExpanded(new Set())}><ChevronsDownUp size={15} /></button>
        </div>
      </div>
      <div
        className={`tree ${dropTarget === '' ? 'drop' : ''}`}
        tabIndex={-1}
        onKeyDown={onKeyDown}
        onClick={(e) => { if (e.target === e.currentTarget) setSelected(new Set()) }}
        onContextMenu={(e) => { e.preventDefault(); setSelected(new Set()); p.onContext(null, []) }}
        {...dropProps('')}
      >
        {renderChildren('', p.tree, 0)}
        {!p.tree.length && <div className="empty">{t('emptyTree')}</div>}
      </div>
    </div>
  )
}
