// DNotes — Electron 主进程
const { app, BrowserWindow, ipcMain, dialog, shell, protocol, net, Menu, nativeTheme, session, globalShortcut } = require('electron')
const path = require('node:path')
const fs = require('node:fs/promises')
const fss = require('node:fs')
const { pathToFileURL } = require('node:url')
const chokidar = require('chokidar')
const { simpleGit } = require('simple-git')
const { createPlugins } = require('./plugins.cjs')

const isDev = process.argv.includes('--dev')
const DEV_URL = 'http://127.0.0.1:5173'
const IGNORED_DIRS = new Set(['.git', '.dnotes', '.obsidian', '.trash', 'node_modules'])
const MD_EXT = /\.(md|markdown)$/i

// ---------------------------------------------------------------- 单实例
// 同一时间只允许一个 DNotes 进程：再次启动时把已有窗口调到前台，然后自己退出。
// 开发模式（--dev）不加锁，避免已安装的 DNotes 开着时无法启动调试。
if (!isDev && !app.requestSingleInstanceLock()) {
  app.exit(0)
}
app.on('second-instance', () => {
  const win = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows().at(-1)
  if (!win) { if (app.isReady()) createWindow(); return }
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
})

// 从桌面/AppImage 启动时拿不到 ~/.zshrc 等里 export 的变量（如 DOTNET_ROOT、PATH），
// 导致 git 凭据助手（git-credential-manager 等）运行失败。启动时从用户的交互式登录 shell 导入环境：
// 只补充缺失的变量，PATH 取并集。
function importShellEnv() {
  if (process.platform === 'win32') return
  const shell = process.env.SHELL || '/bin/sh'
  const mark = '__DNOTES_ENV__'
  try {
    const out = require('node:child_process').execFileSync(
      shell, ['-ilc', `printf '${mark}'; env -0; printf '${mark}'`],
      { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'], env: { ...process.env, DISABLE_AUTO_UPDATE: 'true' } })
    const body = out.split(mark)[1]
    if (!body) return
    for (const entry of body.split('\0')) {
      const i = entry.indexOf('=')
      if (i <= 0) continue
      const k = entry.slice(0, i), v = entry.slice(i + 1)
      if (k === 'PATH') {
        const parts = [...(process.env.PATH || '').split(':'), ...v.split(':')].filter(Boolean)
        process.env.PATH = [...new Set(parts)].join(':')
      } else if (!(k in process.env)) {
        process.env[k] = v
      }
    }
  } catch { /* shell 不可用或超时则保持原环境 */ }
}
importShellEnv()

process.env.GIT_TERMINAL_PROMPT = '0' // 不允许 git 卡在交互式密码输入
// Wayland 下全局快捷键需走 xdg-desktop-portal
if (process.platform === 'linux') app.commandLine.appendSwitch('enable-features', 'GlobalShortcutsPortal')

protocol.registerSchemesAsPrivileged([
  { scheme: 'dnote', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, corsEnabled: true } },
])

// ---------------------------------------------------------------- 配置持久化
const configPath = () => path.join(app.getPath('userData'), 'config.json')
let config = { vaults: [], lastVault: null, settings: {}, sessions: {}, pluginData: {} }
function loadConfig() {
  try { config = { ...config, ...JSON.parse(fss.readFileSync(configPath(), 'utf8')) } } catch { /* 首次运行 */ }
}
let saveTimer = null
function saveConfig() {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    fss.mkdirSync(path.dirname(configPath()), { recursive: true })
    fss.writeFileSync(configPath(), JSON.stringify(config, null, 2))
  }, 200)
}

// ---------------------------------------------------------------- 主进程文案（跟随设置里的界面语言）
const MSG = {
  zh: { noVault: '尚未打开 vault', outside: '路径越界: ', badRegex: '正则表达式无效: ', noRemote: '未配置远程仓库', noDir: '目录不存在: ', exists: '目标已存在: ', pickVault: '选择或新建 vault 文件夹', conflictCopy: '冲突副本', detached: '当前不在任何分支上（可能有未完成的 rebase），已停止推送',
    pluginBadId: '插件 id 无效: ', pluginBadManifest: '插件清单无效: ', pluginBadZip: 'zip 解压失败: ', pluginNoManifest: '未找到 manifest.json（应位于根目录或唯一的顶层文件夹中）', pluginAlreadyHere: '该插件已在插件目录中', pluginNotFound: '插件不存在: ', pickPluginDir: '选择插件文件夹', pickPluginZip: '选择插件 zip 文件' },
  en: { noVault: 'No vault is open', outside: 'Path is outside the vault: ', badRegex: 'Invalid regular expression: ', noRemote: 'No remote repository configured', noDir: 'Directory does not exist: ', exists: 'Target already exists: ', pickVault: 'Choose or create a vault folder', conflictCopy: 'conflict copy', detached: 'Not on any branch (an unfinished rebase?); push stopped',
    pluginBadId: 'Invalid plugin id: ', pluginBadManifest: 'Invalid plugin manifest: ', pluginBadZip: 'Failed to extract zip: ', pluginNoManifest: 'manifest.json not found (it must be at the root or inside a single top-level folder)', pluginAlreadyHere: 'This plugin is already in the plugins folder', pluginNotFound: 'Plugin not found: ', pickPluginDir: 'Choose a plugin folder', pickPluginZip: 'Choose a plugin zip file' },
}
const m = (k) => (MSG[config.settings?.language] ?? MSG.zh)[k]

