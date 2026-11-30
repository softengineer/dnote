import { useEffect, useState } from 'react'
import { FilePlus2, FileOutput, Trash2 } from 'lucide-react'
import type { InboxItem } from '../types'
import { formatDate } from '../lib/date'
import { t } from '../lib/i18n'

interface Props {
  folder: string
  nonce: number // vault 内文件变化时递增，触发重新加载
  activePath: string | null
  onOpen: (path: string, newTab: boolean) => void
  onNew: () => void
  onPromote: (path: string) => void
  onDiscard: (path: string) => void
}

export default function InboxPanel({ folder, nonce, activePath, onOpen, onNew, onPromote, onDiscard }: Props) {
  const [items, setItems] = useState<InboxItem[]>([])

  useEffect(() => {
    let alive = true
    window.api.inboxList(folder).then((r) => alive && setItems(r)).catch(() => alive && setItems([]))
    return () => { alive = false }
  }, [folder, nonce])

  const today = formatDate(new Date(), 'YYYY-MM-DD')
  const when = (ms: number) => {
    const d = new Date(ms)
    return formatDate(d, formatDate(d, 'YYYY-MM-DD') === today ? 'HH:mm' : 'MM-DD HH:mm')
  }

  return (
    <div className="panel">
      <div className="panel-header">
        <span>{t('inbox')}</span>
        <div className="panel-actions">
          <button className="icon-btn" title={t('newScratch') + ' (Ctrl+Shift+N)'} onClick={onNew}><FilePlus2 size={15} /></button>
        </div>
      </div>
      <div className="list inbox-list">
        {items.map((it) => (
          <div key={it.path} className={`list-item inbox-item ${activePath === it.path ? 'active' : ''}`} title={it.path}
            onClick={(e) => onOpen(it.path, e.ctrlKey || e.metaKey)} onAuxClick={(e) => e.button === 1 && onOpen(it.path, true)}>
            <span className={`name ${it.preview ? '' : 'faint'}`}>{it.preview || t('emptyScratch')}</span>
            <span className="date">{when(it.mtime)}</span>
            <span className="inbox-actions">
              <button className="icon-btn" title={t('promote')} onClick={(e) => { e.stopPropagation(); onPromote(it.path) }}><FileOutput size={14} /></button>
              <button className="icon-btn" title={t('discard')} onClick={(e) => { e.stopPropagation(); onDiscard(it.path) }}><Trash2 size={14} /></button>
            </span>
          </div>
        ))}
        {!items.length && <div className="empty">{t('noScratch')}</div>}
      </div>
    </div>
  )
}
