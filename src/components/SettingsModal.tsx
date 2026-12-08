import { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import type { PluginManifest, Settings } from '../types'
import { THEMES, defaultSettingsFor, localizeDefaults } from '../lib/settings'
import { LANGUAGES, t, type I18nKey } from '../lib/i18n'
import { isBuiltinKey, keyLabel } from '../lib/commands'
import { titleOf } from '../lib/plugins'
import { confirm, toast } from './Dialog'

interface Props {
  settings: Settings
  onChange: (s: Settings) => void
  onClose: () => void
  plugins: { plugins: PluginManifest[]; errors: { id: string; error: string }[] }
  onReloadPlugins: () => void
}

const SECTIONS = ['appearance', 'fonts', 'editor', 'journal', 'git', 'plugins', 'keys'] as const
const PLUGIN_GUIDE_URL = 'https://github.com/softengineer/dnote/blob/main/docs/plugins.md'
const mac = navigator.platform.startsWith('Mac')
const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e))

/** 设置 → 插件：安装（文件夹/zip）、启用、卸载、重新加载 */
function PluginsSection({ s, onChange, list, onReload }: { s: Settings; onChange: (s: Settings) => void; list: Props['plugins']; onReload: () => void }) {
  const enabled = new Set(s.enabledPlugins)
  const setEnabled = async (p: PluginManifest, on: boolean) => {
    if (on && !(await confirm(t('pluginEnableTitle', { name: p.name }), t('pluginEnableWarning')))) return
    onChange({ ...s, enabledPlugins: on ? [...s.enabledPlugins.filter((x) => x !== p.id), p.id] : s.enabledPlugins.filter((x) => x !== p.id) })
  }
  const install = async (kind: 'dir' | 'zip') => {
    try {
      const src = await window.api.plugins.pick(kind)
      if (!src) return
      let r = await window.api.plugins.install(src)
      if (r.conflict) {
        if (!(await confirm(t('pluginReplaceTitle'), t('pluginReplace', { name: r.name, old: r.installedVersion || '?', new: r.version })))) return
        r = await window.api.plugins.install(src, true)
      }
      if (!r.conflict) toast(t(enabled.has(r.manifest.id) ? 'pluginUpdated' : 'pluginInstalled', { name: r.manifest.name }))
    } catch (e) { toast(errMsg(e), 'error') }
  }
  const remove = async (id: string, name: string) => {
    if (!(await confirm(t('pluginRemoveTitle'), t('pluginRemoveConfirm', { name }), true))) return
    try {
      await window.api.plugins.remove(id)
      onChange({ ...s, enabledPlugins: s.enabledPlugins.filter((x) => x !== id) })
      toast(t('pluginRemoved', { name }))
    } catch (e) { toast(errMsg(e), 'error') }
  }
  return <>
    <p className="hint">{t('pluginsDesc')}</p>
    <div className="plugin-actions">
      <button className="btn primary" onClick={() => install('dir')}>{t('pluginInstallDir')}</button>
      <button className="btn" onClick={() => install('zip')}>{t('pluginInstallZip')}</button>
      <button className="btn" onClick={() => window.api.plugins.openDir()}>{t('pluginOpenDir')}</button>
      <button className="btn" onClick={onReload}>{t('pluginReload')}</button>
      <button className="btn" onClick={() => window.api.openExternal(PLUGIN_GUIDE_URL)}>{t('pluginGuide')}</button>
    </div>
    {!list.plugins.length && !list.errors.length && <p className="hint">{t('pluginEmpty')}</p>}
    {list.plugins.map((p) => {
      const conflicts = p.commands.filter((c) => c.key && isBuiltinKey(c.key))
      return (
        <div key={p.id} className="setting-row plugin-row">
          <div className="setting-label">
            <div>{p.name} <span className="hint">v{p.version}{p.author && ' · ' + p.author}</span></div>
            {p.description && <div className="desc">{p.description}</div>}
            <div className="desc">{p.commands.map((c) => titleOf(c.title) + (c.key ? ` (${keyLabel(c.key, mac)})` : '')).join(' · ')}</div>
            {conflicts.length > 0 && <div className="desc warn">{t('pluginKeyConflict', { keys: conflicts.map((c) => keyLabel(c.key!, mac)).join(', ') })}</div>}
          </div>
          <div className="setting-control plugin-control">
            <label className="switch"><input type="checkbox" checked={enabled.has(p.id)} onChange={(e) => setEnabled(p, e.target.checked)} /> {t('pluginEnabled')}</label>
            <button className="btn danger" onClick={() => remove(p.id, p.name)}>{t('pluginRemove')}</button>
          </div>
        </div>
      )
    })}
    {list.errors.map((x) => (
      <div key={x.id} className="setting-row plugin-row">
        <div className="setting-label"><div>{x.id} <span className="hint">{t('pluginBroken')}</span></div><div className="desc warn">{x.error}</div></div>
        <div className="setting-control plugin-control"><button className="btn danger" onClick={() => remove(x.id, x.id)}>{t('pluginRemove')}</button></div>
      </div>
    ))}
  </>
}
const secName = (x: (typeof SECTIONS)[number]) => t(`sec_${x}` as I18nKey)

