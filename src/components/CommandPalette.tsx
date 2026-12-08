import { useEffect, useMemo, useRef, useState } from 'react'
import { t } from '../lib/i18n'
import { fuzzy } from '../lib/fuzzy'

export interface PaletteItem { id: string; label: string; hint?: string; indent?: number }

interface Props {
  items: PaletteItem[]
  placeholder: string
  onPick: (id: string) => void
  onClose: () => void
}

/** 通用选择器：命令面板 / 跳转到标题 */
export default function CommandPalette({ items, placeholder, onPick, onClose }: Props) {
  const [q, setQ] = useState('')
  const [sel, setSel] = useState(0)
  const list = useRef<HTMLDivElement>(null)

  const shown = useMemo(() => {
    if (!q) return items
    return items
      .map((it) => ({ it, s: fuzzy(q, it.label) }))
      .filter((x) => x.s >= 0)
      .sort((a, b) => b.s - a.s)
      .map((x) => x.it)
  }, [q, items])

  useEffect(() => setSel(0), [q])
  useEffect(() => { list.current?.children[sel]?.scrollIntoView({ block: 'nearest' }) }, [sel])

  const choose = (i: number) => {
    const it = shown[i]
    onClose()
    if (it) onPick(it.id)
  }
  const n = Math.max(shown.length, 1)

  return (
    <div className="modal-backdrop top" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal switcher">
        <input
          autoFocus
          className="input big"
          placeholder={placeholder}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') { e.preventDefault(); setSel((s) => (s + 1) % n) }
            else if (e.key === 'ArrowUp') { e.preventDefault(); setSel((s) => (s - 1 + n) % n) }
            else if (e.key === 'Enter') { e.preventDefault(); choose(sel) }
            else if (e.key === 'Escape') { e.preventDefault(); onClose() }
          }}
        />
        <div className="switcher-list" ref={list}>
          {shown.map((it, i) => (
            <div key={it.id} className={`switcher-item ${i === sel ? 'sel' : ''}`} onMouseEnter={() => setSel(i)} onClick={() => choose(i)}
              style={it.indent ? { paddingLeft: 10 + it.indent * 14 } : undefined}>
              <span className="name">{it.label}</span>
              {it.hint && <span className="dir">{it.hint}</span>}
            </div>
          ))}
          {!shown.length && <div className="switcher-item">{t('paletteEmpty')}</div>}
        </div>
      </div>
    </div>
  )
}
