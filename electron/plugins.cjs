// DNotes 插件：目录扫描、manifest 校验、安装（文件夹 / zip）、卸载、协议文件解析
// 插件放在 <userData>/plugins/<id>/，不会写入 vault
const path = require('node:path')
const os = require('node:os')
const fs = require('node:fs/promises')
const fss = require('node:fs')
const zlib = require('node:zlib')

const API_VERSION = 1
const ID_RE = /^[a-z0-9][a-z0-9._-]*$/
const CMD_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const MENU_IDS = new Set(['file', 'edit', 'selection', 'find', 'view', 'goto', 'tools'])

const isTitle = (x) => typeof x === 'string' ? !!x : !!x && typeof x === 'object' && Object.values(x).every((v) => typeof v === 'string') && Object.keys(x).length > 0
/** 相对路径且不越界 */
const insideRel = (p) => typeof p === 'string' && !!p && !path.isAbsolute(p) && !p.split(/[\\/]/).includes('..')

/** 校验 manifest，返回规范化后的对象；不合法时抛出（英文细节，前面由调用方加本地化前缀） */
function validateManifest(m, dirName) {
  const fail = (msg) => { throw new Error(msg) }
  if (!m || typeof m !== 'object' || Array.isArray(m)) fail('manifest must be a JSON object')
  if (typeof m.id !== 'string' || !ID_RE.test(m.id)) fail('"id" must match ' + ID_RE)
  if (dirName && m.id !== dirName) fail(`"id" (${m.id}) must equal the folder name (${dirName})`)
  if (typeof m.name !== 'string' || !m.name) fail('"name" is required')
  if (typeof m.version !== 'string' || !m.version) fail('"version" is required')
  const apiVersion = m.apiVersion ?? 1
  if (!Number.isInteger(apiVersion) || apiVersion < 1 || apiVersion > API_VERSION) fail(`unsupported "apiVersion" ${m.apiVersion} (this DNotes supports ${API_VERSION})`)
  const main = m.main ?? 'main.js'
  if (!insideRel(main)) fail('"main" must be a relative path inside the plugin folder')
  if (!Array.isArray(m.commands) || !m.commands.length) fail('"commands" must be a non-empty array')
  const ids = new Set()
  const commands = m.commands.map((c, i) => {
    if (!c || typeof c.id !== 'string' || !CMD_ID_RE.test(c.id)) fail(`commands[${i}].id is invalid`)
    if (ids.has(c.id)) fail(`duplicate command id "${c.id}"`)
    ids.add(c.id)
    if (!isTitle(c.title)) fail(`commands[${i}].title must be a string or {"zh": "...", "en": "..."}`)
    if (c.key != null && (typeof c.key !== 'string' || !c.key)) fail(`commands[${i}].key must be a string`)
    return { id: c.id, title: c.title, ...(c.key && { key: c.key }), editor: c.editor === true }
  })
  const menus = (m.menus ?? []).map((x, i) => {
    if (!x || !MENU_IDS.has(x.menu)) fail(`menus[${i}].menu must be one of ${[...MENU_IDS].join(', ')}`)
    if (x.submenu != null && !isTitle(x.submenu)) fail(`menus[${i}].submenu must be a string or {"zh","en"}`)
    if (!Array.isArray(x.items) || !x.items.length) fail(`menus[${i}].items must be a non-empty array`)
    x.items.forEach((it) => { if (it !== '-' && !ids.has(it)) fail(`menus[${i}].items: unknown command "${it}"`) })
    return { menu: x.menu, ...(x.submenu && { submenu: x.submenu }), items: x.items }
  })
  return {
    id: m.id, name: m.name, version: m.version, apiVersion, main, commands, menus,
    description: typeof m.description === 'string' ? m.description : '',
    author: typeof m.author === 'string' ? m.author : '',
  }
}

// ---------------------------------------------------------------- 最小 zip 解包（仅 stored / deflate，无 zip64、无加密）
function readZip(buf) {
  let eocd = -1
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) throw new Error('not a zip file')
  const count = buf.readUInt16LE(eocd + 10)
  let p = buf.readUInt32LE(eocd + 16)
  const out = []
  for (let n = 0; n < count; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) throw new Error('corrupt zip (central directory)')
    const flags = buf.readUInt16LE(p + 8)
    const method = buf.readUInt16LE(p + 10)
    const csize = buf.readUInt32LE(p + 20)
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), cmtLen = buf.readUInt16LE(p + 32)
    const lho = buf.readUInt32LE(p + 42)
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen).replace(/\\/g, '/')
    p += 46 + nameLen + extraLen + cmtLen
    if (name.endsWith('/')) continue
    if (flags & 1) throw new Error('encrypted zip is not supported')
    if (buf.readUInt32LE(lho) !== 0x04034b50) throw new Error('corrupt zip (local header)')
    const start = lho + 30 + buf.readUInt16LE(lho + 26) + buf.readUInt16LE(lho + 28)
    const raw = buf.subarray(start, start + csize)
    let data
    if (method === 0) data = raw
    else if (method === 8) data = zlib.inflateRawSync(raw)
    else throw new Error(`unsupported zip compression method ${method}`)
    out.push({ name, data })
  }
  return out
}