let fontCache: string[] | null = null

function FontPicker({ value, onChange, fonts, placeholder, mono }: { value: string; onChange: (v: string) => void; fonts: string[]; placeholder: string; mono?: boolean }) {
  const id = 'fonts-' + placeholder
  return (
    <div className="font-picker">
      <input className="input" list={id} value={value} placeholder={placeholder} onChange={(e) => onChange(e.target.value)} />
      <datalist id={id}>{fonts.map((f) => <option key={f} value={f} />)}</datalist>
      <div className="font-sample" style={{ fontFamily: value ? `"${value}", ${mono ? 'monospace' : 'sans-serif'}` : undefined }}>
        {mono ? t('monoSample') : t('fontSample')}
      </div>
    </div>
  )
}

function Row({ label, desc, children }: { label: string; desc?: string; children: React.ReactNode }) {
  return (
    <div className="setting-row">
      <div className="setting-label"><div>{label}</div>{desc && <div className="desc">{desc}</div>}</div>
      <div className="setting-control">{children}</div>
    </div>
  )
}

function Num({ value, onChange, min, max, step = 1, suffix }: { value: number; onChange: (v: number) => void; min: number; max: number; step?: number; suffix?: string }) {
  return (
    <div className="num">
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
      <input className="input small" type="number" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
      {suffix && <span className="suffix">{suffix}</span>}
    </div>
  )
}

