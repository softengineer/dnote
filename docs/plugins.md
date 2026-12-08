# Writing DNotes plugins

Plugins let you add your own menus, commands and hotkeys to DNotes without changing or rebuilding the app. A plugin is a folder with two files: a `manifest.json` that declares the commands and where they appear, and a JavaScript module that implements them.

- [1. Overview](#1-overview)
- [2. Quick start: your first plugin in 5 minutes](#2-quick-start-your-first-plugin-in-5-minutes)
- [3. Plugin layout and lifecycle](#3-plugin-layout-and-lifecycle)
- [4. manifest.json reference](#4-manifestjson-reference)
- [5. API reference](#5-api-reference)
- [6. Recipes](#6-recipes)
- [7. Debugging](#7-debugging)
- [8. Packaging and sharing](#8-packaging-and-sharing)
- [9. Compatibility](#9-compatibility)

---

## 1. Overview

**A plugin can:**

- add commands to any top-level menu (File, Edit, Selection, Find, View, Goto) or to the **Tools** menu. Tools is shown only when at least one plugin contributes to it.
- appear in the command palette (`Ctrl/Cmd+Shift+P`), e.g. `Tools: Format JSON`
- bind hotkeys
- read and change the editor text: the selection, multiple cursors, or the whole note
- read, create and write files in the open vault
- show notices, prompts and confirmation dialogs
- store its own settings

**A plugin cannot:**

- use Node.js (`require`, `fs`, `child_process`). Plugins run in the sandboxed UI process.
- access files outside the vault through the API
- override built-in hotkeys

**Built-in plugin.** Release builds ship **JSON Tools** (Tools → JSON → Format / Minify / Validate). It is installed and enabled on first run, upgraded automatically when a newer app version bundles a newer version, and can be disabled or removed like any other plugin. Once removed, it is not reinstalled.

**Trust model.** Plugin code runs with the same permissions as the DNotes UI, so it can read and write any file in the current vault. Only install plugins from sources you trust. This is why new plugins start **disabled**, and DNotes asks for confirmation the first time you enable one.

---

## 2. Quick start: your first plugin in 5 minutes

We'll build **Tools → Format JSON**. It pretty-prints the selected JSON, or the whole note when nothing is selected.

### Step 1: create the folder

Create a folder anywhere, e.g. `~/dnotes-plugins/json-tools/`. The folder name should match the plugin `id`.

### Step 2: write `manifest.json`

```json
{
  "id": "json-tools",
  "name": "JSON Tools",
  "version": "1.0.0",
  "apiVersion": 1,
  "description": "Format and minify JSON.",
  "main": "main.js",
  "commands": [
    { "id": "format", "title": { "en": "Format JSON", "zh": "格式化 JSON" }, "key": "Mod-Alt-j", "editor": true },
    { "id": "minify", "title": { "en": "Minify JSON", "zh": "压缩 JSON" }, "editor": true }
  ],
  "menus": [
    { "menu": "tools", "items": ["format", "minify"] }
  ]
}
```

### Step 3: write `main.js`

```js
export function activate(dnote) {
  dnote.command('format', (ctx) => {
    ctx.editor.transformSelectionOrDoc((text) => JSON.stringify(JSON.parse(text), null, 2))
  })
  dnote.command('minify', (ctx) => {
    ctx.editor.transformSelectionOrDoc((text) => JSON.stringify(JSON.parse(text)))
  })
}
```

If the text is not valid JSON, `JSON.parse` throws. DNotes catches the error, shows it as a red notice (`[JSON Tools] Unexpected token …`), and leaves the note unchanged.

### Step 4: install and enable

1. Open **Settings → Plugins → Install from folder…** and pick the folder. DNotes copies it into its plugins directory.
2. Turn on **Enabled** next to "JSON Tools" and confirm.
3. Open a note and paste `{"a":[1,2,3]}`. Then run the command in any of these ways:
   - **Tools → Format JSON**
   - the command palette: `Ctrl/Cmd+Shift+P` → "Format JSON"
   - the hotkey `Ctrl+Alt+J` (`Cmd+Alt+J` on macOS)
4. Press `Ctrl/Cmd+Z` once to undo it.

A complete version of this plugin (with fenced-code support and a Validate command) is in [`examples/plugins/json-tools`](../examples/plugins/json-tools). A second sample is [`examples/plugins/insert-date`](../examples/plugins/insert-date).

### Where plugins are installed

**Install** copies the plugin to `<plugins dir>/<id>/`. That directory is in the app's data folder, **not** in your vault:

| OS      | Plugins directory                                   |
|---------|-----------------------------------------------------|
| Linux   | `~/.config/dnotes/plugins/`                         |
| macOS   | `~/Library/Application Support/dnotes/plugins/`     |
| Windows | `%APPDATA%\dnotes\plugins\`                         |

**Settings → Plugins → Open plugins folder** opens it. You can also copy a plugin folder there by hand and click **Reload plugins**.

> **Tip for development:** edit the files directly inside the plugins directory, then click **Reload plugins**. That avoids re-installing after every change.

---

## 3. Plugin layout and lifecycle

```
plugins/
  json-tools/          ← folder name == manifest "id"
    manifest.json      ← required
    main.js            ← entry module (name set by "main")
    lib/util.js        ← optional; import it relatively: import { x } from './lib/util.js'
```

**Lifecycle:**

1. **Discovery.** DNotes reads every `plugins/*/manifest.json` at startup, after install or remove, and on **Reload plugins**. Invalid manifests appear in Settings → Plugins as "(failed to load)" with the reason, and never block the app.
2. **Registration.** For each *enabled* plugin, the commands and menus declared in the manifest are added to the menu bar, the command palette and the hotkey table. **No plugin code runs at this point.**
3. **Activation.** The first time you run one of the plugin's commands, DNotes imports `main.js` as an ES module and calls its exported `activate(dnote)` exactly once. `activate` registers a handler for each command with `dnote.command(id, handler)`. It may be `async`.
4. **Execution.** Every time the command runs, its handler is called with a fresh `ctx`. If the handler returns a Promise, it is awaited. If the handler throws or rejects, the error is shown as a notice and logged to the DevTools console.
5. **Reload / disable.** **Reload plugins** and changes to the entry file drop the loaded module, so the next command imports it again and runs `activate` again. Disabling a plugin removes its menus and hotkeys immediately.

If `activate` throws, nothing is cached. The next command run tries to activate the plugin again.

---

## 4. manifest.json reference

| Field         | Type                 | Required | Description |
|---------------|----------------------|----------|-------------|
| `id`          | string               | yes      | Unique id: lowercase letters, digits, `.`, `_`, `-`; must start with a letter or digit. Must equal the folder name. |
| `name`        | string               | yes      | Display name shown in Settings and in notices. |
| `version`     | string               | yes      | Your plugin's version (e.g. `1.2.0`). Shown when installing over an existing version. |
| `apiVersion`  | integer              | no       | Plugin API version the plugin targets. Default `1`. Plugins that need a newer API than the app provides are rejected. |
| `description` | string               | no       | One-line description shown in Settings. |
| `author`      | string               | no       | Shown in Settings. |
| `main`        | string               | no       | Entry module, relative to the plugin folder. Default `main.js`. |
| `commands`    | array                | yes      | At least one command (see below). |
| `menus`       | array                | no       | Where commands appear in the menu bar (see below). Commands without a menu are still available in the command palette and through their hotkeys. |

### `commands[]`

| Field    | Type                     | Required | Description |
|----------|--------------------------|----------|-------------|
| `id`     | string                   | yes      | Command id, unique within the plugin (`[A-Za-z0-9._-]`). The global id becomes `plugin:<pluginId>.<id>`. |
| `title`  | string or `{ "en", "zh" }` | yes    | Menu and palette label. If you give an object, the label follows the app language. When the current language is missing it falls back to `en`, then `zh`. |
| `key`    | string                   | no       | Hotkey (syntax below). |
| `editor` | boolean                  | no       | `true` means the command needs a Markdown editor. It is disabled (greyed out) when no note is open, and `ctx.editor` is always set when it runs. Default `false`. |

### `menus[]`

| Field     | Type                     | Required | Description |
|-----------|--------------------------|----------|-------------|
| `menu`    | string                   | yes      | One of `file`, `edit`, `selection`, `find`, `view`, `goto`, `tools`. |
| `submenu` | string or `{ "en", "zh" }` | no     | If set, the items go into a submenu with this label instead of directly into the menu. |
| `items`   | string[]                 | yes      | Command ids from this plugin's `commands`, in order. Use `"-"` for a separator. |

Each contribution is appended to the end of its menu, after a separator. One plugin may contribute to several menus, and the same command may appear in more than one place.

```json
"menus": [
  { "menu": "tools", "submenu": { "en": "JSON", "zh": "JSON" }, "items": ["format", "minify", "-", "validate"] },
  { "menu": "edit", "items": ["format"] }
]
```

### Hotkey syntax

Hotkeys use CodeMirror notation: modifiers joined by `-`, then the key.

| Modifier | Meaning |
|----------|---------|
| `Mod`    | `Ctrl` on Windows/Linux, `Cmd` on macOS (recommended) |
| `Ctrl`   | Control on every platform |
| `Meta` / `Cmd` | Cmd (macOS) / Windows key |
| `Alt`    | Alt / Option |
| `Shift`  | Shift |

The key is a letter (`j`), a digit (`1`), or a named key (`Enter`, `Tab`, `F5`, `ArrowUp`, `Space`, `-`, `=`). Letters and digits match the physical key, so `Alt-Shift-d` works even though Option changes the typed character on macOS.

Examples: `Mod-Alt-j`, `Mod-Shift-F5`, `Alt-Shift-d`.

**Conflicts:** if a plugin hotkey equals a built-in command's hotkey (see Settings → Hotkeys), the built-in wins. The plugin hotkey is ignored, and Settings → Plugins shows a warning. Keys the editor itself handles (e.g. `Mod-a`, `Mod-z`) are also consumed before plugins see them. Pick combinations with `Alt` to stay safe.

---

## 5. API reference

### `activate(dnote)`

Your entry module must export a function named `activate`:

```js
export function activate(dnote) { /* register commands */ }
// or
export async function activate(dnote) { const cfg = await dnote.settings.get(); ... }
```

### `dnote` object

| Member | Description |
|--------|-------------|
| `dnote.command(id, handler)` | Registers the handler for a command declared in `manifest.json`. Throws if `id` is not declared. `handler(ctx)` may be `async`. |
| `dnote.notice(message, type?)` | Shows a toast. `type` is `'info'` (default) or `'error'`. The plugin name is prefixed automatically. |
| `dnote.prompt(title, value?, placeholder?)` → `Promise<string \| null>` | Text input dialog. Resolves to the trimmed text, or `null` if cancelled or empty. |
| `dnote.confirm(title, message)` → `Promise<boolean>` | OK / Cancel dialog. |
| `dnote.vault.read(path)` → `Promise<string>` | Reads a file. `path` is vault-relative with forward slashes, e.g. `templates/meeting.md`. |
| `dnote.vault.write(path, text)` → `Promise<void>` | Writes (creates or overwrites) a file. Parent folders are created. |
| `dnote.vault.create(path, text?)` → `Promise<string>` | Creates a new file. If the name is taken, a free name is chosen. Resolves to the path actually used. |
| `dnote.vault.exists(path)` → `Promise<boolean>` | Whether the file exists. |
| `dnote.vault.list()` → `Promise<string[]>` | All file paths in the vault, excluding `.git`, `.obsidian`, `.trash` and similar. |
| `dnote.settings.get()` → `Promise<any \| null>` | This plugin's saved data, or `null`. |
| `dnote.settings.set(data)` → `Promise<void>` | Saves JSON-serialisable data for this plugin. It is stored in the app config, not in the vault, and deleted when the plugin is removed. |
| `dnote.language` | Current UI language: `'en'` or `'zh'`. |
| `dnote.version` | DNotes app version, e.g. `'0.1.0'`. |
| `dnote.apiVersion` | Plugin API version provided by the app (currently `1`). |
| `dnote.manifest` | Your parsed manifest (read-only). |

Paths outside the vault (`../x`) are rejected with an error.

### `ctx` (passed to every command handler)

| Member | Description |
|--------|-------------|
| `ctx.editor` | The editor facade (below), or `null` if the active tab is not an editable Markdown note. It is never `null` for commands with `"editor": true`. If the note was in preview mode, DNotes switches it to edit mode first. |
| `ctx.file` | `{ path, name }` of the active tab (`path` is vault-relative), or `null`. |

### `ctx.editor`

Positions use a 0-based `line` and a 0-based `ch` (column).

| Method | Description |
|--------|-------------|
| `getText()` → `string` | The whole note. |
| `setText(text)` | Replaces the whole note. |
| `getSelection()` → `string` | Text of the main selection (`''` when there is just a cursor). |
| `getSelections()` → `string[]` | Text of every selection, when there are multiple cursors. |
| `getCursor()` → `{ line, ch }` | Position of the main cursor. |
| `replaceSelection(text)` | Replaces every selection with `text`. Where nothing is selected, `text` is inserted at the cursor. |
| `insert(text)` | Same as `replaceSelection`, but reads better for inserting at the cursor. |
| `transformSelections(fn)` | For each non-empty selection, replaces its text with `fn(text)`. The result stays selected. |
| `transformSelectionOrDoc(fn)` | Like `transformSelections`, but when nothing is selected, `fn` is applied to the whole note. |

**Undo:** every call is a single edit, so one `Ctrl/Cmd+Z` reverts it. If you call several methods in one handler, the user needs several undos. To make a complex change undoable in one step, compute the final text and use one call.

**Errors:** the `transform*` methods run `fn` on *every* selection before changing anything. If `fn` throws for any of them, the note is left untouched.

**Async handlers:** each method reads the editor state at the moment it is called. That is still correct after an `await`, for example after `dnote.prompt`, even if the user moved the cursor in the meantime.

---

## 6. Recipes

Each recipe is a complete plugin: put both files in a folder named after the `id`.

### 6.1 Format / minify JSON

See the [Quick start](#2-quick-start-your-first-plugin-in-5-minutes), or the full [`examples/plugins/json-tools`](../examples/plugins/json-tools). The full version also accepts a whole ```` ```json ```` fenced block as the selection.

### 6.2 Insert the current date/time

```json
{
  "id": "insert-date", "name": "Insert Date", "version": "1.0.0",
  "commands": [
    { "id": "date", "title": { "en": "Insert Date", "zh": "插入日期" }, "key": "Alt-Shift-d", "editor": true },
    { "id": "time", "title": { "en": "Insert Time", "zh": "插入时间" }, "editor": true }
  ],
  "menus": [{ "menu": "tools", "items": ["date", "time"] }]
}
```

```js
const pad = (n) => String(n).padStart(2, '0')
export function activate(dnote) {
  dnote.command('date', (ctx) => {
    const d = new Date()
    ctx.editor.insert(`${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`)
  })
  dnote.command('time', (ctx) => {
    const d = new Date()
    ctx.editor.insert(`${pad(d.getHours())}:${pad(d.getMinutes())}`)
  })
}
```

### 6.3 Wrap the selection in a code block (asks for the language)

```json
{
  "id": "code-wrap", "name": "Code Wrap", "version": "1.0.0",
  "commands": [{ "id": "wrap", "title": "Wrap in Code Block", "key": "Mod-Alt-c", "editor": true }],
  "menus": [{ "menu": "edit", "items": ["wrap"] }]
}
```

```js
export function activate(dnote) {
  dnote.command('wrap', async (ctx) => {
    if (!ctx.editor.getSelection()) return dnote.notice('Select some text first', 'error')
    const lang = await dnote.prompt('Language', 'js')
    if (lang === null) return // cancelled
    ctx.editor.transformSelections((text) => '```' + lang + '\n' + text.replace(/\n$/, '') + '\n```\n')
  })
}
```

### 6.4 Sort a Markdown table by its first column

```json
{
  "id": "table-sort", "name": "Table Sort", "version": "1.0.0",
  "commands": [{ "id": "sort", "title": { "en": "Sort Table", "zh": "表格排序" }, "editor": true }],
  "menus": [{ "menu": "tools", "submenu": "Table", "items": ["sort"] }]
}
```

```js
export function activate(dnote) {
  dnote.command('sort', (ctx) => {
    ctx.editor.transformSelections((text) => {
      const lines = text.split('\n').filter((l) => l.trim())
      if (lines.length < 3 || !/^\s*\|?\s*:?-+/.test(lines[1])) throw new Error('Select a whole Markdown table')
      const [head, sep, ...rows] = lines
      const key = (r) => r.split('|').map((c) => c.trim()).filter(Boolean)[0] ?? ''
      rows.sort((a, b) => key(a).localeCompare(key(b), undefined, { numeric: true }))
      return [head, sep, ...rows].join('\n') + (text.endsWith('\n') ? '\n' : '')
    })
  })
}
```

### 6.5 Insert a template file from the vault

```json
{
  "id": "templates", "name": "Templates", "version": "1.0.0",
  "commands": [{ "id": "insert", "title": "Insert Template…", "key": "Mod-Alt-t", "editor": true }],
  "menus": [{ "menu": "tools", "items": ["insert"] }]
}
```

```js
export function activate(dnote) {
  dnote.command('insert', async (ctx) => {
    const files = (await dnote.vault.list()).filter((p) => p.startsWith('templates/') && p.endsWith('.md'))
    if (!files.length) return dnote.notice('No templates in templates/', 'error')
    const names = files.map((p) => p.slice('templates/'.length, -3))
    const pick = await dnote.prompt(`Template (${names.join(', ')})`, names[0])
    if (!pick) return
    if (!names.includes(pick)) return dnote.notice(`Unknown template: ${pick}`, 'error')
    const text = await dnote.vault.read(`templates/${pick}.md`)
    ctx.editor.insert(text.replaceAll('{{title}}', ctx.file?.name.replace(/\.md$/, '') ?? ''))
  })
}
```

### 6.6 A plugin with persistent settings

```json
{
  "id": "json-indent", "name": "JSON Indent", "version": "1.0.0",
  "commands": [
    { "id": "format", "title": "Format JSON (configured indent)", "editor": true },
    { "id": "configure", "title": "JSON Indent: Configure…" }
  ],
  "menus": [{ "menu": "tools", "items": ["format", "-", "configure"] }]
}
```

```js
export async function activate(dnote) {
  let cfg = (await dnote.settings.get()) ?? { indent: 2 }

  dnote.command('configure', async () => {
    const v = await dnote.prompt('Indent (number of spaces, or "tab")', String(cfg.indent))
    if (v === null) return
    cfg = { indent: v === 'tab' ? '\t' : Math.max(0, Number(v) || 2) }
    await dnote.settings.set(cfg)
    dnote.notice('Saved')
  })

  dnote.command('format', (ctx) => {
    ctx.editor.transformSelectionOrDoc((t) => JSON.stringify(JSON.parse(t), null, cfg.indent))
  })
}
```

### 6.7 Async work: create a new note from the selection

```json
{
  "id": "extract", "name": "Extract Note", "version": "1.0.0",
  "commands": [{ "id": "extract", "title": "Extract Selection to New Note", "editor": true }],
  "menus": [{ "menu": "tools", "items": ["extract"] }]
}
```

```js
export function activate(dnote) {
  dnote.command('extract', async (ctx) => {
    const text = ctx.editor.getSelection()
    if (!text) return dnote.notice('Select some text first', 'error')
    const title = await dnote.prompt('New note title', text.split('\n')[0].slice(0, 40))
    if (!title) return
    const dir = ctx.file?.path.includes('/') ? ctx.file.path.replace(/\/[^/]*$/, '/') : ''
    const path = await dnote.vault.create(`${dir}${title}.md`, text)
    ctx.editor.replaceSelection(`[[${path.replace(/\.md$/, '')}]]`)
  })
}
```

---

## 7. Debugging

- **Console and errors.** Open DevTools with `F12` or `Ctrl+Shift+I`, or run DNotes from source with `npm run dev`. `console.log` from your plugin appears in the Console tab. Uncaught errors from handlers are logged as `[plugin <id>] …` and also shown as a notice.
- **Iterate quickly.** Edit the files in the plugins directory, click **Settings → Plugins → Reload plugins**, then run the command again.
- **Breakpoints.** In DevTools → Sources, your module is listed under `dnote://plugin/<id>/`. Alternatively, put a `debugger` statement in your handler.

**Common errors:**

| Message | Cause |
|---------|-------|
| `Invalid plugin manifest: "id" (x) must equal the folder name (y)` | Rename the folder, or fix `id`. |
| `Invalid plugin manifest: menus[0].items: unknown command "fmt"` | A menu references a command id that is not in `commands`. |
| `Invalid plugin manifest: menus[0].menu must be one of …` | Typo in the menu id. Use `tools`, `edit`, etc. |
| `Invalid plugin manifest: main file "main.js" not found` | `main` points to a missing file. |
| `main.js must export function activate(dnote)` | Missing `export`, or the function has a different name. |
| `command "x" was declared but never registered via dnote.command()` | `activate` did not register a handler for that id. |
| `command "x" is not declared in manifest.json` | `dnote.command` was called with an id missing from the manifest. |
| `Hotkey conflicts with a built-in command and is ignored` | Choose another key. See Settings → Hotkeys. |
| `Failed to fetch dynamically imported module` | Syntax error in your module, or a relative import path that doesn't exist. Check the DevTools console. |

---

## 8. Packaging and sharing

- Zip the plugin folder. `manifest.json` may be at the root of the zip or inside one top-level folder, so both `json-tools.zip → manifest.json` and `json-tools.zip → json-tools/manifest.json` work.
- Recipients install it with **Settings → Plugins → Install from zip…**.
- To publish an update, bump `version`. Installing a plugin whose `id` already exists asks *"v1.0.0 is installed. Replace it with v1.1.0?"* and then replaces the folder. The plugin's saved settings (`dnote.settings`) and its enabled state are kept.
- **Remove** in Settings moves the plugin folder to the system trash and deletes its saved settings.
- Only standard zip files (stored or deflate) are supported. Zips with absolute paths or `..` entries are rejected.

---

## 9. Compatibility

- The API described here is **plugin API version 1**. Additive changes (new methods) keep the same version. A breaking change bumps `apiVersion`, and DNotes refuses plugins that require a newer version than it provides.
- Only the documented `dnote` and `ctx` members are stable. Do **not** rely on `window.api`, the DOM structure, CSS class names or CodeMirror internals. Any of these can change in any release without notice.
- Write plain modern JavaScript (ES2022 modules). There is no bundler step, so if you write TypeScript or use npm packages, bundle them into a single ES module yourself (e.g. `esbuild src/main.ts --bundle --format=esm --outfile=main.js`).