// ---------------------------------------------------------------- 插件
const pluginsDir = () => path.join(app.getPath('userData'), 'plugins')
const plugins = createPlugins(pluginsDir, m)
// 随应用发布的内置插件（打包后在 resources/bundled-plugins，开发时取 examples/plugins）
const BUNDLED_PLUGINS = ['json-tools']
const bundledPluginsDir = () => (app.isPackaged ? path.join(process.resourcesPath, 'bundled-plugins') : path.join(__dirname, '..', 'examples', 'plugins'))
const cmpVersion = (a, b) => {
  const pa = String(a).split('.').map((x) => parseInt(x, 10) || 0), pb = String(b).split('.').map((x) => parseInt(x, 10) || 0)
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) - (pb[i] ?? 0)
  return 0
}
/** 首次运行时安装并启用内置插件；之后只在内置版本更新时升级（用户卸载过的不再装回） */
async function seedBundledPlugins() {
  const seeded = (config.bundledPlugins ??= {})
  let changed = false
  for (const id of BUNDLED_PLUGINS) {
    const src = path.join(bundledPluginsDir(), id)
    let version
    try { version = JSON.parse(await fs.readFile(path.join(src, 'manifest.json'), 'utf8')).version } catch { continue }
    const installed = fss.existsSync(path.join(pluginsDir(), id))
    try {
      if (!(id in seeded)) {
        if (!installed) {
          await plugins.install(src)
          const s = (config.settings ??= {})
          s.enabledPlugins = [...(Array.isArray(s.enabledPlugins) ? s.enabledPlugins : []).filter((x) => x !== id), id]
        }
      } else if (installed && cmpVersion(version, seeded[id]) > 0) {
        await plugins.install(src, true)
      } else continue
      seeded[id] = version
      changed = true
    } catch (e) { console.error(`[bundled plugin ${id}]`, e) }
  }
  if (changed) saveConfig()
}
const broadcastPlugins = () => BrowserWindow.getAllWindows().forEach((w) => { if (!w.isDestroyed()) w.webContents.send('plugins:changed') })

// ---------------------------------------------------------------- 每窗口 vault 状态
/** @type {Map<number, {root: string|null, watcher: any, win: BrowserWindow}>} */
const windows = new Map()
const stateOf = (e) => windows.get(e.sender.id)
function rootOf(e) {
  const s = stateOf(e)
  if (!s || !s.root) throw new Error(m('noVault'))
  return s.root
}
/** 把 vault 内相对路径解析成绝对路径，拒绝越界 */
function resolveIn(root, rel = '') {
  const abs = path.resolve(root, rel)
  const r = path.relative(root, abs)
  if (r.startsWith('..') || path.isAbsolute(r)) throw new Error(m('outside') + rel)
  return abs
}
const toRel = (root, abs) => path.relative(root, abs).split(path.sep).join('/')

async function setVault(state, root) {
  if (state.watcher) { await state.watcher.close(); state.watcher = null }
  state.root = root
  if (!root) return
  const name = path.basename(root)
  config.vaults = [{ path: root, name, lastOpened: Date.now() }, ...config.vaults.filter((v) => v.path !== root)].slice(0, 20)
  config.lastVault = root
  saveConfig()
  state.win.setTitle(`${name} — DNotes`)

  let pending = new Set()
  let timer = null
  state.watcher = chokidar.watch(root, {
    ignoreInitial: true,
    ignored: (p) => p.split(path.sep).some((seg) => IGNORED_DIRS.has(seg)),
    awaitWriteFinish: { stabilityThreshold: 150, pollInterval: 50 },
  })
  state.watcher.on('all', (_evt, p) => {
    pending.add(toRel(root, p))
    clearTimeout(timer)
    timer = setTimeout(() => {
      if (!state.win.isDestroyed()) state.win.webContents.send('vault:changed', [...pending])
      pending = new Set()
    }, 250)
  })
}