async function extractZip(file, dest) {
  for (const { name, data } of readZip(await fs.readFile(file))) {
    // 拒绝 zip-slip：绝对路径、盘符、..
    if (name.startsWith('/') || /^[a-zA-Z]:/.test(name) || name.split('/').includes('..')) throw new Error(`unsafe path in zip: ${name}`)
    const abs = path.join(dest, ...name.split('/'))
    await fs.mkdir(path.dirname(abs), { recursive: true })
    await fs.writeFile(abs, data)
  }
}

/** manifest.json 可以在根目录，也可以在唯一的顶层文件夹里 */
async function findManifestRoot(dir) {
  if (fss.existsSync(path.join(dir, 'manifest.json'))) return dir
  const subs = (await fs.readdir(dir, { withFileTypes: true }))
    .filter((d) => d.isDirectory() && !d.name.startsWith('.') && d.name !== '__MACOSX')
  if (subs.length === 1 && fss.existsSync(path.join(dir, subs[0].name, 'manifest.json'))) return path.join(dir, subs[0].name)
  return null
}

async function readManifest(root, dirName) {
  let raw
  try { raw = JSON.parse(await fs.readFile(path.join(root, 'manifest.json'), 'utf8')) } catch (e) { throw new Error('manifest.json: ' + e.message) }
  const man = validateManifest(raw, dirName)
  if (!fss.existsSync(path.join(root, man.main))) throw new Error(`main file "${man.main}" not found`)
  return man
}

/**
 * @param {() => string} getDir 插件根目录
 * @param {(k: string) => string} m 本地化文案
 */
function createPlugins(getDir, m) {
  const dir = () => getDir()
  const pluginPath = (id) => {
    if (typeof id !== 'string' || !ID_RE.test(id)) throw new Error(m('pluginBadId') + id)
    return path.join(dir(), id)
  }

  async function list() {
    await fs.mkdir(dir(), { recursive: true })
    const plugins = [], errors = []
    for (const d of await fs.readdir(dir(), { withFileTypes: true })) {
      if (!d.isDirectory() || d.name.startsWith('.')) continue
      const root = path.join(dir(), d.name)
      try {
        const man = await readManifest(root, d.name)
        const mtime = (await fs.stat(path.join(root, man.main))).mtimeMs
        plugins.push({ ...man, mtime })
      } catch (e) {
        errors.push({ id: d.name, error: m('pluginBadManifest') + e.message })
      }
    }
    plugins.sort((a, b) => a.name.localeCompare(b.name))
    return { plugins, errors }
  }

  /** 从文件夹或 zip 安装；目标已存在且未指定 overwrite 时返回 conflict，由渲染进程确认后再次调用 */
  async function install(src, overwrite = false) {
    let tmp = null
    try {
      let root
      if ((await fs.stat(src)).isDirectory()) root = await findManifestRoot(src)
      else {
        tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'dnotes-plugin-'))
        try { await extractZip(src, tmp) } catch (e) { throw new Error(m('pluginBadZip') + e.message) }
        root = await findManifestRoot(tmp)
      }
      if (!root) throw new Error(m('pluginNoManifest'))
      let man
      try { man = await readManifest(root) } catch (e) { throw new Error(m('pluginBadManifest') + e.message) }
      await fs.mkdir(dir(), { recursive: true })
      const dest = pluginPath(man.id)
      if (path.resolve(root) === path.resolve(dest)) throw new Error(m('pluginAlreadyHere'))
      if (fss.existsSync(dest)) {
        if (!overwrite) {
          let installedVersion = ''
          try { installedVersion = JSON.parse(fss.readFileSync(path.join(dest, 'manifest.json'), 'utf8')).version ?? '' } catch { /* 旧版本损坏 */ }
          return { conflict: true, id: man.id, name: man.name, version: man.version, installedVersion }
        }
        // 先挪走旧版本，复制失败时还原
        const bak = path.join(dir(), `.${man.id}.old-${Date.now()}`)
        await fs.rename(dest, bak)
        try { await fs.cp(root, dest, { recursive: true }) } catch (e) {
          await fs.rm(dest, { recursive: true, force: true })
          await fs.rename(bak, dest)
          throw e
        }
        await fs.rm(bak, { recursive: true, force: true })
      } else {
        await fs.cp(root, dest, { recursive: true })
      }
      return { conflict: false, manifest: man }
    } finally {
      if (tmp) await fs.rm(tmp, { recursive: true, force: true }).catch(() => {})
    }
  }

  /** dnote://plugin/<id>/<file> → 插件目录内的绝对路径；越界返回 null */
  function fileOf(id, rel) {
    if (!ID_RE.test(id) || !rel) return null
    const base = path.join(dir(), id)
    const abs = path.resolve(base, rel)
    const r = path.relative(base, abs)
    if (!r || r.startsWith('..') || path.isAbsolute(r)) return null
    return abs
  }

  return { list, install, pluginPath, fileOf }
}

module.exports = { createPlugins, validateManifest, readZip, API_VERSION }