export default function SettingsModal({ settings: s, onChange, onClose, plugins, onReloadPlugins }: Props) {
  const [tab, setTab] = useState<(typeof SECTIONS)[number]>('appearance')
  const [fonts, setFonts] = useState<string[]>(fontCache ?? [])
  const set = <K extends keyof Settings>(k: K, v: Settings[K]) => onChange({ ...s, [k]: v })

  useEffect(() => {
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape' && !document.querySelector('.dialog')) onClose() }
    window.addEventListener('keydown', h)
    return () => window.removeEventListener('keydown', h)
  }, [onClose])

  useEffect(() => {
    if (!fontCache) window.api.listFonts().then((f) => { fontCache = f; setFonts(f) }).catch(() => {})
  }, [])

  return (
    <div className="modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal settings">
        <nav className="settings-nav">
          <div className="settings-title">{t('settings')}</div>
          {SECTIONS.map((x) => <div key={x} className={`settings-nav-item ${tab === x ? 'active' : ''}`} onClick={() => setTab(x)}>{secName(x)}</div>)}
        </nav>
        <div className="settings-body">
          <button className="icon-btn close" onClick={onClose}><X size={18} /></button>
          <h2>{secName(tab)}</h2>

          {tab === 'appearance' && <>
            <Row label={t('language')}>
              <select className="input" value={s.language} onChange={(e) => onChange(localizeDefaults({ ...s, language: e.target.value as Settings['language'] }))}>
                {LANGUAGES.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
              </select>
            </Row>
            <Row label={t('theme')}>
              <div className="theme-grid">
                {THEMES.map((th) => (
                  <div key={th.id} className={`theme-card ${s.theme === th.id ? 'active' : ''}`} data-preview={th.id} onClick={() => set('theme', th.id)}>
                    <div className="swatch" /><span>{t(`theme_${th.id}` as I18nKey)}</span>
                  </div>
                ))}
              </div>
            </Row>
            <Row label={t('uiFontSize')}><Num value={s.uiFontSize} min={11} max={18} onChange={(v) => set('uiFontSize', v)} suffix="px" /></Row>
            <Row label={t('customCss')} desc={t('customCssDesc')}>
              <textarea className="input code" rows={8} value={s.customCss} spellCheck={false} onChange={(e) => set('customCss', e.target.value)} />
            </Row>
          </>}

          {tab === 'fonts' && <>
            <Row label={t('uiFont')} desc={t('uiFontDesc')}><FontPicker fonts={fonts} value={s.uiFont} onChange={(v) => set('uiFont', v)} placeholder={t('uiFontPh')} /></Row>
            <Row label={t('textFont')} desc={t('textFontDesc')}><FontPicker fonts={fonts} value={s.textFont} onChange={(v) => set('textFont', v)} placeholder={t('textFontPh')} /></Row>
            <Row label={t('monoFont')} desc={t('monoFontDesc')}><FontPicker fonts={fonts} value={s.monoFont} onChange={(v) => set('monoFont', v)} placeholder={t('monoFontPh')} mono /></Row>
            <Row label={t('fontSize')} desc={t('fontSizeDesc')}><Num value={s.fontSize} min={10} max={32} onChange={(v) => set('fontSize', v)} suffix="px" /></Row>
            <Row label={t('lineHeight')}><Num value={s.lineHeight} min={1.1} max={2.6} step={0.05} onChange={(v) => set('lineHeight', v)} /></Row>
            <Row label={t('readableWidth')} desc={t('readableWidthDesc')}><Num value={s.readableWidth} min={0} max={1600} step={20} onChange={(v) => set('readableWidth', v)} suffix="px" /></Row>
          </>}

          {tab === 'editor' && <>
            <Row label={t('defaultMode')}>
              <select className="input" value={s.defaultMode} onChange={(e) => set('defaultMode', e.target.value as Settings['defaultMode'])}>
                <option value="edit">{t('modeEdit')}</option><option value="split">{t('modeSplit')}</option><option value="preview">{t('modePreview')}</option>
              </select>
            </Row>
            <Row label={t('autosave')} desc={t('autosaveDesc')}><input type="checkbox" checked={s.autosave} onChange={(e) => set('autosave', e.target.checked)} /></Row>
            <Row label={t('showToolbar')}><input type="checkbox" checked={s.showToolbar} onChange={(e) => set('showToolbar', e.target.checked)} /></Row>
            <Row label={t('lineNumbers')}><input type="checkbox" checked={s.showLineNumbers} onChange={(e) => set('showLineNumbers', e.target.checked)} /></Row>
            <Row label={t('cmd_wordWrap')}><input type="checkbox" checked={s.wordWrap} onChange={(e) => set('wordWrap', e.target.checked)} /></Row>
            <Row label={t('cmd_menuBar')}><input type="checkbox" checked={s.showMenuBar} onChange={(e) => set('showMenuBar', e.target.checked)} /></Row>
            <Row label={t('newNoteFolder')} desc={t('newNoteFolderDesc')}><input className="input" value={s.newNoteFolder} onChange={(e) => set('newNoteFolder', e.target.value)} /></Row>
            <Row label={t('attachmentFolder')} desc={t('attachmentFolderDesc')}><input className="input" value={s.attachmentFolder} onChange={(e) => set('attachmentFolder', e.target.value)} /></Row>
          </>}

          {tab === 'journal' && <>
            <Row label={t('dailyFolder')}><input className="input" value={s.dailyFolder} onChange={(e) => set('dailyFolder', e.target.value)} /></Row>
            <Row label={t('dailyFormat')} desc={t('dailyFormatDesc')}><input className="input" value={s.dailyFormat} onChange={(e) => set('dailyFormat', e.target.value)} /></Row>
            <Row label={t('dailyTemplate')} desc={t('dailyTemplateDesc')}>
              <textarea className="input code" rows={6} value={s.dailyTemplate} onChange={(e) => set('dailyTemplate', e.target.value)} />
            </Row>
            <Row label={t('inboxFolder')} desc={t('inboxFolderDesc')}><input className="input" value={s.inboxFolder} onChange={(e) => set('inboxFolder', e.target.value)} /></Row>
            <Row label={t('captureShortcut')} desc={t('captureShortcutDesc')}><input className="input" value={s.captureShortcut} onChange={(e) => set('captureShortcut', e.target.value)} /></Row>
          </>}

          {tab === 'git' && <>
            <Row label={t('autoSync')} desc={t('autoSyncDesc')}><Num value={s.gitAutoSyncMinutes} min={0} max={120} onChange={(v) => set('gitAutoSyncMinutes', v)} suffix={t('minutes')} /></Row>
            <Row label={t('pullOnOpen')}><input type="checkbox" checked={s.gitPullOnOpen} onChange={(e) => set('gitPullOnOpen', e.target.checked)} /></Row>
            <Row label={t('commitMessage')} desc={t('commitMessageDesc')}><input className="input" value={s.gitCommitMessage} onChange={(e) => set('gitCommitMessage', e.target.value)} /></Row>
            <p className="hint">{t('gitAuthHint')}</p>
          </>}

          {tab === 'plugins' && <PluginsSection s={s} onChange={onChange} list={plugins} onReload={onReloadPlugins} />}

          {tab === 'keys' && (
            <table className="keys">
              <tbody>
                {[
                  ['Ctrl+O / Ctrl+P', t('key_quickOpen')], ['Ctrl+N', t('key_newNote')], ['Ctrl+Shift+D', t('key_today')], ['Ctrl+Shift+N', t('key_scratch')],
                  [s.captureShortcut || '—', t('key_capture')],
                  ['Ctrl+Shift+F', t('key_search')], ['Ctrl+F', t('key_find')], ['Ctrl+S', t('key_save')],
                  ['Ctrl+E', t('key_toggleMode')], ['Ctrl+W', t('key_closeTab')], ['Ctrl+Tab / Ctrl+Shift+Tab', t('key_switchTab')],
                  ['Ctrl+Shift+T', t('key_reopenTab')], ['Ctrl+B', t('key_sidebar')], ['Ctrl+Shift+G', t('key_gitSync')],
                  ['Ctrl+= / Ctrl+- / Ctrl+0', t('key_zoom')], ['Ctrl+Shift+B / Ctrl+I / K', t('key_format')], ['Ctrl+,', t('key_settings')],
                ].map(([k, d]) => <tr key={k}><td><kbd>{k}</kbd></td><td>{d}</td></tr>)}
                {plugins.plugins.filter((p) => s.enabledPlugins.includes(p.id)).flatMap((p) => p.commands.filter((c) => c.key && !isBuiltinKey(c.key))
                  .map((c) => <tr key={p.id + c.id}><td><kbd>{keyLabel(c.key!, mac)}</kbd></td><td>{titleOf(c.title)} <span className="hint">({p.name})</span></td></tr>))}
              </tbody>
            </table>
          )}

          <div className="settings-footer">
            <button className="btn" onClick={() => onChange({ ...defaultSettingsFor(s.language), enabledPlugins: s.enabledPlugins })}>{t('resetSettings')}</button>
          </div>
        </div>
      </div>
    </div>
  )
}