// ---------------------------------------------------------------- 窗口
function createWindow(vaultPath) {
  const win = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 720,
    minHeight: 480,
    title: 'DNotes',
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1e1e1e' : '#ffffff',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  })
  const state = { root: null, watcher: null, win, pendingVault: vaultPath ?? null }
  const id = win.webContents.id
  windows.set(id, state)
  win.on('focus', () => { if (process.platform === 'darwin' && state.menu) Menu.setApplicationMenu(state.menu) })
  win.on('closed', () => {
    state.watcher?.close()
    windows.delete(id)
  })
  // 外链统一交给系统浏览器
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:|^mailto:/.test(url)) shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (ev, url) => {
    const allowed = isDev ? url.startsWith(DEV_URL) : url.startsWith('file:')
    if (!allowed) {
      ev.preventDefault()
      if (/^https?:|^mailto:/.test(url)) shell.openExternal(url)
    }
  })
  win.webContents.on('before-input-event', (_ev, input) => {
    if (input.type === 'keyDown' && (input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i'))) win.webContents.toggleDevTools()
    if (input.type === 'keyDown' && input.key === 'F5' && isDev) win.webContents.reload()
  })
  if (isDev) win.loadURL(DEV_URL)
  else win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'))
  return win
}

// ---------------------------------------------------------------- 文件系统
async function readTree(root, dir = root) {
  let entries = []
  try { entries = await fs.readdir(dir, { withFileTypes: true }) } catch { return [] }
  const nodes = []
  for (const ent of entries) {
    if (ent.name.startsWith('.') || IGNORED_DIRS.has(ent.name)) continue
    const abs = path.join(dir, ent.name)
    if (ent.isDirectory()) {
      nodes.push({ name: ent.name, path: toRel(root, abs), type: 'dir', children: await readTree(root, abs) })
    } else if (ent.isFile()) {
      let mtime = 0
      try { mtime = (await fs.stat(abs)).mtimeMs } catch {}
      nodes.push({ name: ent.name, path: toRel(root, abs), type: 'file', mtime })
    }
  }
  // 目录在前按名称排序；文件按最后修改时间倒序（同一时间再按名称）
  const byName = (a, b) => a.name.localeCompare(b.name, 'zh-CN', { numeric: true })
  nodes.sort((a, b) => (a.type !== b.type ? (a.type === 'dir' ? -1 : 1) : a.type === 'file' ? (b.mtime || 0) - (a.mtime || 0) || byName(a, b) : byName(a, b)))
  return nodes
}

async function* walkMarkdown(root, dir = root) {
  let entries = []
  try { entries = await fs.readdir(dir, { withFileTypes: true }) } catch { return }
  for (const ent of entries) {
    if (ent.name.startsWith('.') || IGNORED_DIRS.has(ent.name)) continue
    const abs = path.join(dir, ent.name)
    if (ent.isDirectory()) yield* walkMarkdown(root, abs)
    else if (MD_EXT.test(ent.name)) yield abs
  }
}

function escapeRegExp(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') }

async function search(root, query, opts = {}) {
  const { matchCase = false, regex = false, limit = 200 } = opts
  if (!query) return []
  let re
  try { re = new RegExp(regex ? query : escapeRegExp(query), matchCase ? 'g' : 'gi') } catch (err) { throw new Error(m('badRegex') + err.message) }
  const results = []
  for await (const abs of walkMarkdown(root)) {
    const rel = toRel(root, abs)
    const nameHit = (re.lastIndex = 0, re.test(path.basename(rel)))
    let text
    try { text = await fs.readFile(abs, 'utf8') } catch { continue }
    const lines = text.split(/\r?\n/)
    const matches = []
    for (let i = 0; i < lines.length && matches.length < 20; i++) {
      re.lastIndex = 0
      const m = re.exec(lines[i])
      if (m) {
        const line = lines[i]
        const start = Math.max(0, m.index - 40)
        matches.push({
          line: i + 1,
          text: (start > 0 ? '…' : '') + line.slice(start, m.index + m[0].length + 80),
          col: m.index - start + (start > 0 ? 1 : 0),
          len: m[0].length,
        })
      }
    }
    if (nameHit || matches.length) results.push({ path: rel, nameHit, matches })
    if (results.length >= limit) break
  }
  results.sort((a, b) => Number(b.nameHit) - Number(a.nameHit) || b.matches.length - a.matches.length)
  return results
}

async function uniquePath(abs) {
  if (!fss.existsSync(abs)) return abs
  const { dir, name, ext } = path.parse(abs)
  for (let i = 1; ; i++) {
    const p = path.join(dir, `${name} ${i}${ext}`)
    if (!fss.existsSync(p)) return p
  }
}

// ---------------------------------------------------------------- 标签
// 规则与 src/lib/tags.ts、cli/main.go 保持一致：frontmatter 的 tags/tag + 正文 #标签（跳过代码块、行内代码、纯数字）
const TAG_PREFIX = /[\s,.;:!?，。、；：！？（【「『"'*>]/
const TAG_BODY = /^[\p{L}\p{N}_/-]+/u
const FM_RE = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/
const cleanTag = (s) => s.trim().replace(/^["']|["']$/g, '').replace(/^#/, '').replace(/^\/+|\/+$/g, '')
const isValidTag = (t) => !!t && !/^[\d/]+$/.test(t)

function extractTags(text) {
  const out = []
  const m = text.match(FM_RE)
  if (m) {
    const lines = m[1].split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
      const t = lines[i].match(/^tags?\s*:\s*(.*)$/i)
      if (!t) continue
      const v = t[1].trim()
      if (v) out.push(...v.replace(/^\[|\]$/g, '').split(/[,，\s]+/))
      else while (i + 1 < lines.length && /^\s*-\s+/.test(lines[i + 1])) out.push(lines[++i].replace(/^\s*-\s+/, ''))
    }
  }
  const tags = out.map(cleanTag).filter(isValidTag)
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
      if (t && isValidTag(t)) tags.push(t)
    }
  }
  return [...new Set(tags)]
}

/** 标签 -> 文件列表。按 mtime 缓存每个文件的解析结果，只重新解析变化过的文件；大小写不同的标签合并（显示首次出现的写法） */
const tagCache = new Map() // abs -> { mtime, tags }
async function tagIndex(root) {
  const index = {}
  const canon = new Map()
  const seen = new Set()
  for await (const abs of walkMarkdown(root)) {
    seen.add(abs)
    let st
    try { st = await fs.stat(abs) } catch { continue }
    let c = tagCache.get(abs)
    if (!c || c.mtime !== st.mtimeMs) {
      let text
      try { text = await fs.readFile(abs, 'utf8') } catch { continue }
      c = { mtime: st.mtimeMs, tags: extractTags(text) }
      tagCache.set(abs, c)
    }
    const rel = toRel(root, abs)
    for (const t of c.tags) {
      const k = t.toLowerCase()
      if (!canon.has(k)) canon.set(k, t)
      const list = (index[canon.get(k)] ??= [])
      if (!list.includes(rel)) list.push(rel)
    }
  }
  for (const k of tagCache.keys()) if (k.startsWith(root + path.sep) && !seen.has(k)) tagCache.delete(k)
  return index
}

// ---------------------------------------------------------------- 草稿（收件箱）
/** 草稿目录下的 md 文件（不递归），按修改时间倒序，附第一行预览 */
async function inboxList(root, folder) {
  const dir = resolveIn(root, folder)
  let entries = []
  try { entries = await fs.readdir(dir, { withFileTypes: true }) } catch { return [] }
  const out = []
  for (const ent of entries) {
    if (!ent.isFile() || !MD_EXT.test(ent.name)) continue
    const abs = path.join(dir, ent.name)
    try {
      const [st, text] = await Promise.all([fs.stat(abs), fs.readFile(abs, 'utf8')])
      const body = text.replace(FM_RE, '')
      const first = body.split(/\r?\n/).map((l) => l.replace(/^#+\s*/, '').trim()).find(Boolean) ?? ''
      out.push({ path: toRel(root, abs), mtime: st.mtimeMs, preview: first.slice(0, 120) })
    } catch { /* 读取失败跳过 */ }
  }
  return out.sort((a, b) => b.mtime - a.mtime)
}

// 全局快速记录快捷键：呼出窗口并让渲染进程新建一条草稿
const DEFAULT_CAPTURE_KEY = 'CommandOrControl+Alt+N'
let captureKey = null
function registerCaptureShortcut() {
  const key = (config.settings?.captureShortcut ?? DEFAULT_CAPTURE_KEY).trim()
  if (key === captureKey) return true
  if (captureKey) globalShortcut.unregister(captureKey)
  captureKey = null
  if (!key) return true
  try {
    if (globalShortcut.register(key, quickCapture)) { captureKey = key; return true }
  } catch { /* 快捷键格式无效 */ }
  return false
}
function quickCapture() {
  const focused = BrowserWindow.getFocusedWindow()
  const states = [...windows.values()].filter((s) => s.root && !s.win.isDestroyed())
  const s = states.find((x) => x.win === focused) ?? states.at(-1)
  const win = s?.win ?? BrowserWindow.getAllWindows().at(-1)
  if (!win) return
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
  if (s) win.webContents.send('capture:new')
}

// ---------------------------------------------------------------- Git
function git(root) { return simpleGit({ baseDir: root, maxConcurrentProcesses: 1, timeout: { block: 60_000 } }) }

async function gitStatus(root) {
  const g = git(root)
  const isRepo = await g.checkIsRepo('root').catch(() => false)
  if (!isRepo) return { isRepo: false }
  const st = await g.status()
  const remotes = await g.getRemotes(true)
  const origin = remotes.find((r) => r.name === 'origin') ?? remotes[0]
  return {
    isRepo: true,
    branch: st.current,
    tracking: st.tracking,
    ahead: st.ahead,
    behind: st.behind,
    conflicted: st.conflicted,
    files: st.files.map((f) => ({ path: f.path, index: f.index, working: f.working_dir })),
    remote: origin ? { name: origin.name, url: origin.refs.push || origin.refs.fetch } : null,
  }
}

async function ensureCommitted(g, message) {
  await g.add(['-A'])
  const st = await g.status()
  if (st.staged.length || st.files.length) {
    await g.commit(message || `vault backup: ${new Date().toLocaleString('zh-CN', { hour12: false })}`)
    return true
  }
  return false
}

async function hasUpstream(g) {
  try { await g.raw(['rev-parse', '--abbrev-ref', '@{u}']); return true } catch { return false }
}

async function gitPath(g, root, p) { return path.resolve(root, (await g.raw(['rev-parse', '--git-path', p])).trim()) }

// 文本笔记用 union 合并：两边改动的行都保留，不产生冲突标记。
// 写在 .git/info/attributes（仅本地生效，不进入仓库内容）
const UNION_ATTRS = ['*.md merge=union', '*.markdown merge=union', '*.txt merge=union']
async function ensureUnionMerge(g, root) {
  const f = await gitPath(g, root, 'info/attributes')
  const cur = await fs.readFile(f, 'utf8').catch(() => '')
  const lines = cur.split(/\r?\n/)
  const missing = UNION_ATTRS.filter((l) => !lines.includes(l))
  if (!missing.length) return
  await fs.mkdir(path.dirname(f), { recursive: true })
  await fs.writeFile(f, cur + (cur && !cur.endsWith('\n') ? '\n' : '') + missing.join('\n') + '\n')
}

async function rebaseInProgress(g, root) {
  for (const p of ['rebase-merge', 'rebase-apply']) if (fss.existsSync(await gitPath(g, root, p))) return true
  return false
}

async function stageBlob(g, stage, rel) {
  try { return await g.showBuffer([`:${stage}:${rel}`]) } catch { return null }
}

// rebase 过程中自动解决冲突：远程版本保留在原路径，本地版本另存为“冲突副本”，不丢任何内容
async function autoResolveRebase(g, root) {
  const d = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  const stamp = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}${pad(d.getMinutes())}`
  for (let round = 0; round < 200 && (await rebaseInProgress(g, root)); round++) {
    const conflicted = (await g.status()).conflicted
    for (const rel of conflicted) {
      const abs = resolveIn(root, rel)
      const upstream = await stageBlob(g, 2, rel) // rebase 中 stage 2 = 上游（远程）
      const local = await stageBlob(g, 3, rel) // stage 3 = 正在重放的本地提交
      await fs.mkdir(path.dirname(abs), { recursive: true })
      if (upstream && local) {
        await fs.writeFile(abs, upstream)
        const { dir, name, ext } = path.parse(abs)
        await fs.writeFile(await uniquePath(path.join(dir, `${name} (${m('conflictCopy')} ${stamp})${ext}`)), local)
      } else if (upstream || local) {
        await fs.writeFile(abs, upstream || local) // 一边删除一边修改：保留修改
      } else {
        await fs.rm(abs, { force: true })
      }
    }
    await g.add(['-A'])
    try {
      // 先自己提交（沿用原提交信息），rebase --continue 就不会再打开编辑器
      if ((await g.status()).staged.length) await g.raw(['commit', '--no-edit', '--no-verify'])
      await g.raw(['rebase', '--continue'])
    } catch (err) {
      const st = await g.status()
      if (st.conflicted.length) continue // 下一个提交又冲突，继续处理
      if (!st.files.length && (await rebaseInProgress(g, root))) await g.raw(['rebase', '--skip']).catch(() => {}) // 解决后为空提交
      else throw err
    }
  }
}

async function pullRebase(g, root) {
  await ensureUnionMerge(g, root)
  try {
    await g.pull(['--rebase', '--autostash'])
  } catch (err) {
    if (!(await rebaseInProgress(g, root))) throw err
    await autoResolveRebase(g, root)
  }
}

async function gitPull(g, root) {
  const remotes = await g.getRemotes()
  if (!remotes.length) throw new Error(m('noRemote'))
  if (await hasUpstream(g)) {
    await pullRebase(g, root)
  } else {
    const branch = (await g.status()).current
    await g.fetch()
    const remoteBranches = await g.branch(['-r'])
    if (remoteBranches.all.includes(`origin/${branch}`)) {
      await g.raw(['branch', `--set-upstream-to=origin/${branch}`, branch])
      await pullRebase(g, root)
    }
  }
}

async function gitPush(g) {
  const remotes = await g.getRemotes()
  if (!remotes.length) throw new Error(m('noRemote'))
  if ((await g.status()).detached) throw new Error(m('detached')) // 不在分支上（如 rebase 未完成），不能推送 "HEAD"
  if (await hasUpstream(g)) await g.push()
  else await g.push(['-u', 'origin', (await g.status()).current])
}

const gitOps = {
  status: (root) => gitStatus(root),
  init: async (root) => {
    const g = git(root)
    await g.init(['-b', 'main'])
    const gi = path.join(root, '.gitignore')
    if (!fss.existsSync(gi)) await fs.writeFile(gi, '.DS_Store\n.trash/\n.dnotes/workspace.json\n')
    return gitStatus(root)
  },
  setRemote: async (root, url) => {
    const g = git(root)
    const remotes = await g.getRemotes()
    if (remotes.some((r) => r.name === 'origin')) await g.remote(['set-url', 'origin', url])
    else await g.addRemote('origin', url)
    return gitStatus(root)
  },
  commit: async (root, message) => { await ensureCommitted(git(root), message); return gitStatus(root) },
  pull: async (root) => {
    const g = git(root)
    if (await rebaseInProgress(g, root)) await autoResolveRebase(g, root) // 上次遗留的冲突
    await gitPull(g, root)
    return gitStatus(root)
  },
  push: async (root) => { await gitPush(git(root)); return gitStatus(root) },
  sync: async (root, message) => {
    const g = git(root)
    if (await rebaseInProgress(g, root)) await autoResolveRebase(g, root) // 上次遗留的冲突
    await ensureCommitted(g, message)
    if ((await g.getRemotes()).length) {
      await gitPull(g, root)
      await gitPush(g)
    }
    return gitStatus(root)
  },
  log: async (root, file) => {
    const opts = { maxCount: 50 }
    if (file) opts.file = file
    const l = await git(root).log(opts)
    return l.all.map((c) => ({ hash: c.hash, date: c.date, message: c.message, author: c.author_name }))
  },
  show: async (root, hash, file) => git(root).show([`${hash}:${file}`]),
  abortRebase: async (root) => { await git(root).rebase(['--abort']).catch(() => {}); return gitStatus(root) },
}

// ---------------------------------------------------------------- IPC
function handle(channel, fn) {
  ipcMain.handle(channel, async (e, ...args) => {
    try { return { ok: true, data: await fn(e, ...args) } } catch (err) { return { ok: false, error: String(err?.message ?? err) } }
  })
}

function registerIpc() {
  // --- app / 配置
  handle('app:init', (e) => {
    const s = stateOf(e)
    const v = s.pendingVault ?? s.root ?? config.lastVault
    s.pendingVault = null
    return { settings: config.settings, vaults: config.vaults, vault: v && fss.existsSync(v) ? v : null, platform: process.platform }
  })
  handle('settings:save', (_e, settings) => { config.settings = settings; saveConfig(); return registerCaptureShortcut() })
  handle('session:get', (_e, vault) => config.sessions[vault] ?? null)
  handle('session:save', (_e, vault, sess) => { config.sessions[vault] = sess; saveConfig() })
  handle('fonts:list', async () => {
    const { getFonts } = require('font-list')
    const fonts = await getFonts({ disableQuoting: true })
    return [...new Set(fonts.map((f) => f.replace(/^"|"$/g, '')))].sort((a, b) => a.localeCompare(b))
  })
  handle('menu:popup', (e, items) => new Promise((resolve) => {
    let picked = null
    const build = (list) => list.map((it) => it.type === 'separator'
      ? { type: 'separator' }
      : { label: it.label, enabled: it.enabled !== false, ...(it.checked != null ? { type: 'checkbox', checked: !!it.checked } : {}), click: () => { picked = it.id } })
    Menu.buildFromTemplate(build(items)).popup({
      window: BrowserWindow.fromWebContents(e.sender),
      callback: () => setTimeout(() => resolve(picked), 0),
    })
  }))
  // 应用菜单：模板由渲染进程生成（含多语言文案）；快捷键只做显示，实际按键由渲染进程处理
  handle('menu:setApp', (e, tpl, showBar) => {
    const sender = e.sender
    const win = BrowserWindow.fromWebContents(sender)
    const st = stateOf(e)
    if (!win || !st) return
    const build = (list) => list.map((it) => {
      if (it.type === 'separator') return { type: 'separator' }
      if (it.submenu) return { label: it.label, submenu: build(it.submenu) }
      if (it.role) return { role: it.role, label: it.label }
      return {
        label: it.label, accelerator: it.accelerator, registerAccelerator: false, enabled: it.enabled !== false,
        ...(it.type ? { type: it.type, checked: !!it.checked } : {}),
        click: () => { if (!sender.isDestroyed()) sender.send('menu:command', it.id) },
      }
    })
    if (process.platform === 'darwin') {
      st.menu = Menu.buildFromTemplate([{ role: 'appMenu' }, ...build(tpl), { role: 'windowMenu' }])
      if (win.isFocused()) Menu.setApplicationMenu(st.menu)
    } else {
      win.setMenu(Menu.buildFromTemplate(build(tpl)))
      // 仅在设置变化时切换可见性，避免覆盖用户按 Alt 临时显示的状态
      if (st.menuBar !== !!showBar) {
        st.menuBar = !!showBar
        win.setAutoHideMenuBar(!showBar)
        win.setMenuBarVisibility(!!showBar)
      }
    }
  })
  // --- 插件
  handle('plugins:list', () => plugins.list())
  handle('plugins:openDir', async () => { await fs.mkdir(pluginsDir(), { recursive: true }); return shell.openPath(pluginsDir()) })
  handle('plugins:pick', async (e, kind) => {
    const zip = kind === 'zip'
    const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), {
      title: m(zip ? 'pickPluginZip' : 'pickPluginDir'),
      properties: [zip ? 'openFile' : 'openDirectory'],
      ...(zip && { filters: [{ name: 'Zip', extensions: ['zip'] }] }),
    })
    return r.canceled ? null : r.filePaths[0]
  })
  handle('plugins:install', async (_e, src, overwrite) => {
    const r = await plugins.install(src, !!overwrite)
    if (!r.conflict) broadcastPlugins()
    return r
  })
  handle('plugins:remove', async (_e, id) => {
    const p = plugins.pluginPath(id)
    if (!fss.existsSync(p)) throw new Error(m('pluginNotFound') + id)
    await shell.trashItem(p)
    if (Array.isArray(config.settings?.enabledPlugins)) config.settings.enabledPlugins = config.settings.enabledPlugins.filter((x) => x !== id)
    if (config.pluginData) delete config.pluginData[id]
    saveConfig()
    broadcastPlugins()
  })
  handle('plugins:getData', (_e, id) => config.pluginData?.[id] ?? null)
  handle('plugins:setData', (_e, id, data) => { plugins.pluginPath(id); config.pluginData = { ...config.pluginData, [id]: data }; saveConfig() })
  handle('shell:openExternal', (_e, url) => { if (/^https?:|^mailto:/.test(url)) shell.openExternal(url) })
  handle('shell:reveal', (e, rel) => shell.showItemInFolder(resolveIn(rootOf(e), rel)))
  handle('shell:openPath', (e, rel) => shell.openPath(resolveIn(rootOf(e), rel)))

  // --- vault
  handle('vault:pick', async (e) => {
    const r = await dialog.showOpenDialog(BrowserWindow.fromWebContents(e.sender), {
      title: m('pickVault'), properties: ['openDirectory', 'createDirectory'],
    })
    return r.canceled ? null : r.filePaths[0]
  })
  handle('vault:open', async (e, root) => {
    if (!fss.existsSync(root) || !fss.statSync(root).isDirectory()) throw new Error(m('noDir') + root)
    await setVault(stateOf(e), root)
    return { path: root, name: path.basename(root) }
  })
  handle('vault:close', async (e) => { await setVault(stateOf(e), null); config.lastVault = null; saveConfig() })
  handle('vault:forget', (_e, root) => { config.vaults = config.vaults.filter((v) => v.path !== root); saveConfig(); return config.vaults })
  handle('vault:newWindow', (_e, root) => { createWindow(root ?? null) })
  handle('vault:clone', async (e, url, parent) => {
    const name = url.replace(/\.git$/, '').split(/[/:]/).pop() || 'vault'
    const target = await uniquePath(path.join(parent, name))
    await simpleGit().clone(url, target)
    await setVault(stateOf(e), target)
    return { path: target, name: path.basename(target) }
  })

  // --- fs
  handle('fs:tree', (e) => readTree(rootOf(e)))
  handle('fs:read', (e, rel) => fs.readFile(resolveIn(rootOf(e), rel), 'utf8'))
  handle('fs:exists', (e, rel) => fss.existsSync(resolveIn(rootOf(e), rel)))
  handle('fs:write', async (e, rel, content) => {
    const abs = resolveIn(rootOf(e), rel)
    await fs.mkdir(path.dirname(abs), { recursive: true })
    await fs.writeFile(abs, content, 'utf8')
  })
  handle('fs:writeBinary', async (e, rel, bytes) => {
    const root = rootOf(e)
    const abs = await uniquePath(resolveIn(root, rel))
    await fs.mkdir(path.dirname(abs), { recursive: true })
    await fs.writeFile(abs, Buffer.from(bytes))
    return toRel(root, abs)
  })
  handle('fs:create', async (e, rel, content = '') => {
    const root = rootOf(e)
    const abs = await uniquePath(resolveIn(root, rel))
    await fs.mkdir(path.dirname(abs), { recursive: true })
    await fs.writeFile(abs, content, { encoding: 'utf8', flag: 'wx' })
    return toRel(root, abs)
  })
  handle('fs:mkdir', async (e, rel) => {
    const root = rootOf(e)
    const abs = await uniquePath(resolveIn(root, rel))
    await fs.mkdir(abs, { recursive: true })
    return toRel(root, abs)
  })
  handle('fs:rename', async (e, from, to) => {
    const root = rootOf(e)
    const src = resolveIn(root, from)
    const dst = resolveIn(root, to)
    if (src === dst) return to
    if (fss.existsSync(dst) && src.toLowerCase() !== dst.toLowerCase()) throw new Error(m('exists') + to)
    await fs.mkdir(path.dirname(dst), { recursive: true })
    await fs.rename(src, dst)
    return toRel(root, dst)
  })
  handle('fs:trash', async (e, rel) => {
    const abs = resolveIn(rootOf(e), rel)
    try { await shell.trashItem(abs) } catch { await fs.rm(abs, { recursive: true, force: true }) }
  })
  handle('search:run', (e, query, opts) => search(rootOf(e), query, opts))
  handle('tags:index', (e) => tagIndex(rootOf(e)))
  handle('inbox:list', (e, folder) => inboxList(rootOf(e), folder))

  // --- git
  for (const [name, fn] of Object.entries(gitOps)) handle('git:' + name, (e, ...args) => fn(rootOf(e), ...args))
}

// ---------------------------------------------------------------- 启动
app.whenReady().then(async () => {
  loadConfig()
  await seedBundledPlugins()
  // dnote://f/<绝对路径>：在预览中加载 vault 里的本地图片
  protocol.handle('dnote', async (req) => {
    const u = new URL(req.url)
    // dnote://plugin/<id>/<file>：插件代码（动态 import，需 CORS 头）
    if (u.host === 'plugin') {
      const [, id = '', ...rest] = u.pathname.split('/').map((x) => decodeURIComponent(x))
      const abs = plugins.fileOf(id, rest.join('/'))
      if (!abs) return new Response('forbidden', { status: 403 })
      const r = await net.fetch(pathToFileURL(abs).toString())
      const type = /\.(m?js)$/i.test(abs) ? 'text/javascript' : /\.json$/i.test(abs) ? 'application/json' : /\.css$/i.test(abs) ? 'text/css' : 'application/octet-stream'
      return new Response(r.body, { status: r.status, headers: { 'Content-Type': type, 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' } })
    }
    const abs = path.resolve(decodeURIComponent(u.pathname))
    const inVault = [...windows.values()].some((s) => s.root && !path.relative(s.root, abs).startsWith('..'))
    if (!inVault) return new Response('forbidden', { status: 403 })
    return net.fetch(pathToFileURL(abs).toString())
  })
  if (!isDev) {
    session.defaultSession.webRequest.onHeadersReceived((details, cb) => {
      cb({ responseHeaders: { ...details.responseHeaders,
        'Content-Security-Policy': ["default-src 'self'; script-src 'self' dnote://plugin; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: dnote: https: http:; font-src 'self' data:"] } })
    })
  }
  registerIpc()
  registerCaptureShortcut()
  // 仅保留基础菜单（macOS 需要 Edit 菜单才能复制粘贴），去掉默认的缩放快捷键，交给应用自己处理字号
  Menu.setApplicationMenu(process.platform === 'darwin'
    ? Menu.buildFromTemplate([{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }])
    : null)
  createWindow()
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0) createWindow() })
})

app.on('will-quit', () => globalShortcut.unregisterAll())
app.on('window-all-closed', () => { if (process.platform !== 'darwin') app.quit() })
